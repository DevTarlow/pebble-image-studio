use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use image::{GrayImage, ImageFormat, Rgba, RgbaImage};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::error::CommandError;
use crate::hardware;
use crate::models::{engine_model_files, ModelsError};
use crate::sampling;
use crate::sidecar::{
    EngineLaunchConfig, SidecarError, SidecarManager, StartupFailure,
    MINIMUM_LAUNCH_FREE_VRAM_BYTES, MINIMUM_NON_REF_FREE_VRAM_BYTES,
};
use crate::workspace::{
    Generation, GenerationLora, GenerationMode, NewGeneration, WorkspaceError, WorkspaceManager,
};

const MAX_REFERENCE_BYTES: u64 = 64 * 1024 * 1024;
const GIB: u64 = 1024 * 1024 * 1024;
const MAX_JOB_DURATION: Duration = Duration::from_secs(60 * 60);
const POLL_INTERVAL: Duration = Duration::from_millis(350);
const MAX_CONSECUTIVE_NETWORK_FAILURES: u32 = 5;
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
const BRUSH_HIGHLIGHT_RGB: [f32; 3] = [255.0, 30.0, 30.0];
const BRUSH_HIGHLIGHT_ALPHA: f32 = 0.55;
/// Dilate the user's stroke before sending it to sd-server so tight masks still
/// include surrounding context and push the 16 px latent mask seam outside the
/// final pixel-space blend zone.
const BRUSH_ENGINE_DILATE_PX: f32 = 16.0;
const BRUSH_COMPOSITE_INNER_PX: f32 = 6.0;
const BRUSH_COMPOSITE_FEATHER_PX: f32 = 8.0;

