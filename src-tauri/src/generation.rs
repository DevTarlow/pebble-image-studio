use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::AsyncWriteExt;

use crate::error::CommandError;
use crate::hardware;
use crate::models::{engine_model_files, ModelsError};
use crate::sampling;
use crate::sidecar::{EngineLaunchConfig, SidecarError, SidecarManager};
use crate::workspace::{
    Generation, GenerationMode, NewGeneration, WorkspaceError, WorkspaceManager,
};

const MAX_REFERENCE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_JOB_DURATION: Duration = Duration::from_secs(60 * 60);
const POLL_INTERVAL: Duration = Duration::from_millis(350);
const MAX_CONSECUTIVE_NETWORK_FAILURES: u32 = 5;
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];

static SEED_COUNTER: AtomicU64 = AtomicU64::new(0);
static IMAGE_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateImageInput {
    pub prompt: String,
    pub mode: GenerationMode,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub seed: Option<i64>,
    #[serde(default)]
    pub is_rgba: bool,
    #[serde(default)]
    pub bin_id: Option<i64>,
    #[serde(default)]
    pub parent_id: Option<i64>,
    #[serde(default)]
    pub reference_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationProgressEvent {
    pub job_id: Option<String>,
    pub stage: String,
    pub detail: Option<String>,
    pub pass: Option<u32>,
    pub completed: Option<u32>,
    pub total: Option<u32>,
    pub unit: Option<String>,
    pub elapsed_ms: Option<u64>,
    pub message: Option<String>,
}

#[derive(Clone, Default)]
pub struct GenerationGate {
    active: Arc<AtomicBool>,
}

pub struct GenerationPermit {
    gate: GenerationGate,
}

impl GenerationGate {
    pub fn try_start(&self) -> Option<GenerationPermit> {
        self.active
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| GenerationPermit { gate: self.clone() })
    }
}

impl Drop for GenerationPermit {
    fn drop(&mut self) {
        self.gate.active.store(false, Ordering::Release);
    }
}

