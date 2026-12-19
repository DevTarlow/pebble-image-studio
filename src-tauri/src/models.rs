use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use reqwest::Client;
use serde::{Deserialize, Serialize};

use crate::downloader::{download_and_verify, verify_sha256, DownloadPhase, DownloadProgress};
use crate::error::CommandError;
use crate::workspace::GenerationMode;

const MANIFEST_JSON: &str = include_str!("../models.json");
const MANIFEST_SCHEMA_VERSION: u32 = 1;
const VERIFIED_DIRECTORY: &str = ".pebble-verified";
const HASH_CHARS: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModelRole {
    Turbo,
    Base,
    TextEncoder,
    Mmproj,
    Vae,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelSpec {
    id: String,
    role: ModelRole,
    label: String,
    repo: String,
    revision: String,
    remote_path: String,
    file_name: String,
    size_bytes: u64,
    sha256: String,
    quant: String,
    #[serde(default)]
    tier_quant: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    schema_version: u32,
    models: Vec<ModelSpec>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ModelFileState {
    Missing,
    Partial,
    Unverified,
    Ready,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedModel {
    pub id: String,
    pub role: ModelRole,
    pub label: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub status: ModelFileState,
    pub available_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelPlan {
    pub models_dir: String,
    pub tier_quant: String,
    pub files: Vec<PlannedModel>,
    pub all_ready: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ModelDownloadEventStatus {
    Starting,
    Downloading,
    Verifying,
    Retrying,
    Ready,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDownloadEvent {
    pub id: String,
    pub file_name: String,
    pub status: ModelDownloadEventStatus,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub speed_bytes_per_second: u64,
    pub eta_seconds: Option<u64>,
    pub message: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VerifiedMarker {
    sha256: String,
    size_bytes: u64,
    modified_millis: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum ModelsError {
    #[error("The bundled model manifest is invalid.")]
    Manifest(String),
    #[error("We couldn't access the models folder.")]
    Io(#[source] std::io::Error),
    #[error("We couldn't save the model verification state.")]
    State(#[source] serde_json::Error),
    #[error(transparent)]
    Download(#[from] crate::downloader::DownloadError),
    #[error("The model verification state is inconsistent.")]
    InvalidState,
    #[error("The required model files are not downloaded and verified yet.")]
    NotReady { quality: bool },
}

impl From<std::io::Error> for ModelsError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<ModelsError> for CommandError {
    fn from(error: ModelsError) -> Self {
        let message = error.to_string();
        let (code, hint) = match &error {
            ModelsError::Manifest(_) => (
                "modelManifestInvalid",
                Some(
                    "This copy of Pebble Image Studio has a damaged model list. Reinstall the app."
                        .to_string(),
                ),
            ),
            ModelsError::Io(_) => (
                "modelFileError",
                Some(
                    "Check free disk space and that the models folder is writable, then try again."
                        .to_string(),
                ),
            ),
            ModelsError::State(_) | ModelsError::InvalidState => (
                "modelStateError",
                Some(
                    "The downloaded files are intact, but Pebble couldn't record their checksums. \
                     Try again."
                        .to_string(),
                ),
            ),
            ModelsError::NotReady { quality } => (
                "modelsNotReady",
                Some(if *quality {
                    "Download the High Quality model before using that mode.".to_string()
                } else {
                    "Finish downloading and verifying the required models before generating."
                        .to_string()
                }),
            ),
            ModelsError::Download(download_error) => match download_error {
                crate::downloader::DownloadError::ChecksumMismatch => (
                    "modelChecksumMismatch",
                    Some(
                        "The downloaded file didn't match its SHA-256 checksum. Try again. If it \
                         keeps happening, the model source may have changed."
                            .to_string(),
                    ),
                ),
                crate::downloader::DownloadError::HttpStatus(_) => (
                    "modelDownloadHttp",
                    Some("The model host refused the download. Try again in a moment.".to_string()),
                ),
                crate::downloader::DownloadError::Request(_) => (
                    "modelDownloadNetwork",
                    Some(
                        "Check your internet connection or proxy, then try again. Completed \
                         bytes are kept so the download can resume."
                            .to_string(),
                    ),
                ),
                crate::downloader::DownloadError::File(_) => (
                    "modelFileError",
                    Some(
                        "Check free disk space and that the models folder is writable, then \
                         try again."
                            .to_string(),
                    ),
                ),
                crate::downloader::DownloadError::RangeRejected
                | crate::downloader::DownloadError::SizeMismatch { .. }
                | crate::downloader::DownloadError::Incomplete { .. } => (
                    "modelDownloadIncomplete",
                    Some(
                        "The download stopped before the file was complete. Try again; \
                         Pebble will resume where it left off."
                            .to_string(),
                    ),
                ),
                crate::downloader::DownloadError::HashTaskFailed => (
                    "modelChecksumFailed",
                    Some(
                        "Try again. If it keeps happening, restart Pebble Image Studio."
                            .to_string(),
                    ),
                ),
            },
        };

        CommandError::new(code, message, hint)
    }
}

/// Prevents two downloads from writing the same partial files at once.
#[derive(Clone, Default)]
pub struct ModelDownloadGate {
    active: Arc<AtomicBool>,
}

pub struct ModelDownloadPermit {
    gate: ModelDownloadGate,
}

impl ModelDownloadGate {
    pub fn try_start(&self) -> Option<ModelDownloadPermit> {
        self.active
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| ModelDownloadPermit { gate: self.clone() })
    }
}

impl Drop for ModelDownloadPermit {
    fn drop(&mut self) {
        self.gate.active.store(false, Ordering::Release);
    }
}

fn load_manifest() -> Result<Manifest, ModelsError> {
    let manifest: Manifest = serde_json::from_str(MANIFEST_JSON)
        .map_err(|error| ModelsError::Manifest(error.to_string()))?;
    validate_manifest(&manifest)?;
    Ok(manifest)
}

fn validate_manifest(manifest: &Manifest) -> Result<(), ModelsError> {
    if manifest.schema_version != MANIFEST_SCHEMA_VERSION {
        return Err(manifest_error("unsupported schema version"));
    }

    let mut ids = HashSet::new();
    let mut file_names = HashSet::new();

    for model in &manifest.models {
        if !valid_identifier(&model.id) {
            return Err(manifest_error("invalid model id"));
        }
        if !ids.insert(model.id.as_str()) {
            return Err(manifest_error("duplicate model id"));
        }
        if model.label.trim().is_empty() || model.quant.trim().is_empty() {
            return Err(manifest_error("missing model label or quantization"));
        }
        if !valid_repo(&model.repo) {
            return Err(manifest_error("invalid repository"));
        }
        if !valid_revision(&model.revision) {
            return Err(manifest_error("invalid revision"));
        }
        if !valid_remote_path(&model.remote_path) || !valid_file_name(&model.file_name) {
            return Err(manifest_error("invalid model path"));
        }
        if Path::new(&model.remote_path)
            .file_name()
            .and_then(|name| name.to_str())
            != Some(model.file_name.as_str())
        {
            return Err(manifest_error("remote and local file names differ"));
        }
        if !file_names.insert(model.file_name.as_str()) {
            return Err(manifest_error("duplicate local file name"));
        }
        if model.size_bytes == 0 {
            return Err(manifest_error("invalid file size"));
        }
        if !valid_sha256(&model.sha256) {
            return Err(manifest_error("invalid SHA-256"));
        }

        if matches!(model.role, ModelRole::Turbo | ModelRole::Base)
            && !matches!(model.tier_quant.as_deref(), Some("Q4_K" | "Q6_K"))
        {
            return Err(manifest_error("missing tier quantization"));
        }
    }

    for role in [ModelRole::Turbo, ModelRole::Base] {
        // Q4 is the baseline for every supported tier. Q6 is optional because
        // a 12 GB+ machine falls back to Q4 when Q6 isn't published.
        if !manifest
            .models
            .iter()
            .any(|model| model.role == role && model.tier_quant.as_deref() == Some("Q4_K"))
        {
            return Err(manifest_error("missing baseline diffusion model"));
        }
    }

    for role in [ModelRole::TextEncoder, ModelRole::Mmproj, ModelRole::Vae] {
        if manifest
            .models
            .iter()
            .filter(|model| model.role == role)
            .count()
            != 1
        {
            return Err(manifest_error("expected one shared companion"));
        }
    }

    Ok(())
}

fn manifest_error(message: &str) -> ModelsError {
    ModelsError::Manifest(message.to_string())
}

fn valid_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.')
        })
}

fn valid_repo(value: &str) -> bool {
    let mut parts = value.split('/');
    let owner = parts.next().unwrap_or_default();
    let name = parts.next().unwrap_or_default();
    if parts.next().is_some() || owner.is_empty() || name.is_empty() {
        return false;
    }

    value.chars().all(|character| {
        character.is_ascii_alphanumeric() || matches!(character, '/' | '-' | '_' | '.')
    })
}

fn valid_revision(value: &str) -> bool {
    value.len() == 40 && value.chars().all(|character| character.is_ascii_hexdigit())
}

fn valid_sha256(value: &str) -> bool {
    value.len() == HASH_CHARS
        && value
            .chars()
            .all(|character| character.is_ascii_digit() || matches!(character, 'a'..='f'))
}

fn valid_file_name(value: &str) -> bool {
    if value.is_empty()
        || value.chars().any(|character| {
            character.is_control()
                || matches!(
                    character,
                    '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
                )
        })
    {
        return false;
    }

    let mut components = Path::new(value).components();
    matches!(components.next(), Some(Component::Normal(_))) && components.next().is_none()
}

fn valid_remote_path(value: &str) -> bool {
    if value.is_empty() || value.contains('\\') {
        return false;
    }

    let mut components = Path::new(value).components();
    let mut count = 0;
    for component in &mut components {
        match component {
            Component::Normal(part) if !part.is_empty() => count += 1,
            _ => return false,
        }
    }

    count > 0
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '/' | '-' | '_' | '.' | '+')
        })
}

fn select_for_mode<'a>(
    manifest: &'a Manifest,
    tier_quant: &str,
    mode: GenerationMode,
) -> Result<Vec<&'a ModelSpec>, ModelsError> {
    let diffusion_role = match mode {
        GenerationMode::Turbo => ModelRole::Turbo,
        GenerationMode::Quality => ModelRole::Base,
    };
    let diffusion = |role: ModelRole| -> Option<&ModelSpec> {
        manifest
            .models
            .iter()
            .find(|model| model.role == role && model.tier_quant.as_deref() == Some(tier_quant))
            .or_else(|| {
                if tier_quant == "Q6_K" {
                    manifest.models.iter().find(|model| {
                        model.role == role && model.tier_quant.as_deref() == Some("Q4_K")
                    })
                } else {
                    None
                }
            })
    };

    let mut selected = Vec::new();
    selected.push(
        diffusion(diffusion_role)
            .ok_or_else(|| manifest_error("no diffusion model matches the detected VRAM tier"))?,
    );

    for role in [ModelRole::TextEncoder, ModelRole::Mmproj, ModelRole::Vae] {
        selected.push(
            manifest
                .models
                .iter()
                .find(|model| model.role == role)
                .ok_or_else(|| manifest_error("a shared companion is missing"))?,
        );
    }

    Ok(selected)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineModelFiles {
    pub diffusion_model: PathBuf,
    pub text_encoder: PathBuf,
    pub mmproj: PathBuf,
    pub vae: PathBuf,
}

/// Resolve the exact files the inference engine must load for a mode. Only
/// files whose SHA-256 verification marker is still valid are accepted.
pub fn engine_model_files(
    models_dir: &Path,
    tier_quant: &str,
    mode: GenerationMode,
) -> Result<EngineModelFiles, ModelsError> {
    let manifest = load_manifest()?;
    let selected = select_for_mode(&manifest, tier_quant, mode)?;

    for spec in &selected {
        if inspect_file(models_dir, spec)?.0 != ModelFileState::Ready {
            return Err(ModelsError::NotReady {
                quality: mode == GenerationMode::Quality,
            });
        }
    }

    Ok(EngineModelFiles {
        diffusion_model: models_dir.join(&selected[0].file_name),
        text_encoder: models_dir.join(&selected[1].file_name),
        mmproj: models_dir.join(&selected[2].file_name),
        vae: models_dir.join(&selected[3].file_name),
    })
}

pub fn build_plan_for_mode(
    models_dir: &Path,
    tier_quant: &str,
    mode: GenerationMode,
) -> Result<ModelPlan, ModelsError> {
    let manifest = load_manifest()?;
    let selected = select_for_mode(&manifest, tier_quant, mode)?;
    let mut files = Vec::with_capacity(selected.len());

    for spec in selected {
        let (status, available_bytes) = inspect_file(models_dir, spec)?;
        files.push(PlannedModel {
            id: spec.id.clone(),
            role: spec.role,
            label: spec.label.clone(),
            file_name: spec.file_name.clone(),
            size_bytes: spec.size_bytes,
            status,
            available_bytes,
        });
    }

    let all_ready = files
        .iter()
        .all(|file| file.status == ModelFileState::Ready);
    Ok(ModelPlan {
        models_dir: models_dir.to_string_lossy().into_owned(),
        tier_quant: tier_quant.to_string(),
        files,
        all_ready,
    })
}

fn inspect_file(models_dir: &Path, spec: &ModelSpec) -> Result<(ModelFileState, u64), ModelsError> {
    let final_path = models_dir.join(&spec.file_name);
    if let Ok(metadata) = fs::metadata(&final_path) {
        if metadata.is_file() {
            let length = metadata.len();
            if length == spec.size_bytes && marker_matches(models_dir, spec, &metadata) {
                return Ok((ModelFileState::Ready, length));
            }
            return Ok((ModelFileState::Unverified, length));
        }
    }

    let part_path = part_path_for(models_dir, spec);
    if let Ok(metadata) = fs::metadata(part_path) {
        if metadata.is_file() {
            return Ok((ModelFileState::Partial, metadata.len()));
        }
    }

    Ok((ModelFileState::Missing, 0))
}

fn part_path_for(models_dir: &Path, spec: &ModelSpec) -> PathBuf {
    models_dir.join(format!("{}.part", spec.file_name))
}

fn marker_path(models_dir: &Path, spec: &ModelSpec) -> PathBuf {
    models_dir
        .join(VERIFIED_DIRECTORY)
        .join(format!("{}.json", spec.file_name))
}

fn modified_millis(metadata: &fs::Metadata) -> Option<u64> {
    let modified = metadata.modified().ok()?;
    let millis = modified.duration_since(UNIX_EPOCH).ok()?.as_millis();
    u64::try_from(millis).ok()
}

fn marker_matches(models_dir: &Path, spec: &ModelSpec, metadata: &fs::Metadata) -> bool {
    let Some(modified_millis) = modified_millis(metadata) else {
        return false;
    };
    let Ok(bytes) = fs::read(marker_path(models_dir, spec)) else {
        return false;
    };
    let Ok(marker) = serde_json::from_slice::<VerifiedMarker>(&bytes) else {
        return false;
    };

    marker.sha256.eq_ignore_ascii_case(&spec.sha256)
        && marker.size_bytes == spec.size_bytes
        && marker.modified_millis == modified_millis
}

fn write_marker(models_dir: &Path, spec: &ModelSpec) -> Result<(), ModelsError> {
    let final_path = models_dir.join(&spec.file_name);
    let metadata = fs::metadata(final_path)?;
    let modified_millis = modified_millis(&metadata).ok_or(ModelsError::InvalidState)?;
    let marker = VerifiedMarker {
        sha256: spec.sha256.clone(),
        size_bytes: spec.size_bytes,
        modified_millis,
    };
    let json = serde_json::to_vec_pretty(&marker).map_err(ModelsError::State)?;

    let path = marker_path(models_dir, spec);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, json)?;
    Ok(())
}

fn clear_marker(models_dir: &Path, spec: &ModelSpec) {
    let _ = fs::remove_file(marker_path(models_dir, spec));
}

pub fn build_http_client() -> Result<Client, ModelsError> {
    Client::builder()
        .user_agent(concat!("PebbleImageStudio/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| ModelsError::Download(crate::downloader::DownloadError::Request(error)))
}

/// Runs the full required download set. Files already verified by a previous
/// run are skipped; complete but unverified files are hashed before use.
pub async fn download_required_models<F>(
    client: &Client,
    models_dir: &Path,
    tier_quant: &str,
    mode: GenerationMode,
    progress: F,
) -> Result<(), ModelsError>
where
    F: Fn(ModelDownloadEvent) + Send + Sync,
{
    let manifest = load_manifest()?;
    let selected = select_for_mode(&manifest, tier_quant, mode)?;
    fs::create_dir_all(models_dir)?;

    for spec in selected {
        let (status, available_bytes) = inspect_file(models_dir, spec)?;
        if status == ModelFileState::Ready {
            progress(event_for(
                spec,
                ModelDownloadEventStatus::Ready,
                available_bytes,
                spec.size_bytes,
                0,
                None,
                None,
            ));
            continue;
        }

        let final_path = models_dir.join(&spec.file_name);
        if status == ModelFileState::Unverified {
            if available_bytes == spec.size_bytes {
                progress(event_for(
                    spec,
                    ModelDownloadEventStatus::Verifying,
                    spec.size_bytes,
                    spec.size_bytes,
                    0,
                    None,
                    None,
                ));

                if verify_sha256(&final_path, &spec.sha256).await? {
                    write_marker(models_dir, spec)?;
                    progress(event_for(
                        spec,
                        ModelDownloadEventStatus::Ready,
                        spec.size_bytes,
                        spec.size_bytes,
                        0,
                        None,
                        None,
                    ));
                    continue;
                }
            }

            let _ = fs::remove_file(&final_path);
            clear_marker(models_dir, spec);
        }

        let part_path = part_path_for(models_dir, spec);
        let part_bytes = fs::metadata(&part_path).map(|meta| meta.len()).unwrap_or(0);
        progress(event_for(
            spec,
            ModelDownloadEventStatus::Starting,
            part_bytes.min(spec.size_bytes),
            spec.size_bytes,
            0,
            None,
            None,
        ));

        let url = format!(
            "https://huggingface.co/{}/resolve/{}/{}",
            spec.repo, spec.revision, spec.remote_path
        );
        let progress_ref = &progress;
        let on_transfer = |update: DownloadProgress| {
            progress_ref(event_for(
                spec,
                event_status(update.phase),
                update.downloaded_bytes,
                update.total_bytes,
                update.speed_bytes_per_second,
                update.eta_seconds,
                None,
            ));
        };

        let transfer = download_and_verify(
            client,
            &url,
            &part_path,
            &final_path,
            spec.size_bytes,
            &spec.sha256,
            &on_transfer,
        )
        .await;

        if let Err(error) = transfer {
            progress(event_for(
                spec,
                ModelDownloadEventStatus::Error,
                part_bytes.min(spec.size_bytes),
                spec.size_bytes,
                0,
                None,
                Some("The download stopped. Try again to resume it.".to_string()),
            ));
            return Err(ModelsError::Download(error));
        }

        if let Err(error) = write_marker(models_dir, spec) {
            progress(event_for(
                spec,
                ModelDownloadEventStatus::Error,
                spec.size_bytes,
                spec.size_bytes,
                0,
                None,
                Some("The model was verified but its progress could not be saved.".to_string()),
            ));
            return Err(error);
        }

        progress(event_for(
            spec,
            ModelDownloadEventStatus::Ready,
            spec.size_bytes,
            spec.size_bytes,
            0,
            None,
            None,
        ));
    }

    Ok(())
}

fn event_status(phase: DownloadPhase) -> ModelDownloadEventStatus {
    match phase {
        DownloadPhase::Downloading => ModelDownloadEventStatus::Downloading,
        DownloadPhase::Verifying => ModelDownloadEventStatus::Verifying,
        DownloadPhase::Retrying => ModelDownloadEventStatus::Retrying,
    }
}

#[allow(clippy::too_many_arguments)]
fn event_for(
    spec: &ModelSpec,
    status: ModelDownloadEventStatus,
    downloaded_bytes: u64,
    total_bytes: u64,
    speed_bytes_per_second: u64,
    eta_seconds: Option<u64>,
    message: Option<String>,
) -> ModelDownloadEvent {
    ModelDownloadEvent {
        id: spec.id.clone(),
        file_name: spec.file_name.clone(),
        status,
        downloaded_bytes,
        total_bytes,
        speed_bytes_per_second,
        eta_seconds,
        message,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    use tempfile::tempdir;

    #[test]
    fn the_bundled_manifest_is_valid_and_pins_all_required_files() {
        let manifest = load_manifest().expect("valid manifest");
        let required =
            select_for_mode(&manifest, "Q4_K", GenerationMode::Turbo).expect("Q4 required set");

        assert_eq!(
            required
                .iter()
                .map(|spec| spec.file_name.as_str())
                .collect::<Vec<_>>(),
            vec![
                "qwen-image-2.1-turbo-Q4_K_M.gguf",
                "Qwen3VL-8B-Instruct-Q4_K_M.gguf",
                "mmproj-Qwen3VL-8B-Instruct-F16.gguf",
                "qwen_image_2.1_vae_bf16.safetensors",
            ]
        );

        let high =
            select_for_mode(&manifest, "Q6_K", GenerationMode::Turbo).expect("Q6 required set");
        assert_eq!(high[0].file_name, "qwen-image-2.1-turbo-Q6_K.gguf");
    }

    #[test]
    fn q6_falls_back_to_q4_when_the_q6_entry_is_missing() {
        let mut manifest = load_manifest().expect("valid manifest");
        let q6_name = select_for_mode(&manifest, "Q6_K", GenerationMode::Turbo).expect("Q6 model")
            [0]
        .file_name
        .clone();
        manifest
            .models
            .retain(|model| model.id != "qwen-image-2.1-turbo-q6-k");
        validate_manifest(&manifest).expect("Q6 is optional for the manifest");

        let fallback = select_for_mode(&manifest, "Q6_K", GenerationMode::Turbo)
            .expect("fallback to the Q4 model");

        assert_eq!(fallback[0].file_name, "qwen-image-2.1-turbo-Q4_K_M.gguf");
        assert_eq!(q6_name, "qwen-image-2.1-turbo-Q6_K.gguf");
    }

    #[test]
    fn rejects_invalid_manifests() {
        let mut manifest = load_manifest().expect("valid manifest");
        manifest.schema_version = 2;
        assert!(validate_manifest(&manifest).is_err());

        let mut manifest = load_manifest().expect("valid manifest");
        manifest.models[0].sha256 = "not-a-hash".to_string();
        assert!(validate_manifest(&manifest).is_err());

        let mut manifest = load_manifest().expect("valid manifest");
        manifest.models[0].file_name = "../escape.gguf".to_string();
        assert!(validate_manifest(&manifest).is_err());
    }

    #[test]
    fn plan_reports_missing_partial_unverified_and_ready_files() {
        let temporary = tempdir().expect("temporary directory");
        let models_dir = temporary.path().join("models");
        fs::create_dir_all(&models_dir).expect("create models folder");
        let manifest = load_manifest().expect("valid manifest");
        let required =
            select_for_mode(&manifest, "Q4_K", GenerationMode::Turbo).expect("required files");
        let turbo = required[0];
        let encoder = required[1];

        fs::write(part_path_for(&models_dir, turbo), vec![0u8; 32]).expect("write partial file");

        fs::write(models_dir.join(&encoder.file_name), vec![0u8; 64])
            .expect("write unverified file");

        let plan =
            build_plan_for_mode(&models_dir, "Q4_K", GenerationMode::Turbo).expect("build plan");
        assert_eq!(plan.files[0].status, ModelFileState::Partial);
        assert_eq!(plan.files[0].available_bytes, 32);
        assert_eq!(plan.files[1].status, ModelFileState::Unverified);
        assert_eq!(plan.files[2].status, ModelFileState::Missing);
        assert!(!plan.all_ready);
    }

    #[test]
    fn a_marker_marks_the_file_ready_until_the_file_changes() {
        let temporary = tempdir().expect("temporary directory");
        let models_dir = temporary.path().join("models");
        fs::create_dir_all(&models_dir).expect("create models folder");
        let bytes = b"model bytes";
        let spec = ModelSpec {
            id: "test-model".to_string(),
            role: ModelRole::Turbo,
            label: "Test model".to_string(),
            repo: "owner/repository".to_string(),
            revision: "a".repeat(40),
            remote_path: "test.gguf".to_string(),
            file_name: "test.gguf".to_string(),
            size_bytes: bytes.len() as u64,
            sha256: "b".repeat(64),
            quant: "Q4_K".to_string(),
            tier_quant: Some("Q4_K".to_string()),
        };

        let final_path = models_dir.join(&spec.file_name);
        fs::write(&final_path, bytes).expect("write model file");

        assert_eq!(
            inspect_file(&models_dir, &spec).expect("inspect file").0,
            ModelFileState::Unverified
        );

        write_marker(&models_dir, &spec).expect("write marker");
        assert_eq!(
            inspect_file(&models_dir, &spec).expect("inspect file").0,
            ModelFileState::Ready
        );
        assert!(marker_matches(
            &models_dir,
            &spec,
            &fs::metadata(&final_path).expect("file metadata")
        ));

        let modified = SystemTime::now() - Duration::from_secs(60);
        let file = fs::OpenOptions::new()
            .write(true)
            .open(&final_path)
            .expect("open model file");
        file.set_modified(modified).expect("change modified time");
        drop(file);

        assert_eq!(
            inspect_file(&models_dir, &spec).expect("inspect file").0,
            ModelFileState::Unverified
        );
        assert!(!marker_matches(
            &models_dir,
            &spec,
            &fs::metadata(&final_path).expect("file metadata")
        ));
    }

    #[test]
    fn download_gate_allows_only_one_active_job() {
        let gate = ModelDownloadGate::default();
        let permit = gate.try_start().expect("first job starts");
        assert!(gate.try_start().is_none());
        drop(permit);
        assert!(gate.try_start().is_some());
    }

    #[test]
    fn engine_selection_switches_between_turbo_and_quality_models() {
        let manifest = load_manifest().expect("valid manifest");
        let turbo = select_for_mode(&manifest, "Q4_K", GenerationMode::Turbo).expect("Turbo model");
        let quality =
            select_for_mode(&manifest, "Q6_K", GenerationMode::Quality).expect("Quality model");

        assert_eq!(turbo[0].role, ModelRole::Turbo);
        assert_eq!(turbo[0].file_name, "qwen-image-2.1-turbo-Q4_K_M.gguf");
        assert_eq!(quality[0].role, ModelRole::Base);
        assert_eq!(quality[0].file_name, "qwen_image_2.1-Q6_K.gguf");
        assert_eq!(quality[1].file_name, "Qwen3VL-8B-Instruct-Q4_K_M.gguf");
        assert_eq!(quality[2].file_name, "mmproj-Qwen3VL-8B-Instruct-F16.gguf");
        assert_eq!(quality[3].file_name, "qwen_image_2.1_vae_bf16.safetensors");
    }

    #[test]
    fn engine_refuses_unverified_model_sets() {
        let temporary = tempdir().expect("temporary directory");
        let models_dir = temporary.path().join("models");
        fs::create_dir_all(&models_dir).expect("create models folder");

        let turbo = engine_model_files(&models_dir, "Q4_K", GenerationMode::Turbo)
            .expect_err("missing Turbo files");
        assert!(matches!(turbo, ModelsError::NotReady { quality: false }));

        let quality = engine_model_files(&models_dir, "Q4_K", GenerationMode::Quality)
            .expect_err("missing Quality files");
        assert!(matches!(quality, ModelsError::NotReady { quality: true }));
    }

    #[test]
    fn quality_plan_uses_the_base_model_and_shared_components() {
        let temporary = tempdir().expect("temporary directory");
        let models_dir = temporary.path().join("models");
        fs::create_dir_all(&models_dir).expect("create models folder");

        let plan = build_plan_for_mode(&models_dir, "Q4_K", GenerationMode::Quality)
            .expect("quality plan");
        let roles: Vec<ModelRole> = plan.files.iter().map(|file| file.role).collect();

        assert_eq!(
            roles,
            vec![
                ModelRole::Base,
                ModelRole::TextEncoder,
                ModelRole::Mmproj,
                ModelRole::Vae
            ]
        );
        assert!(!plan.all_ready);

        let turbo =
            build_plan_for_mode(&models_dir, "Q4_K", GenerationMode::Turbo).expect("Turbo plan");
        assert_eq!(turbo.files[0].role, ModelRole::Turbo);
    }
}