static SEED_COUNTER: AtomicU64 = AtomicU64::new(0);
static IMAGE_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateImageInput {
    pub prompt: String,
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
    #[serde(default)]
    pub init_image_path: Option<String>,
    #[serde(default)]
    pub mask_image: Option<String>,
    #[serde(default)]
    pub loras: Vec<GenerationLoraInput>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationLoraInput {
    pub path: String,
    pub weight: f64,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_data_url: Option<String>,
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

/// Tracks the engine job behind the in-flight generation so the stop button
/// can cancel it. Only one generation runs at a time (see GenerationGate).
#[derive(Clone, Default)]
pub struct ActiveJob {
    current: Arc<Mutex<Option<ActiveJobInfo>>>,
    generating: Arc<AtomicBool>,
    cancel_requested: Arc<AtomicBool>,
}

#[derive(Clone)]
struct ActiveJobInfo {
    base_url: String,
    job_id: String,
}

pub struct ActiveGenerationGuard {
    tracker: ActiveJob,
}

impl Drop for ActiveGenerationGuard {
    fn drop(&mut self) {
        self.tracker.generating.store(false, Ordering::Release);
        self.tracker.cancel_requested.store(false, Ordering::Release);
    }
}

pub struct ActiveJobRegistration {
    tracker: ActiveJob,
    job_id: String,
}

impl ActiveJob {
    fn begin(&self) -> ActiveGenerationGuard {
        self.cancel_requested.store(false, Ordering::Release);
        self.generating.store(true, Ordering::Release);
        ActiveGenerationGuard {
            tracker: self.clone(),
        }
    }

    fn is_cancelled(&self) -> bool {
        self.cancel_requested.load(Ordering::Acquire)
    }

    fn register(&self, base_url: &str, job_id: &str) -> ActiveJobRegistration {
        if let Ok(mut current) = self.current.lock() {
            *current = Some(ActiveJobInfo {
                base_url: base_url.to_string(),
                job_id: job_id.to_string(),
            });
        }
        ActiveJobRegistration {
            tracker: self.clone(),
            job_id: job_id.to_string(),
        }
    }

    fn clear(&self, job_id: &str) {
        if let Ok(mut current) = self.current.lock() {
            if current
                .as_ref()
                .is_some_and(|info| info.job_id == job_id)
            {
                *current = None;
            }
        }
    }
}

impl Drop for ActiveJobRegistration {
    fn drop(&mut self) {
        self.tracker.clear(&self.job_id);
    }
}

/// Cancels the tracked job or an in-flight cold start. Returns false when no
/// generation is active. A job that already finished counts as cancelled
/// successfully.
pub async fn cancel_active(tracker: &ActiveJob) -> Result<bool, GenerationError> {
    if !tracker.generating.load(Ordering::Acquire) {
        let info = tracker
            .current
            .lock()
            .ok()
            .and_then(|current| current.clone());
        let Some(info) = info else {
            return Ok(false);
        };
        let client = SdClient::new(info.base_url)?;
        client.cancel_job(&info.job_id).await?;
        return Ok(true);
    }

    tracker.cancel_requested.store(true, Ordering::Release);
    let info = tracker
        .current
        .lock()
        .ok()
        .and_then(|current| current.clone());
    if let Some(info) = info {
        let client = SdClient::new(info.base_url)?;
        client.cancel_job(&info.job_id).await?;
    }
    Ok(true)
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
    #[error("This PC doesn't have enough free system RAM to load the model.")]
    InsufficientSystemRam,
    #[error("We couldn't check available system RAM before starting the image engine.")]
    SystemRamCheckFailed,
    #[error("{0}")]
    InvalidInput(String),
    #[error("This setup supports up to {max} reference images.")]
    TooManyReferences { max: usize },
    #[error("The image engine rejected the request: {message}")]
    EngineRejected { status: u16, message: String },
    #[error("We couldn't reach the image engine.")]
    EngineUnreachable(#[source] reqwest::Error),
    #[error("The image engine stopped before the image was ready.")]
    EngineStopped,
    #[error("The generation was stopped before the image was ready.")]
    Cancelled,
    #[error("We couldn't reach the custom image endpoint.")]
    EndpointUnreachable(#[source] reqwest::Error),
    #[error("The custom image endpoint stopped responding.")]
    EndpointStopped,
    #[error("The image engine ran out of GPU memory.")]
    OutOfMemory,
    #[error("The image engine couldn't use the NVIDIA GPU.")]
    CudaUnavailable,
    #[error("The image engine couldn't load its model files.")]
    ModelLoadFailed,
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
            GenerationError::InsufficientSystemRam => (
                "engineInsufficientRam",
                Some(
                    "Close memory-heavy applications, then try again. Pebble needs at least \
                     12 GB of free system RAM before loading the model."
                        .to_string(),
                ),
            ),
            GenerationError::SystemRamCheckFailed => (
                "engineRamCheckFailed",
                Some("Close other applications and try starting the engine again.".to_string()),
            ),
            GenerationError::InvalidInput(_) => ("invalidGenerationInput", None),
            GenerationError::TooManyReferences { .. } => (
                "tooManyReferences",
                Some("Remove some reference images and try again.".to_string()),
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
            GenerationError::Cancelled => ("cancelled", None),
            GenerationError::EndpointUnreachable(_) => (
                "endpointUnreachable",
                Some(
                    "Check that your custom endpoint is running and reachable, then try again."
                        .to_string(),
                ),
            ),
            GenerationError::EndpointStopped => (
                "endpointStopped",
                Some(
                    "The custom endpoint stopped responding. Check its server and try again."
                        .to_string(),
                ),
            ),
            GenerationError::OutOfMemory => (
                "outOfMemory",
                Some(
                    "Close other GPU applications, lower the image size, or lower the VRAM cap \
                     in Advanced settings, then try again."
                        .to_string(),
                ),
            ),
            GenerationError::CudaUnavailable => (
                "engineCudaError",
                Some(
                    "Update or reinstall the NVIDIA driver, then restart Pebble Image Studio."
                        .to_string(),
                ),
            ),
            GenerationError::ModelLoadFailed => (
                "engineModelLoadFailed",
                Some(
                    "Check that the model files are complete in the models folder, then retry."
                        .to_string(),
                ),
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
                "Lower the image size, remove some reference images, or close other GPU \
                 applications, then try again."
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

fn effective_vram_cap_bytes(override_gib: Option<f64>, default_bytes: u64) -> u64 {
    match override_gib {
        Some(gib) if gib.is_finite() && gib > 0.0 => (gib * GIB as f64).round() as u64,
        _ => default_bytes,
    }
}

async fn require_engine_ram() -> Result<(), GenerationError> {
    let available = spawn_blocking_generation(hardware::available_ram_bytes)
        .await
        .map_err(|_| GenerationError::SystemRamCheckFailed)?;

    if hardware::engine_ram_is_available(available) {
        Ok(())
    } else if available.is_some() {
        Err(GenerationError::InsufficientSystemRam)
    } else {
        Err(GenerationError::SystemRamCheckFailed)
    }
}

fn with_endpoint_context(error: GenerationError, external: bool) -> GenerationError {
    if !external {
        return error;
    }
    match error {
        GenerationError::EngineUnreachable(source) => GenerationError::EndpointUnreachable(source),
        GenerationError::EngineStopped => GenerationError::EndpointStopped,
        other => other,
    }
}

fn refine_engine_failure(
    error: GenerationError,
    diagnostic: Option<StartupFailure>,
) -> GenerationError {
    if !matches!(error, GenerationError::JobFailed { .. }) {
        return error;
    }
    match diagnostic {
        Some(StartupFailure::OutOfMemory) => GenerationError::OutOfMemory,
        Some(StartupFailure::CudaUnavailable) => GenerationError::CudaUnavailable,
        Some(StartupFailure::ModelLoad) => GenerationError::ModelLoadFailed,
        Some(StartupFailure::Unknown) | None => error,
    }
}

pub async fn generate<F>(
    input: GenerateImageInput,
    workspace: &WorkspaceManager,
    sidecar: &SidecarManager,
    gate: &GenerationGate,
    active_job: &ActiveJob,
    progress: F,
) -> Result<Generation, GenerationError>
where
    F: Fn(GenerationProgressEvent) + Send + Sync,
{
    let _permit = gate.try_start().ok_or(GenerationError::Busy)?;
    let _active_guard = active_job.begin();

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
    if input.init_image_path.is_some() != input.mask_image.is_some() {
        return Err(GenerationError::InvalidInput(
            "A brush edit needs both the original image and a painted mask.".to_string(),
        ));
    }
    if let Some(mask) = &input.mask_image {
        if mask.trim().is_empty() {
            return Err(GenerationError::InvalidInput(
                "The edit mask cannot be empty.".to_string(),
            ));
        }
        if mask.len() > MAX_REFERENCE_BYTES as usize {
            return Err(GenerationError::InvalidInput(
                "The edit mask is too large.".to_string(),
            ));
        }
    }
    let seed = input.seed.unwrap_or_else(next_seed);

    let report = tokio::task::spawn_blocking(hardware::probe)
        .await
        .map_err(|_| GenerationError::HardwareProbe)?;
    if !report.supported {
        return Err(GenerationError::HardwareUnsupported);
    }
    let profile = report.profile.ok_or(GenerationError::HardwareUnsupported)?;

    let settings_workspace = workspace.clone();
    let advanced = spawn_blocking_generation(move || settings_workspace.advanced_settings())
        .await?
        .map_err(GenerationError::Workspace)?;
    let external_endpoint = advanced.endpoint_url.clone();
    let external = external_endpoint.is_some();
    if external && !input.loras.is_empty() {
        return Err(GenerationError::InvalidInput(
            "LoRA attachments are available with the built-in engine only.".to_string(),
        ));
    }

    let tags = input.reference_paths.clone();
    let max_references = profile.max_references as usize;
    let vram_cap_bytes = effective_vram_cap_bytes(advanced.vram_cap_gib, profile.max_vram_bytes);
    let references =
        spawn_blocking_generation(move || load_references(&tags, max_references)).await??;

    let brush_edit = match (input.init_image_path.clone(), input.mask_image.clone()) {
        (Some(path), Some(mask)) => {
            if references.len() + 1 > max_references {
                return Err(GenerationError::TooManyReferences {
                    max: max_references,
                });
            }
            let prepared =
                spawn_blocking_generation(move || prepare_brush_edit(&path, &mask)).await??;
            Some(prepared)
        }
        _ => None,
    };

    let workspace_for_dir = workspace.clone();
    let models_dir = spawn_blocking_generation(move || workspace_for_dir.models_directory())
        .await?
        .map_err(GenerationError::Workspace)?;
    let workspace_dir_for_files = workspace.clone();
    let workspace_dir =
        spawn_blocking_generation(move || workspace_dir_for_files.workspace_directory())
            .await?
            .map_err(GenerationError::Workspace)?;

    let _local_lease = if external {
        None
    } else {
        Some(sidecar.acquire_generation())
    };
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
        preview_data_url: None,
    });

    let (base_url, loras) = if let Some(endpoint) = external_endpoint {
        (endpoint, Vec::new())
    } else {
        require_engine_ram().await?;
        let lora_dir = models_dir.join("loras");
        let lora_inputs = input.loras.clone();
        let lora_dir_for_prepare = lora_dir.clone();
        let loras =
            spawn_blocking_generation(move || prepare_loras(&lora_inputs, &lora_dir_for_prepare))
                .await??;
        let models_for_lookup = models_dir.clone();
        let model_files =
            spawn_blocking_generation(move || engine_model_files(&models_for_lookup)).await??;
        let launch_config = EngineLaunchConfig {
            models: model_files,
            lora_dir,
            max_vram_bytes: vram_cap_bytes,
        };
        let for_reference = requires_reference_vram_guard(&references, brush_edit.as_ref());
        let required_free_vram = if for_reference {
            MINIMUM_LAUNCH_FREE_VRAM_BYTES
        } else {
            MINIMUM_NON_REF_FREE_VRAM_BYTES
        };
        let base_url = sidecar
            .ensure_running_for_job(
                launch_config,
                required_free_vram,
                for_reference,
                Some(&active_job.cancel_requested),
            )
            .await
            .map_err(|error| {
                if matches!(error, SidecarError::StartCancelled) {
                    GenerationError::Cancelled
                } else {
                    GenerationError::Sidecar(error)
                }
            })?;
        (base_url, loras)
    };

    if active_job.is_cancelled() {
        return Err(GenerationError::Cancelled);
    }

    let client = SdClient::new(base_url).map_err(|error| with_endpoint_context(error, external))?;
    let request = build_api_request(
        &prompt,
        seed,
        &input,
        &references,
        brush_edit.as_ref(),
        &loras,
    );
    let log_marker = if external { None } else { sidecar.log_marker() };
    let raw_bytes = match run_image_job(&client, &request, &progress, active_job).await {
        Ok(bytes) => bytes,
        Err(error) => {
            let error = if external {
                error
            } else {
                let sidecar = sidecar.clone();
                let diagnostic =
                    spawn_blocking_generation(move || sidecar.failure_after(log_marker)).await?;
                refine_engine_failure(error, diagnostic)
            };
            return Err(with_endpoint_context(error, external));
        }
    };
    let bytes = if let Some(brush) = brush_edit {
        spawn_blocking_generation(move || composite_brush_edit(&raw_bytes, &brush)).await??
    } else {
        raw_bytes
    };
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

/// Loads the installed pack, completes one small generation, and releases the
/// engine. Onboarding only succeeds after this passes, so a machine that
/// cannot run the model is not presented as ready.
pub async fn smoke_test<F>(
    workspace: &WorkspaceManager,
    sidecar: &SidecarManager,
    gate: &GenerationGate,
    on_progress: F,
) -> Result<(), GenerationError>
where
    F: Fn(GenerationProgressEvent) + Send + Sync + 'static,
{
    let _permit = gate.try_start().ok_or(GenerationError::Busy)?;

    let report = tokio::task::spawn_blocking(hardware::probe)
        .await
        .map_err(|_| GenerationError::HardwareProbe)?;
    if !report.supported {
        return Err(GenerationError::HardwareUnsupported);
    }
    let profile = report.profile.ok_or(GenerationError::HardwareUnsupported)?;

    let settings_workspace = workspace.clone();
    let advanced = spawn_blocking_generation(move || settings_workspace.advanced_settings())
        .await?
        .map_err(GenerationError::Workspace)?;
    let vram_cap_bytes = effective_vram_cap_bytes(advanced.vram_cap_gib, profile.max_vram_bytes);

    let workspace_for_models = workspace.clone();
    let models_dir = spawn_blocking_generation(move || workspace_for_models.models_directory())
        .await?
        .map_err(GenerationError::Workspace)?;
    let lora_dir = models_dir.join("loras");
    let models_for_lookup = models_dir.clone();
    let model_files =
        spawn_blocking_generation(move || engine_model_files(&models_for_lookup)).await??;
    require_engine_ram().await?;

    let launch_config = EngineLaunchConfig {
        models: model_files,
        lora_dir,
        max_vram_bytes: vram_cap_bytes,
    };

    on_progress(GenerationProgressEvent {
        job_id: None,
        stage: "starting".to_string(),
        detail: Some("Loading the model pack into memory…".to_string()),
        pass: None,
        completed: None,
        total: None,
        unit: None,
        elapsed_ms: None,
        message: None,
        preview_data_url: None,
    });

    let outcome = async {
        let _lease = sidecar.acquire_generation();
        let log_marker = sidecar.log_marker();
        let base_url = sidecar.ensure_running(launch_config).await?;
        let client = SdClient::new(base_url)?;
        let request = build_smoke_request();
        let active_job = ActiveJob::default();

        let bytes = match run_image_job(&client, &request, &on_progress, &active_job).await {
            Ok(bytes) => bytes,
            Err(error) => {
                let sidecar = sidecar.clone();
                let diagnostic =
                    spawn_blocking_generation(move || sidecar.failure_after(log_marker)).await?;
                return Err(refine_engine_failure(error, diagnostic));
            }
        };

        inspect_png(&bytes).ok_or(GenerationError::InvalidPng)?;
        Ok::<(), GenerationError>(())
    }
    .await;

    let _ = sidecar.unload_model().await;
    outcome
}

fn build_smoke_request() -> SdImageRequest {
    SdImageRequest {
        prompt: "A small red circle on a plain white background.".to_string(),
        negative_prompt: String::new(),
        width: 512,
        height: 512,
        seed: 1,
        batch_count: 1,
        ref_images: Vec::new(),
        init_image: None,
        mask_image: None,
        strength: None,
        sample_params: SdSampleParams {
            sample_method: sampling::SAMPLE_METHOD,
            sample_steps: sampling::TURBO_STEPS,
            custom_sigmas: Some(sampling::TURBO_SIGMAS.to_vec()),
            guidance: SdGuidance {
                txt_cfg: sampling::TURBO_CFG_SCALE,
            },
        },
        lora: Vec::new(),
        output_format: "png",
        preview: "none",
        preview_interval: None,
    }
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

struct PreparedBrushEdit {
    source_rgba: RgbaImage,
    source_has_alpha: bool,
    init_image_b64: String,
    mask_image_b64: String,
    annotated_ref_b64: String,
    composite_alpha: Vec<f32>,
}

fn requires_reference_vram_guard(
    references: &[LoadedReference],
    brush_edit: Option<&PreparedBrushEdit>,
) -> bool {
    !references.is_empty() || brush_edit.is_some()
}

fn decode_image_data_url(raw: &str) -> Result<Vec<u8>, GenerationError> {
    let trimmed = raw.trim();
    let payload = trimmed
        .split_once(',')
        .map(|(_, data)| data)
        .unwrap_or(trimmed);
    STANDARD
        .decode(payload.trim())
        .map_err(|_| GenerationError::InvalidInput("The edit mask could not be decoded.".to_string()))
}

fn encode_png_rgba(image: &RgbaImage) -> Result<Vec<u8>, GenerationError> {
    let mut cursor = std::io::Cursor::new(Vec::new());
    image
        .write_to(&mut cursor, ImageFormat::Png)
        .map_err(|_| GenerationError::InvalidInput("The edit image could not be encoded.".to_string()))?;
    Ok(cursor.into_inner())
}

fn encode_png_gray(image: &GrayImage) -> Result<Vec<u8>, GenerationError> {
    let mut cursor = std::io::Cursor::new(Vec::new());
    image
        .write_to(&mut cursor, ImageFormat::Png)
        .map_err(|_| GenerationError::InvalidInput("The edit mask could not be encoded.".to_string()))?;
    Ok(cursor.into_inner())
}

/// Computes an approximate Euclidean distance (in pixels) from every pixel to
/// the nearest painted pixel using a two-pass chamfer transform.
fn distance_from_mask(mask: &[u8], width: usize, height: usize) -> Vec<f32> {
    let inf = (width + height + 1) as f32;
    let diag = std::f32::consts::SQRT_2;
    let mut dist = vec![inf; width * height];
    for i in 0..dist.len() {
        if mask[i] > 0 {
            dist[i] = 0.0;
        }
    }

    for y in 0..height {
        for x in 0..width {
            let idx = y * width + x;
            let mut best = dist[idx];
            if x > 0 {
                best = best.min(dist[idx - 1] + 1.0);
            }
            if y > 0 {
                best = best.min(dist[idx - width] + 1.0);
                if x > 0 {
                    best = best.min(dist[idx - width - 1] + diag);
                }
                if x + 1 < width {
                    best = best.min(dist[idx - width + 1] + diag);
                }
            }
            dist[idx] = best;
        }
    }

    for y in (0..height).rev() {
        for x in (0..width).rev() {
            let idx = y * width + x;
            let mut best = dist[idx];
            if x + 1 < width {
                best = best.min(dist[idx + 1] + 1.0);
            }
            if y + 1 < height {
                best = best.min(dist[idx + width] + 1.0);
                if x + 1 < width {
                    best = best.min(dist[idx + width + 1] + diag);
                }
                if x > 0 {
                    best = best.min(dist[idx + width - 1] + diag);
                }
            }
            dist[idx] = best;
        }
    }

    dist
}

fn prepare_brush_edit(
    init_image_path: &str,
    mask_image: &str,
) -> Result<PreparedBrushEdit, GenerationError> {
    let path = Path::new(init_image_path);
    if !path.is_absolute() {
        return Err(GenerationError::InvalidInput(
            "The edit image path must be absolute.".to_string(),
        ));
    }

    let metadata = fs::metadata(path).map_err(|_| {
        GenerationError::InvalidInput(format!(
            "The image to edit could not be found: {init_image_path}"
        ))
    })?;
    if !metadata.is_file() || metadata.len() > MAX_REFERENCE_BYTES {
        return Err(GenerationError::InvalidInput(format!(
            "The image to edit is not usable: {init_image_path}"
        )));
    }

    let source_bytes = fs::read(path).map_err(|_| {
        GenerationError::InvalidInput(format!(
            "The image to edit could not be read: {init_image_path}"
        ))
    })?;
    if !source_bytes.starts_with(&PNG_SIGNATURE) {
        return Err(GenerationError::InvalidInput(format!(
            "Brush edit supports PNG source images: {init_image_path}"
        )));
    }

    let source_rgba = image::load_from_memory_with_format(&source_bytes, ImageFormat::Png)
        .map_err(|_| {
            GenerationError::InvalidInput(format!(
                "The image to edit could not be decoded: {init_image_path}"
            ))
        })?
        .to_rgba8();
    let (width, height) = source_rgba.dimensions();
    let source_has_alpha = source_rgba.pixels().any(|pixel| pixel[3] < 255);

    let mask_bytes = decode_image_data_url(mask_image)?;
    let mask_rgba = image::load_from_memory_with_format(&mask_bytes, ImageFormat::Png)
        .map_err(|_| {
            GenerationError::InvalidInput("The edit mask must be a valid PNG image.".to_string())
        })?
        .to_luma8();
    if mask_rgba.dimensions() != (width, height) {
        return Err(GenerationError::InvalidInput(
            "The edit mask dimensions do not match the source image.".to_string(),
        ));
    }

    let binary_mask: Vec<u8> = mask_rgba
        .as_raw()
        .iter()
        .map(|&value| if value > 127 { 255 } else { 0 })
        .collect();
    if !binary_mask.iter().any(|&value| value > 0) {
        return Err(GenerationError::InvalidInput(
            "Paint an area to edit before generating.".to_string(),
        ));
    }

    let dist = distance_from_mask(&binary_mask, width as usize, height as usize);
    let mut engine_mask = GrayImage::new(width, height);
    let mut annotated_ref = source_rgba.clone();
    let mut composite_alpha = Vec::with_capacity(dist.len());

    for (idx, &distance) in dist.iter().enumerate() {
        let x = (idx % width as usize) as u32;
        let y = (idx / width as usize) as u32;
        if distance <= BRUSH_ENGINE_DILATE_PX {
            engine_mask.as_mut()[idx] = 255;
            let src_px = source_rgba.get_pixel(x, y);
            // Make the red annotation visible even when painting over transparent pixels.
            let inv = 1.0 - BRUSH_HIGHLIGHT_ALPHA;
            let r = (src_px[0] as f32 * inv + BRUSH_HIGHLIGHT_RGB[0] * BRUSH_HIGHLIGHT_ALPHA)
                .round()
                .clamp(0.0, 255.0) as u8;
            let g = (src_px[1] as f32 * inv + BRUSH_HIGHLIGHT_RGB[1] * BRUSH_HIGHLIGHT_ALPHA)
                .round()
                .clamp(0.0, 255.0) as u8;
            let b = (src_px[2] as f32 * inv + BRUSH_HIGHLIGHT_RGB[2] * BRUSH_HIGHLIGHT_ALPHA)
                .round()
                .clamp(0.0, 255.0) as u8;
            annotated_ref.put_pixel(x, y, Rgba([r, g, b, 255]));
        }

        let alpha = if distance <= BRUSH_COMPOSITE_INNER_PX {
            1.0
        } else if distance >= BRUSH_COMPOSITE_INNER_PX + BRUSH_COMPOSITE_FEATHER_PX {
            0.0
        } else {
            let t = 1.0 - (distance - BRUSH_COMPOSITE_INNER_PX) / BRUSH_COMPOSITE_FEATHER_PX;
            // Smoothstep for seam-free blending.
            t * t * (3.0 - 2.0 * t)
        };
        composite_alpha.push(alpha);
    }

    let engine_mask_png = encode_png_gray(&engine_mask)?;
    let annotated_ref_png = encode_png_rgba(&annotated_ref)?;

    Ok(PreparedBrushEdit {
        source_rgba,
        source_has_alpha,
        init_image_b64: STANDARD.encode(source_bytes),
        mask_image_b64: STANDARD.encode(engine_mask_png),
        annotated_ref_b64: STANDARD.encode(annotated_ref_png),
        composite_alpha,
    })
}

fn composite_brush_edit(
    generated_png: &[u8],
    brush: &PreparedBrushEdit,
) -> Result<Vec<u8>, GenerationError> {
    let generated = image::load_from_memory_with_format(generated_png, ImageFormat::Png)
        .map_err(|_| GenerationError::InvalidPng)?
        .to_rgba8();
    let (width, height) = brush.source_rgba.dimensions();
    if generated.dimensions() != (width, height) {
        return Ok(generated_png.to_vec());
    }

    let mut output = brush.source_rgba.clone();
    for (idx, &alpha) in brush.composite_alpha.iter().enumerate() {
        if alpha <= 0.0 {
            continue;
        }
        let x = (idx % width as usize) as u32;
        let y = (idx / width as usize) as u32;
        let src = brush.source_rgba.get_pixel(x, y);
        let gen = generated.get_pixel(x, y);
        // sd-server can emit slight alpha noise (251..255) on opaque images;
        // preserve solid opacity when the source image had no transparency.
        let gen_a = if brush.source_has_alpha { gen[3] } else { 255 };
        let blended = if alpha >= 1.0 {
            Rgba([gen[0], gen[1], gen[2], gen_a])
        } else {
            let inv = 1.0 - alpha;
            let mix = |a: u8, b: u8| (a as f32 * inv + b as f32 * alpha).round().clamp(0.0, 255.0) as u8;
            Rgba([
                mix(src[0], gen[0]),
                mix(src[1], gen[1]),
                mix(src[2], gen[2]),
                mix(src[3], gen_a),
            ])
        };
        output.put_pixel(x, y, blended);
    }

    encode_png_rgba(&output)
}

fn wrap_brush_edit_prompt(prompt: &str) -> String {
    let cleaned = prompt.trim().trim_end_matches('.');
    format!(
        "Edit only the red-highlighted region: {cleaned}. Remove the red highlight and keep \
         everything else in the image identical."
    )
}

fn prepare_loras(
    loras: &[GenerationLoraInput],
    lora_dir: &Path,
) -> Result<Vec<SdLora>, GenerationError> {
    fs::create_dir_all(lora_dir).map_err(|_| {
        GenerationError::InvalidInput(
            "The LoRA folder couldn't be prepared in the models folder.".to_string(),
        )
    })?;

    let mut validated = Vec::with_capacity(loras.len());

    for lora in loras {
        let path = Path::new(&lora.path);
        let is_safetensors = path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("safetensors"));

        if !path.is_absolute() || !path.is_file() || !is_safetensors {
            return Err(GenerationError::InvalidInput(format!(
                "The LoRA file could not be found: {}",
                lora.path
            )));
        }
        if !lora.weight.is_finite() || !(-10.0..=10.0).contains(&lora.weight) {
            return Err(GenerationError::InvalidInput(
                "LoRA strength must be between -10 and 10.".to_string(),
            ));
        }

        let staged_name = staged_lora_name(path);
        let destination = lora_dir.join(&staged_name);
        let source_metadata = fs::metadata(path).map_err(|_| {
            GenerationError::InvalidInput(format!("The LoRA file couldn't be read: {}", lora.path))
        })?;
        let needs_copy = match fs::metadata(&destination) {
            Ok(target) => {
                target.len() != source_metadata.len()
                    || match (source_metadata.modified(), target.modified()) {
                        (Ok(source), Ok(target)) => source > target,
                        _ => true,
                    }
            }
            Err(_) => true,
        };
        if needs_copy {
            // Prefer a hard link on the same volume to avoid duplicating large
            // .safetensors weights; fall back to copying across filesystems.
            let _ = fs::remove_file(&destination);
            if fs::hard_link(path, &destination).is_err() {
                fs::copy(path, &destination).map_err(|_| {
                    GenerationError::InvalidInput(format!(
                        "The LoRA file couldn't be staged for the engine: {}",
                        lora.path
                    ))
                })?;
            }
        }

        validated.push(SdLora {
            path: staged_name,
            multiplier: lora.weight,
            is_high_noise: false,
        });
    }

    Ok(validated)
}

fn staged_lora_name(source: &Path) -> String {
    let canonical = fs::canonicalize(source).unwrap_or_else(|_| source.to_path_buf());
    let hash = hex::encode(Sha256::digest(canonical.to_string_lossy().as_bytes()));
    let raw_name = source
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("lora.safetensors");
    let stem = raw_name
        .rsplit_once('.')
        .map(|(stem, _)| stem)
        .unwrap_or(raw_name);
    let stem: String = stem
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_') {
                character
            } else {
                '_'
            }
        })
        .take(40)
        .collect();
    let stem = if stem.is_empty() { "lora" } else { &stem };
    format!("pebble-{}-{stem}.safetensors", &hash[..16])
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
    #[serde(skip_serializing_if = "Option::is_none")]
    init_image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mask_image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    strength: Option<f64>,
    sample_params: SdSampleParams,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    lora: Vec<SdLora>,
    output_format: &'static str,
    preview: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    preview_interval: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
struct SdLora {
    path: String,
    multiplier: f64,
    is_high_noise: bool,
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
    brush_edit: Option<&PreparedBrushEdit>,
    loras: &[SdLora],
) -> SdImageRequest {
    let edit_prompt = if brush_edit.is_some() {
        wrap_brush_edit_prompt(prompt)
    } else {
        prompt.to_string()
    };
    let request_prompt = if input.is_rgba {
        format!(
            "This is an RGBA image with transparency. {edit_prompt} The image has alpha channel \
             and the background is transparent."
        )
    } else {
        edit_prompt
    };

    let mut ref_images: Vec<String> = references
        .iter()
        .map(|reference| reference.data.clone())
        .collect();
    let (init_image, mask_image, strength) = if let Some(brush) = brush_edit {
        ref_images.insert(0, brush.annotated_ref_b64.clone());
        (
            Some(brush.init_image_b64.clone()),
            Some(brush.mask_image_b64.clone()),
            Some(1.0),
        )
    } else {
        (None, None, None)
    };

    SdImageRequest {
        prompt: request_prompt,
        negative_prompt: String::new(),
        width: input.width,
        height: input.height,
        seed,
        batch_count: 1,
        ref_images,
        init_image,
        mask_image,
        strength,
        sample_params: SdSampleParams {
            sample_method: sampling::SAMPLE_METHOD,
            sample_steps: sampling::TURBO_STEPS,
            custom_sigmas: Some(sampling::TURBO_SIGMAS.to_vec()),
            guidance: SdGuidance {
                txt_cfg: sampling::TURBO_CFG_SCALE,
            },
        },
        lora: loras.to_vec(),
        output_format: "png",
        preview: "proj",
        preview_interval: Some(1),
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
    preview: Option<JobPreview>,
    #[serde(default)]
    result: Option<JobResult>,
    #[serde(default)]
    error: Option<JobError>,
}

#[derive(Debug, Deserialize)]
struct JobPreview {
    #[serde(default)]
    b64_json: Option<String>,
    #[serde(default)]
    step: Option<u32>,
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

    async fn cancel_job(&self, job_id: &str) -> Result<(), GenerationError> {
        let response = self
            .http
            .post(format!("{}/sdcpp/v1/jobs/{}/cancel", self.base_url, job_id))
            .send()
            .await
            .map_err(GenerationError::EngineUnreachable)?;
        let status = response.status();
        if status == StatusCode::NOT_FOUND || status == StatusCode::GONE {
            // The job already finished or the engine forgot it; nothing to stop.
            return Ok(());
        }
        if !status.is_success() {
            let body = response
                .text()
                .await
                .map_err(GenerationError::EngineUnreachable)?;
            return Err(GenerationError::EngineRejected {
                status: status.as_u16(),
                message: api_error_message(status, &body),
            });
        }
        Ok(())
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
    active_job: &ActiveJob,
) -> Result<Vec<u8>, GenerationError>
where
    F: Fn(GenerationProgressEvent) + Send + Sync,
{
    let job_id = client.submit(request).await?;
    let _registration = active_job.register(&client.base_url, &job_id);
    let deadline = Instant::now() + MAX_JOB_DURATION;
    let mut last_progress_key = String::new();
    let mut last_preview_step: Option<u32> = None;
    let mut network_failures = 0;

    loop {
        if Instant::now() >= deadline {
            return Err(GenerationError::JobTimedOut);
        }

        match client.job(&job_id).await {
            Ok(job) => {
                network_failures = 0;

                let mut preview_data_url = None;
                if let Some(preview) = &job.preview {
                    if let (Some(step), Some(b64)) = (preview.step, preview.b64_json.as_deref()) {
                        if !b64.is_empty() && last_preview_step != Some(step) {
                            last_preview_step = Some(step);
                            preview_data_url = Some(if b64.starts_with("data:") {
                                b64.to_string()
                            } else {
                                format!("data:image/png;base64,{b64}")
                            });
                        }
                    }
                }

                if let Some(progress_update) = &job.progress {
                    let key = progress_key(progress_update);
                    if key != last_progress_key || preview_data_url.is_some() {
                        let mut event = progress_event(&job.id, progress_update);
                        event.preview_data_url = preview_data_url;
                        progress(event);
                        last_progress_key = key;
                    }
                }

                match job.status.as_str() {
                    "completed" => return extract_image(job),
                    "failed" => return Err(job_failure(job.error)),
                    "cancelled" => return Err(GenerationError::Cancelled),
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
        preview_data_url: None,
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

    let header_has_alpha = matches!(color_type, Some(4 | 6)) || has_transparency_chunk;
    let has_alpha = if matches!(color_type, Some(4 | 6)) {
        // sd-server may encode fully opaque images as 32-bit RGBA; inspect
        // actual pixel alpha when the stream decodes cleanly so opaque photos
        // are not mislabeled as transparent.
        has_transparent_pixels(bytes).unwrap_or(header_has_alpha)
    } else {
        has_transparency_chunk
    };
    Some(PngInfo {
        width,
        height,
        has_alpha,
    })
}

fn has_transparent_pixels(bytes: &[u8]) -> Option<bool> {
    let decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    let mut reader = decoder.read_info().ok()?;
    let info = reader.info();
    if !matches!(
        info.color_type,
        png::ColorType::Rgba | png::ColorType::GrayscaleAlpha
    ) {
        return Some(info.trns.is_some());
    }
    let buffer_size = reader.output_buffer_size()?;
    let mut buffer = vec![0u8; buffer_size];
    let frame = reader.next_frame(&mut buffer).ok()?;
    let pixels = &buffer[..frame.buffer_size()];
    let channels = match frame.color_type {
        png::ColorType::Rgba => 4usize,
        png::ColorType::GrayscaleAlpha => 2usize,
        _ => return Some(false),
    };
    let bytes_per_sample = if frame.bit_depth == png::BitDepth::Sixteen {
        2usize
    } else {
        1usize
    };
    let stride = channels * bytes_per_sample;
    let alpha_byte = (channels - 1) * bytes_per_sample;
    let transparent = pixels.chunks_exact(stride).any(|pixel| {
        if bytes_per_sample == 1 {
            // sd-server can emit minor alpha noise (251..255) on fully opaque
            // renders; require a clearly translucent pixel before treating the
            // image as transparent.
            pixel[alpha_byte] < 245
        } else {
            let alpha = u16::from_be_bytes([pixel[alpha_byte], pixel[alpha_byte + 1]]);
            alpha < 62_965
        }
    });
    Some(transparent)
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

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xedb8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

/// Inserts a UTF-8 `iTXt` chunk with keyword `pebble` directly before `IEND`
/// so saved PNGs stay self-describing without re-encoding pixel data.
fn embed_png_metadata(bytes: &[u8], metadata_json: &str) -> Vec<u8> {
    if bytes.len() < 8 || bytes[..8] != PNG_SIGNATURE {
        return bytes.to_vec();
    }

    let mut offset = 8usize;
    let mut iend_offset = None;
    while offset + 8 <= bytes.len() {
        let length = u32::from_be_bytes(match bytes[offset..offset + 4].try_into() {
            Ok(arr) => arr,
            Err(_) => return bytes.to_vec(),
        }) as usize;
        let chunk_type = &bytes[offset + 4..offset + 8];
        let Some(chunk_end) = offset
            .checked_add(8)
            .and_then(|v| v.checked_add(length))
            .and_then(|v| v.checked_add(4))
        else {
            return bytes.to_vec();
        };
        if chunk_end > bytes.len() {
            return bytes.to_vec();
        }
        if chunk_type == b"IEND" {
            iend_offset = Some(offset);
            break;
        }
        offset = chunk_end;
    }

    let Some(insert_at) = iend_offset else {
        return bytes.to_vec();
    };

    // iTXt layout: keyword\0 + compression_flag(0) + compression_method(0) +
    // language_tag\0 + translated_keyword\0 + text(UTF-8)
    let mut data = Vec::with_capacity(12 + metadata_json.len());
    data.extend_from_slice(b"pebble\0\0\0\0\0");
    data.extend_from_slice(metadata_json.as_bytes());

    let chunk_type = b"iTXt";
    let mut crc_input = Vec::with_capacity(4 + data.len());
    crc_input.extend_from_slice(chunk_type);
    crc_input.extend_from_slice(&data);
    let checksum = crc32(&crc_input);

    let mut output = Vec::with_capacity(bytes.len() + 12 + data.len());
    output.extend_from_slice(&bytes[..insert_at]);
    output.extend_from_slice(&(data.len() as u32).to_be_bytes());
    output.extend_from_slice(chunk_type);
    output.extend_from_slice(&data);
    output.extend_from_slice(&checksum.to_be_bytes());
    output.extend_from_slice(&bytes[insert_at..]);
    output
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
    let loras: Vec<GenerationLora> = input
        .loras
        .iter()
        .map(|lora| GenerationLora {
            path: lora.path.clone(),
            weight: lora.weight,
        })
        .collect();
    let is_rgba = input.is_rgba && png.has_alpha;
    let metadata = serde_json::json!({
        "app": "pebble-image-studio",
        "version": env!("CARGO_PKG_VERSION"),
        "prompt": prompt,
        "mode": "turbo",
        "model": "qwen-image-2.1-turbo-q4-k",
        "seed": seed,
        "width": png.width,
        "height": png.height,
        "isRgba": is_rgba,
        "steps": sampling::TURBO_STEPS,
        "cfg": sampling::TURBO_CFG_SCALE,
        "sampler": sampling::SAMPLE_METHOD,
        "references": references,
        "loras": loras,
    });
    let tagged_bytes = embed_png_metadata(bytes, &metadata.to_string());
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
                if let Err(error) = file.write_all(&tagged_bytes).await {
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
        mode: GenerationMode::Turbo,
        seed,
        width: png.width,
        height: png.height,
        is_rgba,
        is_favorite: false,
        bin_id: input.bin_id,
        parent_id: input.parent_id,
        references: references.to_vec(),
        loras,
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
        bytes.extend_from_slice(&[0, 0, 0, 0]);
        bytes
    }

    fn generation_input() -> GenerateImageInput {
        GenerateImageInput {
            prompt: "A smooth pebble on a windowsill".to_string(),
            width: 1024,
            height: 1024,
            seed: Some(42),
            is_rgba: false,
            bin_id: None,
            parent_id: None,
            reference_paths: Vec::new(),
            init_image_path: None,
            mask_image: None,
            loras: Vec::new(),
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

    fn encoded_rgba_png(width: u32, height: u32, pixels: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().expect("write PNG header");
            writer.write_image_data(pixels).expect("write PNG pixels");
        }
        out
    }

    #[test]
    fn png_inspection_distinguishes_opaque_rgba_from_transparent_rgba() {
        let opaque_pixels = vec![200, 120, 60, 255, 10, 20, 30, 255, 0, 0, 0, 255, 255, 255, 255, 255];
        let opaque = inspect_png(&encoded_rgba_png(2, 2, &opaque_pixels)).expect("opaque RGBA PNG");
        assert!(!opaque.has_alpha);

        let mut transparent_pixels = opaque_pixels.clone();
        transparent_pixels[7] = 128;
        let transparent =
            inspect_png(&encoded_rgba_png(2, 2, &transparent_pixels)).expect("transparent RGBA PNG");
        assert!(transparent.has_alpha);

        let mut noisy_pixels = opaque_pixels;
        noisy_pixels[3] = 251;
        noisy_pixels[7] = 254;
        let noisy = inspect_png(&encoded_rgba_png(2, 2, &noisy_pixels)).expect("noisy RGBA PNG");
        assert!(!noisy.has_alpha);
    }

    #[tokio::test]
    async fn active_job_tracks_pre_submit_cancellation() {
        let active = ActiveJob::default();
        assert!(!cancel_active(&active).await.expect("idle cancel"));

        {
            let _guard = active.begin();
            assert!(!active.is_cancelled());
            assert!(cancel_active(&active).await.expect("pre-submit cancel"));
            assert!(active.is_cancelled());
        }

        // Guard drop clears both generating and cancel_requested flags.
        assert!(!active.is_cancelled());
        assert!(!cancel_active(&active).await.expect("post-guard cancel"));
    }

    #[test]
    fn request_payload_locks_the_profile_sampling() {
        let mut turbo = generation_input();
        turbo.is_rgba = true;
        turbo.width = 1344;
        turbo.height = 768;
        let request = build_api_request("A pebble", 42, &turbo, &[], None, &[]);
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
    }

    #[test]
    fn generated_edit_fields_deserialize_from_the_frontend_contract() {
        let input: GenerateImageInput = serde_json::from_value(serde_json::json!({
            "prompt": "Make the sky purple",
            "width": 1024,
            "height": 1024,
            "isRgba": true,
            "referencePaths": ["/refs/a.png"],
            "initImagePath": "/workspace/source.png",
            "maskImage": "data:image/png;base64,AAAA",
            "loras": [{ "path": "/loras/style.safetensors", "weight": 0.55 }]
        }))
        .expect("GenerateImageInput");

        assert_eq!(input.prompt, "Make the sky purple");
        assert!(input.is_rgba);
        assert_eq!(input.seed, None);
        assert_eq!(
            input.init_image_path.as_deref(),
            Some("/workspace/source.png")
        );
        assert_eq!(
            input.mask_image.as_deref(),
            Some("data:image/png;base64,AAAA")
        );
        assert_eq!(input.loras.len(), 1);
        assert_eq!(input.loras[0].weight, 0.55);
    }

    #[test]
    fn advanced_vram_caps_override_the_profile_default_only_when_present() {
        let profile_default = 4_831_838_208;
        assert_eq!(
            effective_vram_cap_bytes(None, profile_default),
            profile_default
        );
        assert_eq!(
            effective_vram_cap_bytes(Some(6.5), profile_default),
            (6.5 * GIB as f64).round() as u64
        );
    }

    #[test]
    fn engine_failures_classify_memory_and_cuda_problems() {
        assert_eq!(
            engine_failure_details(500, "CUDA error: out of memory").0,
            "outOfMemory"
        );
        assert_eq!(
            engine_failure_details(500, "failed to allocate").0,
            "outOfMemory"
        );
        assert_eq!(
            engine_failure_details(500, "CUDA driver version is insufficient").0,
            "engineCudaError"
        );
        assert_eq!(
            engine_failure_details(500, "something else failed").0,
            "engineGenerationFailed"
        );
    }

    #[test]
    fn endpoint_context_does_not_change_local_generation_errors() {
        assert!(matches!(
            with_endpoint_context(GenerationError::EngineStopped, false),
            GenerationError::EngineStopped
        ));
        assert!(matches!(
            with_endpoint_context(GenerationError::EngineStopped, true),
            GenerationError::EndpointStopped
        ));
    }

    #[test]
    fn job_errors_use_engine_log_diagnostics_when_available() {
        let failure = || GenerationError::JobFailed {
            code: None,
            message: "line 48, column 21: prompt encoding failed".to_string(),
        };

        assert!(matches!(
            refine_engine_failure(failure(), Some(StartupFailure::OutOfMemory)),
            GenerationError::OutOfMemory
        ));
        assert!(matches!(
            refine_engine_failure(failure(), Some(StartupFailure::CudaUnavailable)),
            GenerationError::CudaUnavailable
        ));
        assert!(matches!(
            refine_engine_failure(failure(), Some(StartupFailure::ModelLoad)),
            GenerationError::ModelLoadFailed
        ));
        assert!(matches!(
            refine_engine_failure(failure(), None),
            GenerationError::JobFailed { .. }
        ));
    }

    #[test]
    fn mask_edits_and_loras_use_structured_request_fields() {
        let temporary = tempdir().expect("temporary directory");
        let source_path = temporary.path().join("source.png");
        let mut source = RgbaImage::from_pixel(64, 64, Rgba([40, 80, 120, 255]));
        source.put_pixel(32, 32, Rgba([10, 20, 30, 255]));
        fs::write(&source_path, encode_png_rgba(&source).expect("encode source"))
            .expect("write source");

        let mut mask = GrayImage::new(64, 64);
        mask.put_pixel(32, 32, image::Luma([255]));
        let mask_uri = format!(
            "data:image/png;base64,{}",
            STANDARD.encode(encode_png_gray(&mask).expect("encode mask"))
        );

        let prepared =
            prepare_brush_edit(source_path.to_str().expect("UTF-8 path"), &mask_uri)
                .expect("prepare brush edit");
        let mut edit = generation_input();
        edit.init_image_path = Some(source_path.to_string_lossy().into_owned());
        edit.mask_image = Some(mask_uri);
        let loras = vec![SdLora {
            path: "pebble-3f8c21a0b5e647d9-storybook.safetensors".to_string(),
            multiplier: 0.65,
            is_high_noise: false,
        }];

        let request = build_api_request(
            "Make the sky purple.",
            9,
            &edit,
            &[],
            Some(&prepared),
            &loras,
        );
        let value = serde_json::to_value(&request).expect("request JSON");

        assert_eq!(value["init_image"], prepared.init_image_b64);
        assert_eq!(value["mask_image"], prepared.mask_image_b64);
        assert_eq!(value["ref_images"].as_array().expect("ref array").len(), 1);
        assert_eq!(value["ref_images"][0], prepared.annotated_ref_b64);
        assert_eq!(value["strength"], 1.0);
        assert_eq!(
            value["prompt"],
            "Edit only the red-highlighted region: Make the sky purple. Remove the red highlight \
             and keep everything else in the image identical."
        );
        assert_eq!(
            value["lora"][0]["path"],
            "pebble-3f8c21a0b5e647d9-storybook.safetensors"
        );
        assert_eq!(value["lora"][0]["multiplier"], 0.65);
        assert_eq!(value["lora"][0]["is_high_noise"], false);
        assert!(requires_reference_vram_guard(&[], Some(&prepared)));
        assert!(!requires_reference_vram_guard(&[], None));
    }

    #[test]
    fn brush_edit_prepares_dilated_mask_and_red_highlight_ref() {
        let temporary = tempdir().expect("temporary directory");
        let source_path = temporary.path().join("source.png");
        let mut source = RgbaImage::from_pixel(64, 64, Rgba([100, 100, 100, 255]));
        // Transparent pixel under the painted mask should still turn visibly red.
        source.put_pixel(32, 32, Rgba([100, 100, 100, 0]));
        fs::write(&source_path, encode_png_rgba(&source).expect("encode source"))
            .expect("write source");

        let mut mask = GrayImage::new(64, 64);
        mask.put_pixel(32, 32, image::Luma([255]));
        let mask_uri = format!(
            "data:image/png;base64,{}",
            STANDARD.encode(encode_png_gray(&mask).expect("encode mask"))
        );

        let prepared =
            prepare_brush_edit(source_path.to_str().expect("UTF-8 path"), &mask_uri)
                .expect("prepare brush edit");
        assert!(prepared.source_has_alpha);

        let engine_mask = image::load_from_memory_with_format(
            &STANDARD.decode(&prepared.mask_image_b64).expect("decode mask"),
            ImageFormat::Png,
        )
        .expect("load engine mask")
        .to_luma8();
        assert_eq!(engine_mask.get_pixel(32, 32)[0], 255);
        assert_eq!(engine_mask.get_pixel(48, 32)[0], 255); // exactly 16 px away
        assert_eq!(engine_mask.get_pixel(49, 32)[0], 0); // beyond 16 px dilation

        let ref_img = image::load_from_memory_with_format(
            &STANDARD
                .decode(&prepared.annotated_ref_b64)
                .expect("decode annotated ref"),
            ImageFormat::Png,
        )
        .expect("load annotated ref")
        .to_rgba8();
        let painted = ref_img.get_pixel(32, 32);
        assert!(painted[0] > painted[1] + 80);
        assert_eq!(painted[3], 255);
        let untouched = ref_img.get_pixel(0, 0);
        assert_eq!(*untouched, Rgba([100, 100, 100, 255]));

        // Composite alpha is 1.0 inside 6 px, blends in 6..14 px, and is 0.0 beyond 14 px.
        assert_eq!(prepared.composite_alpha[32 * 64 + 32], 1.0);
        assert_eq!(prepared.composite_alpha[32 * 64 + 38], 1.0);
        let mid = prepared.composite_alpha[32 * 64 + 42];
        assert!(mid > 0.0 && mid < 1.0);
        assert_eq!(prepared.composite_alpha[32 * 64 + 46], 0.0);
    }

    #[test]
    fn brush_edit_rejects_blank_or_mismatched_masks() {
        let temporary = tempdir().expect("temporary directory");
        let source_path = temporary.path().join("source.png");
        let source = RgbaImage::from_pixel(32, 32, Rgba([20, 40, 60, 255]));
        fs::write(&source_path, encode_png_rgba(&source).expect("encode source"))
            .expect("write source");
        let source_text = source_path.to_str().expect("UTF-8 path");

        let blank_mask = GrayImage::new(32, 32);
        let blank_uri = format!(
            "data:image/png;base64,{}",
            STANDARD.encode(encode_png_gray(&blank_mask).expect("encode blank"))
        );
        let err = prepare_brush_edit(source_text, &blank_uri)
            .err()
            .expect("blank mask must fail");
        assert!(matches!(err, GenerationError::InvalidInput(_)));

        let mut wrong_size = GrayImage::new(16, 16);
        wrong_size.put_pixel(8, 8, image::Luma([255]));
        let wrong_uri = format!(
            "data:image/png;base64,{}",
            STANDARD.encode(encode_png_gray(&wrong_size).expect("encode wrong size"))
        );
        let err = prepare_brush_edit(source_text, &wrong_uri)
            .err()
            .expect("mismatched mask must fail");
        assert!(matches!(err, GenerationError::InvalidInput(_)));
    }

    #[test]
    fn brush_edit_composite_preserves_unmasked_pixels_and_clamps_opaque_alpha() {
        let temporary = tempdir().expect("temporary directory");
        let source_path = temporary.path().join("opaque.png");
        let source = RgbaImage::from_pixel(64, 64, Rgba([30, 60, 90, 255]));
        fs::write(&source_path, encode_png_rgba(&source).expect("encode source"))
            .expect("write source");

        let mut mask = GrayImage::new(64, 64);
        mask.put_pixel(32, 32, image::Luma([255]));
        let mask_uri = format!(
            "data:image/png;base64,{}",
            STANDARD.encode(encode_png_gray(&mask).expect("encode mask"))
        );
        let prepared =
            prepare_brush_edit(source_path.to_str().expect("UTF-8 path"), &mask_uri)
                .expect("prepare brush edit");

        // Simulate sd-server returning an edited image with slight alpha noise (251).
        let generated = RgbaImage::from_pixel(64, 64, Rgba([220, 180, 140, 251]));
        let generated_png = encode_png_rgba(&generated).expect("encode generated");

        let composited_bytes =
            composite_brush_edit(&generated_png, &prepared).expect("composite");
        let info = inspect_png(&composited_bytes).expect("inspect composited");
        assert!(!info.has_alpha, "opaque source must remain opaque after composite");

        let composited = image::load_from_memory_with_format(&composited_bytes, ImageFormat::Png)
            .expect("load composited")
            .to_rgba8();
        assert_eq!(*composited.get_pixel(32, 32), Rgba([220, 180, 140, 255]));
        assert_eq!(*composited.get_pixel(0, 0), Rgba([30, 60, 90, 255]));
        let feather_px = composited.get_pixel(42, 32);
        assert!(feather_px[0] > 30 && feather_px[0] < 220);
        assert_eq!(feather_px[3], 255);
    }

    #[test]
    fn brush_edit_prompt_wraps_cleanly_for_opaque_and_rgba() {
        assert_eq!(
            wrap_brush_edit_prompt("remove horns"),
            "Edit only the red-highlighted region: remove horns. Remove the red highlight and \
             keep everything else in the image identical."
        );
        assert_eq!(
            wrap_brush_edit_prompt("  Remove horns.  "),
            "Edit only the red-highlighted region: Remove horns. Remove the red highlight and \
             keep everything else in the image identical."
        );
    }

    #[test]
    fn loras_are_staged_for_the_engine_models_folder() {
        let temporary = tempdir().expect("temporary directory");
        let lora = temporary.path().join("style.safetensors");
        fs::write(&lora, b"first lora body").expect("write lora file");
        let lora_dir = temporary.path().join("models").join("loras");
        let path = lora.to_string_lossy().into_owned();

        let valid = prepare_loras(
            &[GenerationLoraInput {
                path: path.clone(),
                weight: 0.8,
            }],
            &lora_dir,
        )
        .expect("valid lora");
        assert_eq!(valid.len(), 1);
        assert_eq!(valid[0].multiplier, 0.8);
        assert!(Path::new(&valid[0].path).is_relative());
        assert!(!valid[0].path.contains(['/', '\\']));
        assert_eq!(
            fs::read(lora_dir.join(&valid[0].path)).expect("staged lora"),
            b"first lora body"
        );

        fs::write(&lora, b"a newer and longer lora body").expect("update lora file");
        let refreshed = prepare_loras(
            &[GenerationLoraInput {
                path: path.clone(),
                weight: 0.8,
            }],
            &lora_dir,
        )
        .expect("refreshed lora");
        assert_eq!(refreshed[0].path, valid[0].path);
        assert_eq!(
            fs::read(lora_dir.join(&refreshed[0].path)).expect("updated staged lora"),
            b"a newer and longer lora body"
        );

        let error = prepare_loras(
            &[GenerationLoraInput {
                path: path.clone(),
                weight: 11.0,
            }],
            &lora_dir,
        )
        .expect_err("over-range strength");
        assert!(matches!(error, GenerationError::InvalidInput(_)));

        let text_file = temporary.path().join("style.bin");
        fs::write(&text_file, b"not a lora").expect("write non-lora file");
        let error = prepare_loras(
            &[GenerationLoraInput {
                path: text_file.to_string_lossy().into_owned(),
                weight: 1.0,
            }],
            &lora_dir,
        )
        .expect_err("non-safetensors file");
        assert!(matches!(error, GenerationError::InvalidInput(_)));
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
            .expect_err("must respect the profile cap");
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
        let request = build_api_request("A pebble", 42, &generation_input(), &[], None, &[]);
        let updates = Arc::new(std::sync::Mutex::new(Vec::new()));
        let updates_for_callback = Arc::clone(&updates);
        let progress = move |event: GenerationProgressEvent| {
            updates_for_callback
                .lock()
                .expect("updates lock")
                .push(event);
        };

        let result = run_image_job(&client, &request, &progress, &ActiveJob::default())
            .await
            .expect("job completes");
        assert_eq!(result, body);

        let sent = server.request_body.recv().expect("submission body");
        let sent: Value = serde_json::from_str(&sent).expect("submission JSON");
        assert_eq!(sent["sample_params"]["sample_steps"], 8);
        assert_eq!(sent["preview"], "proj");
        assert_eq!(sent["preview_interval"], 1);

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
    async fn cancel_job_uses_post_cancel_endpoint() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind test server");
        let address = listener.local_addr().expect("test server address");
        let (method_sender, method_rx) = mpsc::channel();

        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept cancel request");
            let (request, _body) = read_request(&mut stream);
            let first_line = request.lines().next().unwrap_or_default().to_string();
            let _ = method_sender.send(first_line);
            let response = json_response("200 OK", r#"{"id":"job_1","status":"cancelled"}"#);
            let _ = write_response(stream, &response);
        });

        let client = SdClient::new(format!("http://{address}")).expect("client");
        client.cancel_job("job_1").await.expect("cancel succeeds");
        handle.join().expect("server thread");

        let request_line = method_rx.recv().expect("request line");
        assert!(
            request_line.starts_with("POST /sdcpp/v1/jobs/job_1/cancel "),
            "unexpected cancel request line: {request_line}"
        );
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
        let mut input = generation_input();
        input.is_rgba = true;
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
        let saved = fs::read(workspace_root.join(&generation.filename)).expect("saved PNG");
        assert!(saved.starts_with(&PNG_SIGNATURE));
        assert!(saved.windows(6).any(|w| w == b"pebble"));
        assert!(saved.windows(4).any(|w| w == b"iTXt"));
        assert!(inspect_png(&saved).is_some());
        assert_eq!(
            workspace
                .get_generation(generation.id)
                .expect("stored generation"),
            generation
        );

        let opaque_input = generation_input();
        let opaque_generation = persist_generated_image(
            &workspace,
            &workspace_root,
            &bytes,
            &png,
            &opaque_input,
            &opaque_input.prompt,
            43,
            &[],
        )
        .await
        .expect("persist opaque generation");
        assert!(!opaque_generation.is_rgba);
    }
}