#[derive(Debug, thiserror::Error)]
pub enum GenerationError {
    #[error(transparent)]
    Workspace(#[from] WorkspaceError),
    #[error(transparent)]
    Models(#[from] ModelsError),
    #[error(transparent)]
    Sidecar(#[from] SidecarError),
    #[error("An image is already being generated.")]
    Busy,
    #[error("The hardware check did not finish.")]
    HardwareProbe,
    #[error("This PC does not meet the current hardware requirements.")]
    HardwareUnsupported,
    #[error("{0}")]
    InvalidInput(String),
    #[error("This hardware tier supports up to {max} reference images.")]
    TooManyReferences { max: usize },
    #[error("The image engine rejected the request: {message}")]
    EngineRejected { status: u16, message: String },
    #[error("We couldn't reach the image engine.")]
    EngineUnreachable(#[source] reqwest::Error),
    #[error("The image engine stopped before the image was ready.")]
    EngineStopped,
    #[error("The image engine reported an error: {message}")]
    JobFailed {
        code: Option<String>,
        message: String,
    },
    #[error("The image engine returned no image.")]
    NoImage,
    #[error("The image engine returned an unexpected response.")]
    BadResponse,
    #[error("The generated image was not a valid PNG.")]
    InvalidPng,
    #[error("The generation job took too long and was abandoned.")]
    JobTimedOut,
    #[error("We couldn't save the generated image.")]
    ImageSave(#[source] std::io::Error),
    #[error("The generation task did not finish.")]
    TaskFailed,
}

impl From<GenerationError> for CommandError {
    fn from(error: GenerationError) -> Self {
        let error = match error {
            GenerationError::Workspace(inner) => return inner.into(),
            GenerationError::Models(inner) => return inner.into(),
            GenerationError::Sidecar(inner) => return inner.into(),
            other => other,
        };

        let message = error.to_string();
        let (code, hint) = match &error {
            GenerationError::Busy => (
                "generationInProgress",
                Some("Wait for the current image to finish before starting another.".to_string()),
            ),
            GenerationError::HardwareProbe => (
                "hardwareProbeFailed",
                Some("Try the hardware check again, then retry generation.".to_string()),
            ),
            GenerationError::HardwareUnsupported => (
                "hardwareUnsupported",
                Some("Review the hardware requirements in setup.".to_string()),
            ),
            GenerationError::InvalidInput(_) => ("invalidGenerationInput", None),
            GenerationError::TooManyReferences { .. } => (
                "tooManyReferences",
                Some(
                    "Remove some reference images and try again. Advanced settings can unlock \
                     more when there is enough VRAM."
                        .to_string(),
                ),
            ),
            GenerationError::EngineRejected { status, message } => {
                engine_failure_details(*status, message)
            }
            GenerationError::EngineUnreachable(_) => (
                "engineUnreachable",
                Some(
                    "The local image engine isn't responding. Try again, or use Free VRAM and \
                     let it restart."
                        .to_string(),
                ),
            ),
            GenerationError::EngineStopped => (
                "engineStopped",
                Some("The engine may have been closed. Start the generation again.".to_string()),
            ),
            GenerationError::JobFailed { message, .. } => engine_failure_details(500, message),
            GenerationError::NoImage => (
                "emptyGeneration",
                Some("Try a different prompt or image size.".to_string()),
            ),
            GenerationError::BadResponse => (
                "engineInvalidResponse",
                Some(
                    "The bundled engine and this version of Pebble may not match. Update the app \
                     or engine."
                        .to_string(),
                ),
            ),
            GenerationError::InvalidPng => (
                "invalidGeneratedImage",
                Some("Try generating the image again.".to_string()),
            ),
            GenerationError::JobTimedOut => (
                "generationTimedOut",
                Some("Try a lower image size or fewer steps, then generate again.".to_string()),
            ),
            GenerationError::ImageSave(_) => (
                "imageSaveFailed",
                Some(
                    "Check free disk space and that the workspace folder is writable, then try \
                     again."
                        .to_string(),
                ),
            ),
            GenerationError::TaskFailed => (
                "generationFailed",
                Some("Try again. If it keeps happening, restart Pebble Image Studio.".to_string()),
            ),
            GenerationError::Workspace(_)
            | GenerationError::Models(_)
            | GenerationError::Sidecar(_) => unreachable!("handled above"),
        };

        CommandError::new(code, message, hint)
    }
}

fn engine_failure_details(status: u16, message: &str) -> (&'static str, Option<String>) {
    let lower = message.to_lowercase();
    if lower.contains("out of memory")
        || lower.contains("oom")
        || lower.contains("failed to allocate")
    {
        return (
            "outOfMemory",
            Some(
                "Lower the image size, use a smaller VRAM tier, or close other GPU applications, \
                 then try again."
                    .to_string(),
            ),
        );
    }
    if lower.contains("cuda") || lower.contains("nvidia") {
        return (
            "engineCudaError",
            Some(
                "Check that your NVIDIA driver is installed and supports CUDA, then try again."
                    .to_string(),
            ),
        );
    }

    let code = if status == 400 {
        "engineRejectedRequest"
    } else {
        "engineGenerationFailed"
    };
    (
        code,
        Some("Try again with a different prompt or image size.".to_string()),
    )
}

async fn spawn_blocking_generation<T, F>(task: F) -> Result<T, GenerationError>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|_| GenerationError::TaskFailed)
}

pub async fn generate<F>(
    input: GenerateImageInput,
    workspace: &WorkspaceManager,
    sidecar: &SidecarManager,
    gate: &GenerationGate,
    progress: F,
) -> Result<Generation, GenerationError>
where
    F: Fn(GenerationProgressEvent) + Send + Sync,
{
    let _permit = gate.try_start().ok_or(GenerationError::Busy)?;

    let prompt = input.prompt.trim().to_string();
    if prompt.is_empty() {
        return Err(GenerationError::InvalidInput(
            "The prompt cannot be empty.".to_string(),
        ));
    }
    if input.width == 0
        || input.height == 0
        || !input.width.is_multiple_of(32)
        || !input.height.is_multiple_of(32)
    {
        return Err(GenerationError::InvalidInput(
            "Image width and height must be positive multiples of 32.".to_string(),
        ));
    }
    if matches!(input.seed, Some(seed) if seed < 0) {
        return Err(GenerationError::InvalidInput(
            "The seed must be zero or greater.".to_string(),
        ));
    }
    let seed = input.seed.unwrap_or_else(next_seed);

    let report = tokio::task::spawn_blocking(hardware::probe)
        .await
        .map_err(|_| GenerationError::HardwareProbe)?;
    if !report.supported {
        return Err(GenerationError::HardwareUnsupported);
    }
    let tier = report.tier.ok_or(GenerationError::HardwareUnsupported)?;

    let tags = input.reference_paths.clone();
    let max_references = tier.max_references as usize;
    let references =
        spawn_blocking_generation(move || load_references(&tags, max_references)).await??;

    let workspace_for_dir = workspace.clone();
    let models_dir = spawn_blocking_generation(move || workspace_for_dir.models_directory())
        .await?
        .map_err(GenerationError::Workspace)?;
    let workspace_dir_for_files = workspace.clone();
    let workspace_dir =
        spawn_blocking_generation(move || workspace_dir_for_files.workspace_directory())
            .await?
            .map_err(GenerationError::Workspace)?;

    let tier_quant = tier.turbo_quant.as_str();
    let mode = input.mode;
    let models_for_lookup = models_dir.clone();
    let model_files =
        spawn_blocking_generation(move || engine_model_files(&models_for_lookup, tier_quant, mode))
            .await??;

    let launch_config = EngineLaunchConfig {
        mode,
        models: model_files,
        max_vram_bytes: tier.max_vram_bytes,
    };

    let _lease = sidecar.acquire_generation();
    progress(GenerationProgressEvent {
        job_id: None,
        stage: "starting".to_string(),
        detail: None,
        pass: None,
        completed: None,
        total: None,
        unit: None,
        elapsed_ms: None,
        message: None,
    });

    let base_url = sidecar.ensure_running(launch_config).await?;
    let client = SdClient::new(base_url)?;
    let request = build_api_request(&prompt, seed, &input, &references);
    let bytes = run_image_job(&client, &request, &progress).await?;
    let png = inspect_png(&bytes).ok_or(GenerationError::InvalidPng)?;
    let reference_paths = references
        .iter()
        .map(|reference| reference.path.clone())
        .collect::<Vec<_>>();

    persist_generated_image(
        workspace,
        &workspace_dir,
        &bytes,
        &png,
        &input,
        &prompt,
        seed,
        &reference_paths,
    )
    .await
}

#[derive(Debug)]
struct LoadedReference {
    path: String,
    data: String,
}

fn load_references(
    paths: &[String],
    max_references: usize,
) -> Result<Vec<LoadedReference>, GenerationError> {
    let mut unique = Vec::new();
    let mut seen = HashSet::new();

    for path in paths {
        if path.is_empty() {
            return Err(GenerationError::InvalidInput(
                "Reference image paths cannot be empty.".to_string(),
            ));
        }
        if seen.insert(path.clone()) {
            unique.push(path.clone());
        }
    }

    if unique.len() > max_references {
        return Err(GenerationError::TooManyReferences {
            max: max_references,
        });
    }

    let mut loaded = Vec::with_capacity(unique.len());
    for path_text in unique {
        let path = Path::new(&path_text);
        if !path.is_absolute() {
            return Err(GenerationError::InvalidInput(
                "Reference image paths must be absolute.".to_string(),
            ));
        }

        let metadata = fs::metadata(path).map_err(|_| {
            GenerationError::InvalidInput(format!(
                "The reference image could not be found: {path_text}"
            ))
        })?;
        if !metadata.is_file() {
            return Err(GenerationError::InvalidInput(format!(
                "The reference image is not a file: {path_text}"
            )));
        }
        if metadata.len() > MAX_REFERENCE_BYTES {
            return Err(GenerationError::InvalidInput(format!(
                "The reference image is larger than {} MB: {path_text}",
                MAX_REFERENCE_BYTES / (1024 * 1024)
            )));
        }

        let bytes = fs::read(path).map_err(|_| {
            GenerationError::InvalidInput(format!(
                "The reference image could not be read: {path_text}"
            ))
        })?;
        if !looks_like_image(&bytes) {
            return Err(GenerationError::InvalidInput(format!(
                "The reference image format is not supported: {path_text}"
            )));
        }

        loaded.push(LoadedReference {
            path: path_text,
            data: STANDARD.encode(bytes),
        });
    }

    Ok(loaded)
}

fn looks_like_image(bytes: &[u8]) -> bool {
    bytes.starts_with(&PNG_SIGNATURE)
        || bytes.starts_with(&[0xff, 0xd8, 0xff])
        || (bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP")
        || bytes.starts_with(b"BM")
        || bytes.starts_with(b"GIF8")
}

#[derive(Debug, Serialize)]
struct SdImageRequest {
    prompt: String,
    negative_prompt: String,
    width: u32,
    height: u32,
    seed: i64,
    batch_count: u32,
    ref_images: Vec<String>,
    sample_params: SdSampleParams,
    output_format: &'static str,
    preview: &'static str,
}

#[derive(Debug, Serialize)]
struct SdSampleParams {
    sample_method: &'static str,
    sample_steps: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    custom_sigmas: Option<Vec<f64>>,
    guidance: SdGuidance,
}

#[derive(Debug, Serialize)]
struct SdGuidance {
    txt_cfg: f64,
}

fn build_api_request(
    prompt: &str,
    seed: i64,
    input: &GenerateImageInput,
    references: &[LoadedReference],
) -> SdImageRequest {
    let request_prompt = if input.is_rgba {
        format!(
            "This is an RGBA image with transparency. {prompt} The image has alpha channel and the \
             background is transparent."
        )
    } else {
        prompt.to_string()
    };

    SdImageRequest {
        prompt: request_prompt,
        negative_prompt: String::new(),
        width: input.width,
        height: input.height,
        seed,
        batch_count: 1,
        ref_images: references
            .iter()
            .map(|reference| reference.data.clone())
            .collect(),
        sample_params: SdSampleParams {
            sample_method: sampling::SAMPLE_METHOD,
            sample_steps: sampling::steps(input.mode),
            custom_sigmas: sampling::custom_sigmas(input.mode),
            guidance: SdGuidance {
                txt_cfg: sampling::cfg_scale(input.mode),
            },
        },
        output_format: "png",
        preview: "none",
    }
}

#[derive(Debug, Deserialize)]
struct SubmitResponse {
    id: String,
}

#[derive(Debug, Deserialize)]
struct JobResponse {
    id: String,
    status: String,
    #[serde(default)]
    progress: Option<JobProgress>,
    #[serde(default)]
    result: Option<JobResult>,
    #[serde(default)]
    error: Option<JobError>,
}

#[derive(Debug, Deserialize)]
struct JobProgress {
    #[serde(default)]
    stage: String,
    #[serde(default)]
    detail: Option<String>,
    #[serde(default)]
    pass: Option<u32>,
    #[serde(default)]
    completed: Option<u32>,
    #[serde(default)]
    total: Option<u32>,
    #[serde(default)]
    unit: Option<String>,
    #[serde(default)]
    elapsed_ms: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct JobResult {
    #[serde(default)]
    images: Vec<JobImage>,
}

#[derive(Debug, Deserialize)]
struct JobImage {
    #[serde(default)]
    b64_json: Option<String>,
}

#[derive(Debug, Deserialize)]
struct JobError {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

struct SdClient {
    base_url: String,
    http: Client,
}

impl SdClient {
    fn new(base_url: String) -> Result<Self, GenerationError> {
        let http = Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_millis(500))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(GenerationError::EngineUnreachable)?;

        Ok(Self {
            base_url: base_url.trim_end_matches('/').to_string(),
            http,
        })
    }

    async fn submit(&self, request: &SdImageRequest) -> Result<String, GenerationError> {
        let response = self
            .http
            .post(format!("{}/sdcpp/v1/img_gen", self.base_url))
            .json(request)
            .send()
            .await
            .map_err(GenerationError::EngineUnreachable)?;
        let status = response.status();
        let body = response
            .text()
            .await
            .map_err(GenerationError::EngineUnreachable)?;

        if !status.is_success() {
            return Err(GenerationError::EngineRejected {
                status: status.as_u16(),
                message: api_error_message(status, &body),
            });
        }

        let parsed: SubmitResponse =
            serde_json::from_str(&body).map_err(|_| GenerationError::BadResponse)?;
        if parsed.id.is_empty() {
            return Err(GenerationError::BadResponse);
        }
        Ok(parsed.id)
    }

    async fn job(&self, job_id: &str) -> Result<JobResponse, GenerationError> {
        let response = self
            .http
            .get(format!("{}/sdcpp/v1/jobs/{}", self.base_url, job_id))
            .send()
            .await
            .map_err(GenerationError::EngineUnreachable)?;
        let status = response.status();

        if status == StatusCode::NOT_FOUND || status == StatusCode::GONE {
            return Err(GenerationError::EngineStopped);
        }

        let body = response
            .text()
            .await
            .map_err(GenerationError::EngineUnreachable)?;
        if !status.is_success() {
            return Err(GenerationError::EngineRejected {
                status: status.as_u16(),
                message: api_error_message(status, &body),
            });
        }

        serde_json::from_str(&body).map_err(|_| GenerationError::BadResponse)
    }
}

impl GenerationError {
    fn is_unreachable(&self) -> bool {
        matches!(self, Self::EngineUnreachable(_))
    }
}

async fn run_image_job<F>(
    client: &SdClient,
    request: &SdImageRequest,
    progress: &F,
) -> Result<Vec<u8>, GenerationError>
where
    F: Fn(GenerationProgressEvent) + Send + Sync,
{
    let job_id = client.submit(request).await?;
    let deadline = Instant::now() + MAX_JOB_DURATION;
    let mut last_progress_key = String::new();
    let mut network_failures = 0;

    loop {
        if Instant::now() >= deadline {
            return Err(GenerationError::JobTimedOut);
        }

        match client.job(&job_id).await {
            Ok(job) => {
                network_failures = 0;

                if let Some(progress_update) = &job.progress {
                    let key = progress_key(progress_update);
                    if key != last_progress_key {
                        progress(progress_event(&job.id, progress_update));
                        last_progress_key = key;
                    }
                }

                match job.status.as_str() {
                    "completed" => return extract_image(job),
                    "failed" => return Err(job_failure(job.error)),
                    "cancelled" => {
                        return Err(GenerationError::JobFailed {
                            code: Some("cancelled".to_string()),
                            message: "The image job was cancelled.".to_string(),
                        })
                    }
                    "queued" | "generating" => {}
                    _ => return Err(GenerationError::BadResponse),
                }
            }
            Err(error) if error.is_unreachable() => {
                network_failures += 1;
                if network_failures >= MAX_CONSECUTIVE_NETWORK_FAILURES {
                    return Err(GenerationError::EngineStopped);
                }
            }
            Err(error) => return Err(error),
        }

        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

fn extract_image(job: JobResponse) -> Result<Vec<u8>, GenerationError> {
    let image = job
        .result
        .and_then(|result| result.images.into_iter().next())
        .and_then(|image| image.b64_json)
        .ok_or(GenerationError::NoImage)?;
    let data = image
        .split_once(',')
        .map(|(_, payload)| payload)
        .unwrap_or(&image);
    STANDARD
        .decode(data.trim())
        .map_err(|_| GenerationError::BadResponse)
}

fn job_failure(error: Option<JobError>) -> GenerationError {
    let error = error.unwrap_or(JobError {
        code: None,
        message: None,
    });
    GenerationError::JobFailed {
        code: error.code,
        message: error
            .message
            .unwrap_or_else(|| "The image engine couldn't finish the job.".to_string()),
    }
}

fn progress_event(job_id: &str, progress: &JobProgress) -> GenerationProgressEvent {
    GenerationProgressEvent {
        job_id: Some(job_id.to_string()),
        stage: progress.stage.clone(),
        detail: progress.detail.clone(),
        pass: progress.pass,
        completed: progress.completed,
        total: progress.total,
        unit: progress.unit.clone(),
        elapsed_ms: progress.elapsed_ms,
        message: None,
    }
}

fn progress_key(progress: &JobProgress) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}",
        progress.stage,
        progress.detail.as_deref().unwrap_or(""),
        progress.pass.unwrap_or_default(),
        progress
            .completed
            .map_or_else(String::new, |value| value.to_string()),
        progress
            .total
            .map_or_else(String::new, |value| value.to_string()),
        progress.unit.as_deref().unwrap_or("")
    )
}

fn api_error_message(status: StatusCode, body: &str) -> String {
    if let Ok(value) = serde_json::from_str::<Value>(body) {
        if let Some(error) = value.get("error") {
            if let Some(message) = error.as_str() {
                return message.to_string();
            }
            if let Some(message) = error.get("message").and_then(Value::as_str) {
                return message.to_string();
            }
        }
        if let Some(message) = value.get("message").and_then(Value::as_str) {
            return message.to_string();
        }
    }

    let trimmed = body.trim();
    if trimmed.is_empty() {
        format!("The engine returned HTTP {}.", status.as_u16())
    } else {
        trimmed.chars().take(300).collect()
    }
}

#[derive(Debug, Clone, Copy)]
struct PngInfo {
    width: u32,
    height: u32,
    has_alpha: bool,
}

fn inspect_png(bytes: &[u8]) -> Option<PngInfo> {
    if bytes.len() < 8 || bytes[..8] != PNG_SIGNATURE {
        return None;
    }

    let mut offset = 8usize;
    let mut width = 0u32;
    let mut height = 0u32;
    let mut color_type = None;
    let mut has_transparency_chunk = false;
    let mut saw_header = false;

    while offset.checked_add(8)? <= bytes.len() {
        let length = u32::from_be_bytes(bytes[offset..offset + 4].try_into().ok()?) as usize;
        let chunk_type = &bytes[offset + 4..offset + 8];
        let data_start = offset.checked_add(8)?;
        let data_end = data_start.checked_add(length)?;
        let chunk_end = data_end.checked_add(4)?;
        if chunk_end > bytes.len() {
            break;
        }

        if chunk_type == b"IHDR" && length >= 13 {
            width = u32::from_be_bytes(bytes[data_start..data_start + 4].try_into().ok()?);
            height = u32::from_be_bytes(bytes[data_start + 4..data_start + 8].try_into().ok()?);
            color_type = Some(bytes[data_start + 9]);
            saw_header = true;
        } else if chunk_type == b"tRNS" {
            has_transparency_chunk = true;
        } else if chunk_type == b"IDAT" {
            break;
        }

        offset = chunk_end;
    }

    if !saw_header || width == 0 || height == 0 {
        return None;
    }

    let has_alpha = matches!(color_type, Some(4 | 6)) || has_transparency_chunk;
    Some(PngInfo {
        width,
        height,
        has_alpha,
    })
}

fn next_seed() -> i64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or_default();
    let counter = SEED_COUNTER.fetch_add(1, Ordering::Relaxed);
    let mixed = now ^ counter.wrapping_mul(0x9e37_79b9_7f4a_7c15);
    (mixed & 0x7fff_ffff_ffff_ffff) as i64
}

fn next_image_filename(seed: i64) -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or_default();
    let counter = IMAGE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let seed_bits = seed as u64 as u32;
    format!("pebble-{millis}-{counter:04x}-{seed_bits:08x}.png")
}

#[allow(clippy::too_many_arguments)]
async fn persist_generated_image(
    workspace: &WorkspaceManager,
    workspace_dir: &Path,
    bytes: &[u8],
    png: &PngInfo,
    input: &GenerateImageInput,
    prompt: &str,
    seed: i64,
    references: &[String],
) -> Result<Generation, GenerationError> {
    let mut created = None;

    for _ in 0..12 {
        let filename = next_image_filename(seed);
        let path = workspace_dir.join(&filename);
        match tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .await
        {
            Ok(mut file) => {
                if let Err(error) = file.write_all(bytes).await {
                    drop(file);
                    let _ = tokio::fs::remove_file(&path).await;
                    return Err(GenerationError::ImageSave(error));
                }
                if let Err(error) = file.flush().await {
                    drop(file);
                    let _ = tokio::fs::remove_file(&path).await;
                    return Err(GenerationError::ImageSave(error));
                }
                created = Some((filename, path));
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(GenerationError::ImageSave(error)),
        }
    }

    let Some((filename, path)) = created else {
        return Err(GenerationError::ImageSave(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "Could not allocate a unique image filename",
        )));
    };

    let new_generation = NewGeneration {
        filename,
        prompt: prompt.to_string(),
        mode: input.mode,
        seed,
        width: png.width,
        height: png.height,
        is_rgba: png.has_alpha,
        bin_id: input.bin_id,
        parent_id: input.parent_id,
        references: references.to_vec(),
    };

    let workspace_for_db = workspace.clone();
    let inserted =
        spawn_blocking_generation(move || workspace_for_db.create_generation(new_generation)).await;

    match inserted {
        Ok(Ok(generation)) => Ok(generation),
        Ok(Err(error)) => {
            let _ = tokio::fs::remove_file(&path).await;
            Err(GenerationError::Workspace(error))
        }
        Err(error) => {
            let _ = tokio::fs::remove_file(&path).await;
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::mpsc;
    use std::thread;

    use tempfile::tempdir;

    fn png_bytes(width: u32, height: u32, color_type: u8) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&PNG_SIGNATURE);
        bytes.extend_from_slice(&13u32.to_be_bytes());
        bytes.extend_from_slice(b"IHDR");
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes.extend_from_slice(&[8, color_type, 0, 0, 0]);
        bytes.extend_from_slice(&[0, 0, 0, 0]);
        bytes.extend_from_slice(&0u32.to_be_bytes());
        bytes.extend_from_slice(b"IDAT");
        bytes.extend_from_slice(&[0, 0, 0, 0]);
        bytes.extend_from_slice(&0u32.to_be_bytes());
        bytes.extend_from_slice(b"IEND");
        bytes
    }

    fn generation_input(mode: GenerationMode) -> GenerateImageInput {
        GenerateImageInput {
            prompt: "A smooth pebble on a windowsill".to_string(),
            mode,
            width: 1024,
            height: 1024,
            seed: Some(42),
            is_rgba: false,
            bin_id: None,
            parent_id: None,
            reference_paths: Vec::new(),
        }
    }

    #[test]
    fn png_inspection_reads_dimensions_and_alpha() {
        let rgb = inspect_png(&png_bytes(1024, 768, 2)).expect("RGB PNG");
        assert_eq!(rgb.width, 1024);
        assert_eq!(rgb.height, 768);
        assert!(!rgb.has_alpha);

        let rgba = inspect_png(&png_bytes(512, 640, 6)).expect("RGBA PNG");
        assert_eq!(rgba.width, 512);
        assert_eq!(rgba.height, 640);
        assert!(rgba.has_alpha);

        assert!(inspect_png(b"not a png").is_none());
    }

    #[test]
    fn request_payload_locks_turbo_and_quality_sampling() {
        let mut turbo = generation_input(GenerationMode::Turbo);
        turbo.is_rgba = true;
        turbo.width = 1344;
        turbo.height = 768;
        let request = build_api_request("A pebble", 42, &turbo, &[]);
        let value = serde_json::to_value(&request).expect("request JSON");

        assert_eq!(value["seed"], 42);
        assert_eq!(value["width"], 1344);
        assert_eq!(value["height"], 768);
        assert_eq!(value["sample_params"]["sample_method"], "euler");
        assert_eq!(value["sample_params"]["sample_steps"], 8);
        assert_eq!(value["sample_params"]["guidance"]["txt_cfg"], 1.0);
        assert_eq!(
            value["sample_params"]["custom_sigmas"],
            serde_json::json!(sampling::TURBO_SIGMAS)
        );
        assert_eq!(value["output_format"], "png");
        assert_eq!(
            value["prompt"],
            "This is an RGBA image with transparency. A pebble The image has alpha channel and the \
             background is transparent."
        );

        let quality = generation_input(GenerationMode::Quality);
        let request = build_api_request("A pebble", 7, &quality, &[]);
        let value = serde_json::to_value(&request).expect("request JSON");
        assert_eq!(value["sample_params"]["sample_steps"], 40);
        assert_eq!(value["sample_params"]["guidance"]["txt_cfg"], 4.0);
        assert!(value["sample_params"].get("custom_sigmas").is_none());
    }

    #[test]
    fn reference_images_are_validated_deduplicated_and_capped() {
        let temporary = tempdir().expect("temporary directory");
        let first = temporary.path().join("first.png");
        let second = temporary.path().join("second.png");
        fs::write(&first, png_bytes(32, 32, 6)).expect("write first reference");
        fs::write(&second, png_bytes(32, 32, 2)).expect("write second reference");
        let first_text = first.to_string_lossy().into_owned();
        let second_text = second.to_string_lossy().into_owned();

        let loaded = load_references(
            &[first_text.clone(), first_text.clone(), second_text.clone()],
            2,
        )
        .expect("two unique references");
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].path, first_text);

        let error = load_references(&[first_text.clone(), second_text.clone()], 1)
            .expect_err("must respect the tier cap");
        assert!(matches!(
            error,
            GenerationError::TooManyReferences { max: 1 }
        ));

        let not_image = temporary.path().join("notes.txt");
        fs::write(&not_image, b"not an image").expect("write text file");
        let error = load_references(&[not_image.to_string_lossy().into_owned()], 2)
            .expect_err("non-images are rejected");
        assert!(matches!(error, GenerationError::InvalidInput(_)));

        let error = load_references(&["relative.png".to_string()], 2)
            .expect_err("relative paths are rejected");
        assert!(matches!(error, GenerationError::InvalidInput(_)));
    }

    #[test]
    fn only_one_generation_can_run_at_a_time() {
        let gate = GenerationGate::default();
        let permit = gate.try_start().expect("first generation starts");
        assert!(gate.try_start().is_none());
        drop(permit);
        assert!(gate.try_start().is_some());
    }

    struct TestServer {
        base_url: String,
        completed: mpsc::Receiver<bool>,
        request_body: mpsc::Receiver<String>,
        _handle: thread::JoinHandle<()>,
    }

    impl TestServer {
        fn spawn(image: Vec<u8>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind test server");
            let address = listener.local_addr().expect("test server address");
            let (completed_sender, completed) = mpsc::channel();
            let (request_sender, request_body) = mpsc::channel();

            let handle = thread::spawn(move || {
                let mut requests = 0;
                for _ in 0..3 {
                    let (mut stream, _) = listener.accept().expect("accept generation request");
                    let (request, body) = read_request(&mut stream);
                    requests += 1;

                    let response = if request.starts_with("POST /sdcpp/v1/img_gen") {
                        let _ = request_sender.send(body);
                        json_response(
                            "202 Accepted",
                            r#"{"id":"job_test","kind":"img_gen","status":"queued","created":1,"poll_url":"/sdcpp/v1/jobs/job_test"}"#,
                        )
                    } else if requests == 2 {
                        json_response(
                            "200 OK",
                            r#"{"id":"job_test","status":"generating","progress":{"stage":"sampling","detail":"","pass":1,"completed":2,"total":8,"unit":"steps","elapsed_ms":250},"result":null,"error":null}"#,
                        )
                    } else {
                        let b64 = STANDARD.encode(&image);
                        let body = serde_json::json!({
                            "id": "job_test",
                            "status": "completed",
                            "progress": {"stage": "encoding", "detail": "", "pass": 1, "completed": 1, "total": 1, "unit": "images", "elapsed_ms": 500},
                            "result": {"output_format": "png", "images": [{"index": 0, "b64_json": b64}]},
                            "error": null
                        });
                        json_response("200 OK", &body.to_string())
                    };

                    if write_response(stream, &response).is_err() {
                        break;
                    }
                }
                let _ = completed_sender.send(true);
            });

            Self {
                base_url: format!("http://{address}"),
                completed,
                request_body,
                _handle: handle,
            }
        }
    }

    fn read_request(stream: &mut TcpStream) -> (String, String) {
        let mut raw = Vec::new();
        let mut buffer = [0u8; 1024];
        let header_end;
        loop {
            let read = stream.read(&mut buffer).expect("read request");
            if read == 0 {
                return (String::new(), String::new());
            }
            raw.extend_from_slice(&buffer[..read]);
            if let Some(index) = raw.windows(4).position(|window| window == b"\r\n\r\n") {
                header_end = index + 4;
                break;
            }
        }

        let headers = String::from_utf8_lossy(&raw[..header_end]).into_owned();
        let content_length = headers
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                if name.eq_ignore_ascii_case("content-length") {
                    value.trim().parse::<usize>().ok()
                } else {
                    None
                }
            })
            .unwrap_or(0);

        while raw.len() < header_end + content_length {
            let read = stream.read(&mut buffer).expect("read request body");
            if read == 0 {
                break;
            }
            raw.extend_from_slice(&buffer[..read]);
        }

        (
            headers,
            String::from_utf8_lossy(&raw[header_end..]).into_owned(),
        )
    }

    fn json_response(status: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    fn write_response(mut stream: TcpStream, response: &str) -> std::io::Result<()> {
        stream.write_all(response.as_bytes())?;
        stream.flush()
    }

    #[tokio::test]
    async fn native_job_runs_and_reports_step_progress() {
        let body = png_bytes(64, 64, 6);
        let server = TestServer::spawn(body.clone());
        let client = SdClient::new(server.base_url).expect("client");
        let request = build_api_request(
            "A pebble",
            42,
            &generation_input(GenerationMode::Turbo),
            &[],
        );
        let updates = Arc::new(std::sync::Mutex::new(Vec::new()));
        let updates_for_callback = Arc::clone(&updates);
        let progress = move |event: GenerationProgressEvent| {
            updates_for_callback
                .lock()
                .expect("updates lock")
                .push(event);
        };

        let result = run_image_job(&client, &request, &progress)
            .await
            .expect("job completes");
        assert_eq!(result, body);

        let sent = server.request_body.recv().expect("submission body");
        let sent: Value = serde_json::from_str(&sent).expect("submission JSON");
        assert_eq!(sent["sample_params"]["sample_steps"], 8);
        assert_eq!(sent["preview"], "none");

        let updates = updates.lock().expect("updates lock");
        assert!(updates.iter().any(|event| {
            event.stage == "sampling"
                && event.completed == Some(2)
                && event.total == Some(8)
                && event.unit.as_deref() == Some("steps")
        }));

        assert!(server.completed.recv().expect("server completion"));
    }

    #[tokio::test]
    async fn generated_files_are_written_and_registered() {
        let temporary = tempdir().expect("temporary directory");
        let workspace_root = temporary.path().join("workspace");
        fs::create_dir_all(&workspace_root).expect("create workspace");
        let workspace = WorkspaceManager::new(
            temporary.path().join("config").join("settings.json"),
            temporary.path().join("models"),
        );
        workspace
            .open_workspace(workspace_root.to_str().expect("UTF-8 workspace path"))
            .expect("open workspace");

        let bytes = png_bytes(1024, 768, 6);
        let png = inspect_png(&bytes).expect("PNG");
        let input = generation_input(GenerationMode::Turbo);
        let generation = persist_generated_image(
            &workspace,
            &workspace_root,
            &bytes,
            &png,
            &input,
            &input.prompt,
            42,
            &["/refs/one.png".to_string()],
        )
        .await
        .expect("persist generation");

        assert_eq!(generation.prompt, "A smooth pebble on a windowsill");
        assert_eq!(generation.mode, GenerationMode::Turbo);
        assert_eq!(generation.seed, 42);
        assert_eq!(generation.width, 1024);
        assert_eq!(generation.height, 768);
        assert!(generation.is_rgba);
        assert_eq!(generation.references, vec!["/refs/one.png"]);
        assert!(generation.filename.ends_with(".png"));
        assert_eq!(
            fs::read(workspace_root.join(&generation.filename)).expect("saved PNG"),
            bytes
        );
        assert_eq!(
            workspace
                .get_generation(generation.id)
                .expect("stored generation"),
            generation
        );
    }
}
