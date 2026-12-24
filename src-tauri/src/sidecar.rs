use std::ffi::OsString;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use reqwest::Client;
use serde::Serialize;
use tokio::sync::Mutex as AsyncMutex;

use crate::error::CommandError;
use crate::models::EngineModelFiles;
use crate::sampling;

pub const IDLE_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(120);
const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(250);
const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
const GIB_BYTES: u64 = 1024 * 1024 * 1024;
/// Covers the engine's CUDA context, libraries and compute workspaces so a
/// launch budget never consumes the last free bytes on the device.
const LAUNCH_VRAM_RESERVE_BYTES: u64 = 2 * GIB_BYTES;
/// Minimum free VRAM required before starting the engine for a single-reference
/// edit or a brush edit (which passes the annotated source image as a
/// reference). One 1024×1024 reference peaks near 10–11 GB total on a 12 GB card.
pub const MINIMUM_LAUNCH_FREE_VRAM_BYTES: u64 = 10 * GIB_BYTES;
/// Minimum free VRAM required before starting the engine for non-reference jobs
/// (text-to-image and transparent PNG). Measured at `--max-vram 6.5` (8.5 GiB
/// free minus the 2 GiB reserve) on the baseline RTX 3060 12 GB with zero
/// warnings: text-to-image peaked at 7.87–7.96 GB total.
pub const MINIMUM_NON_REF_FREE_VRAM_BYTES: u64 = 8 * GIB_BYTES + 512 * 1024 * 1024;
/// Developer-only escape hatch used by `pebble-bench` when characterizing the
/// lowest safe budget. The studio never sets this.
const ALLOW_LOW_VRAM_ENV: &str = "PEBBLE_ALLOW_LOW_VRAM";
const STARTUP_LOG_TAIL_BYTES: u64 = 16 * 1024;
const DIAGNOSTIC_LOG_LIMIT_BYTES: u64 = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupFailure {
    OutOfMemory,
    CudaUnavailable,
    ModelLoad,
    Unknown,
}

#[derive(Debug, thiserror::Error)]
pub enum SidecarError {
    #[error("The local image engine isn't installed.")]
    EngineMissing,
    #[error("The local image engine couldn't start.")]
    StartFailed(#[source] std::io::Error),
    #[error("The local image engine stopped before it was ready.")]
    StartExited(StartupFailure),
    #[error("The local image engine didn't become ready in time.")]
    StartTimeout,
    #[error("The generation was stopped before the engine was ready.")]
    StartCancelled,
    #[error("We couldn't reserve a local port for the image engine.")]
    NoPort,
    #[error("There isn't enough free GPU memory to load the image model safely ({free} free; need at least {required}).", free = format_gb(*free_bytes), required = format_gb(*required_bytes))]
    InsufficientVram {
        free_bytes: u64,
        required_bytes: u64,
        for_reference: bool,
    },
}

impl From<SidecarError> for CommandError {
    fn from(error: SidecarError) -> Self {
        let (code, hint) = match &error {
            SidecarError::EngineMissing => (
                "engineNotInstalled",
                Some(
                    "The bundled engine is missing. Reinstall Pebble Image Studio, or point \
                     PEBBLE_SD_SERVER at a compatible sd-server executable."
                        .to_string(),
                ),
            ),
            SidecarError::StartFailed(_) => (
                "engineStartFailed",
                Some(
                    "Check that the engine binary is executable and that your NVIDIA driver is \
                     installed."
                        .to_string(),
                ),
            ),
            SidecarError::StartExited(failure) => match failure {
                StartupFailure::OutOfMemory => (
                    "engineStartOutOfMemory",
                    Some(
                        "Close other GPU applications, lower the VRAM cap in Advanced settings, \
                         then try again."
                            .to_string(),
                    ),
                ),
                StartupFailure::CudaUnavailable => (
                    "engineStartCudaUnavailable",
                    Some(
                        "Update or install a compatible NVIDIA driver with CUDA support, then \
                         try again."
                            .to_string(),
                    ),
                ),
                StartupFailure::ModelLoad => (
                    "engineStartModelFailed",
                    Some(
                        "Check that the model files are complete in the models folder, then \
                         retry."
                            .to_string(),
                    ),
                ),
                StartupFailure::Unknown => (
                    "engineStartExited",
                    Some(
                        "The engine closed while starting. Check the engine log and make sure \
                         the NVIDIA driver supports CUDA."
                            .to_string(),
                    ),
                ),
            },
            SidecarError::StartTimeout => (
                "engineStartTimeout",
                Some(
                    "The engine took too long to start. Try again, or lower the model size."
                        .to_string(),
                ),
            ),
            SidecarError::StartCancelled => ("cancelled", None),
            SidecarError::NoPort => (
                "enginePortUnavailable",
                Some("Close the app using that local port or try again.".to_string()),
            ),
            SidecarError::InsufficientVram {
                free_bytes,
                required_bytes,
                for_reference,
            } => {
                let shortfall = required_bytes.saturating_sub(*free_bytes);
                let hint = if *for_reference {
                    format!(
                        "Free about {} more GPU memory, or remove the reference image \
                         (text-to-image needs 8.5 GB free; reference and brush edits need 10 GB).",
                        format_gb(shortfall)
                    )
                } else {
                    format!(
                        "Close other GPU-heavy apps to free about {} more, then try again. \
                         Pebble holds back 2 GB so your desktop stays responsive.",
                        format_gb(shortfall)
                    )
                };
                ("engineInsufficientVram", Some(hint))
            }
        };

        CommandError::new(code, error.to_string(), hint)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineLaunchConfig {
    pub models: EngineModelFiles,
    pub lora_dir: PathBuf,
    pub max_vram_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub running: bool,
    pub starting: bool,
    pub generating: bool,
    pub idle_seconds: Option<u64>,
}

#[derive(Clone)]
pub struct SidecarManager {
    inner: Arc<SidecarInner>,
}

struct SidecarInner {
    binary: Option<PathBuf>,
    log_path: Option<PathBuf>,
    work_dir: Option<PathBuf>,
    idle_timeout_ms: AtomicU64,
    vram_probe: fn() -> Option<u64>,
    lifecycle: AsyncMutex<()>,
    state: Mutex<EngineState>,
    activity: Mutex<Activity>,
}

#[derive(Default)]
struct EngineState {
    running: Option<RunningEngine>,
}

struct RunningEngine {
    child: Child,
    config: EngineLaunchConfig,
    required_free_vram_bytes: u64,
    base_url: String,
    starting: bool,
}

struct Activity {
    active_generations: usize,
    last_used: Instant,
}

pub struct GenerationLease {
    inner: Arc<SidecarInner>,
}

impl Drop for GenerationLease {
    fn drop(&mut self) {
        if let Ok(mut activity) = self.inner.activity.lock() {
            activity.active_generations = activity.active_generations.saturating_sub(1);
            activity.last_used = Instant::now();
        }
    }
}

impl SidecarManager {
    pub fn new(
        binary: Option<PathBuf>,
        log_path: Option<PathBuf>,
        work_dir: Option<PathBuf>,
        idle_timeout: Duration,
    ) -> Self {
        Self::with_vram_probe(
            binary,
            log_path,
            work_dir,
            idle_timeout,
            crate::hardware::free_vram_bytes,
        )
    }

    fn with_vram_probe(
        binary: Option<PathBuf>,
        log_path: Option<PathBuf>,
        work_dir: Option<PathBuf>,
        idle_timeout: Duration,
        vram_probe: fn() -> Option<u64>,
    ) -> Self {
        let timeout_ms = idle_timeout.as_millis().min(u128::from(u64::MAX)) as u64;
        Self {
            inner: Arc::new(SidecarInner {
                binary,
                log_path,
                work_dir,
                idle_timeout_ms: AtomicU64::new(timeout_ms),
                vram_probe,
                lifecycle: AsyncMutex::new(()),
                state: Mutex::new(EngineState::default()),
                activity: Mutex::new(Activity {
                    active_generations: 0,
                    last_used: Instant::now(),
                }),
            }),
        }
    }

    pub fn idle_timeout(&self) -> Duration {
        Duration::from_millis(self.inner.idle_timeout_ms.load(Ordering::Acquire))
    }

    pub fn set_idle_timeout(&self, timeout: Duration) {
        let timeout_ms = timeout.as_millis().min(u128::from(u64::MAX)) as u64;
        self.inner
            .idle_timeout_ms
            .store(timeout_ms, Ordering::Release);
    }

    pub fn status(&self) -> EngineStatus {
        let showing = {
            let mut state = self.lock_state();
            match state.running.as_mut() {
                Some(engine) => match engine.child.try_wait() {
                    Ok(None) => Some(engine.starting),
                    _ => {
                        state.running = None;
                        None
                    }
                },
                None => None,
            }
        };

        let activity = self.lock_activity();
        let generating = activity.active_generations > 0;
        let (running, starting) = match showing {
            Some(starting) => (true, starting),
            None => (false, false),
        };
        let idle_seconds = if running {
            Some(activity.last_used.elapsed().as_secs())
        } else {
            None
        };

        EngineStatus {
            running,
            starting,
            generating,
            idle_seconds,
        }
    }

    pub fn acquire_generation(&self) -> GenerationLease {
        {
            let mut activity = self.lock_activity();
            activity.active_generations += 1;
            activity.last_used = Instant::now();
        }

        GenerationLease {
            inner: Arc::clone(&self.inner),
        }
    }

    pub async fn ensure_running(&self, config: EngineLaunchConfig) -> Result<String, SidecarError> {
        self.ensure_running_for_job(config, MINIMUM_LAUNCH_FREE_VRAM_BYTES, false, None)
            .await
    }

    pub async fn ensure_running_for_job(
        &self,
        config: EngineLaunchConfig,
        required_free_vram_bytes: u64,
        for_reference: bool,
        cancel_requested: Option<&AtomicBool>,
    ) -> Result<String, SidecarError> {
        let _lifecycle = self.inner.lifecycle.lock().await;

        if cancel_requested.is_some_and(|flag| flag.load(Ordering::Acquire)) {
            return Err(SidecarError::StartCancelled);
        }

        {
            let mut state = self.lock_state();
            let replace = match state.running.as_mut() {
                Some(engine) => match engine.child.try_wait() {
                    Ok(None) => {
                        engine.config != config
                            || engine.required_free_vram_bytes < required_free_vram_bytes
                    }
                    _ => true,
                },
                None => false,
            };

            if replace {
                if let Some(mut engine) = state.running.take() {
                    stop_child(&mut engine.child);
                }
            } else if let Some(engine) = state.running.as_ref() {
                return Ok(engine.base_url.clone());
            }
        }

        let vram_budget_bytes = {
            let probe = self.inner.vram_probe;
            let free_vram = tokio::task::spawn_blocking(probe)
                .await
                .ok()
                .flatten();
            let enforce_guard = std::env::var_os(ALLOW_LOW_VRAM_ENV).is_none();
            match launch_vram_budget(
                config.max_vram_bytes,
                free_vram,
                required_free_vram_bytes,
                enforce_guard,
            ) {
                Some(budget) => budget,
                None => {
                    return Err(SidecarError::InsufficientVram {
                        free_bytes: free_vram.unwrap_or(0),
                        required_bytes: required_free_vram_bytes,
                        for_reference,
                    });
                }
            }
        };
        let (child, base_url) = self.spawn_engine(&config, vram_budget_bytes)?;
        {
            let mut state = self.lock_state();
            state.running = Some(RunningEngine {
                child,
                config,
                required_free_vram_bytes,
                base_url: base_url.clone(),
                starting: true,
            });
        }

        let client = Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_millis(500))
            .timeout(Duration::from_secs(2))
            .build()
            .map_err(|_| SidecarError::StartExited(StartupFailure::Unknown))?;
        let started_at = Instant::now();

        loop {
            {
                let mut state = self.lock_state();
                let exited = match state.running.as_mut() {
                    Some(engine) if engine.base_url == base_url => {
                        matches!(engine.child.try_wait(), Ok(Some(_)))
                    }
                    _ => true,
                };
                if exited {
                    if state
                        .running
                        .as_ref()
                        .is_some_and(|engine| engine.base_url == base_url)
                    {
                        state.running = None;
                    }
                    return Err(self.startup_failure());
                }
            }

            if started_at.elapsed() >= STARTUP_TIMEOUT {
                self.abort_engine(&base_url);
                return Err(SidecarError::StartTimeout);
            }
            if cancel_requested.is_some_and(|flag| flag.load(Ordering::Acquire)) {
                self.abort_engine(&base_url);
                return Err(SidecarError::StartCancelled);
            }

            let health_url = format!("{base_url}/sdcpp/v1/models/status");
            if let Ok(response) = client.get(&health_url).send().await {
                if response.status().is_success() {
                    break;
                }
            }

            tokio::time::sleep(HEALTH_POLL_INTERVAL).await;
        }

        let mut state = self.lock_state();
        if let Some(engine) = state.running.as_mut() {
            if engine.base_url == base_url {
                engine.starting = false;
                return Ok(base_url);
            }
        }
        Err(self.startup_failure())
    }

    fn startup_failure(&self) -> SidecarError {
        let log = self
            .inner
            .log_path
            .as_deref()
            .and_then(read_log_tail)
            .unwrap_or_default();
        SidecarError::StartExited(classify_startup_log(&log))
    }

    pub fn log_marker(&self) -> Option<u64> {
        let path = self.inner.log_path.as_deref()?;
        std::fs::metadata(path).ok().map(|metadata| metadata.len())
    }

    pub fn failure_after(&self, marker: Option<u64>) -> Option<StartupFailure> {
        let path = self.inner.log_path.as_deref()?;
        let log = read_log_from(path, marker).unwrap_or_default();
        match classify_startup_log(&log) {
            StartupFailure::Unknown => None,
            failure => Some(failure),
        }
    }

    pub async fn unload_model(&self) -> Result<(), SidecarError> {
        let _lifecycle = self.inner.lifecycle.lock().await;
        self.kill_current();
        Ok(())
    }

    pub async fn sleep_if_idle(&self) -> bool {
        let _lifecycle = self.inner.lifecycle.lock().await;
        let mut state = self.lock_state();
        let Some(engine) = state.running.as_ref() else {
            return false;
        };
        if engine.starting {
            return false;
        }

        let should_sleep = {
            let activity = self.lock_activity();
            activity.active_generations == 0
                && activity.last_used.elapsed() >= self.idle_timeout()
        };

        if should_sleep {
            if let Some(mut engine) = state.running.take() {
                stop_child(&mut engine.child);
            }
        }

        should_sleep
    }

    /// Used by the Tauri exit hook, where awaiting is not possible.
    pub fn shutdown_now(&self) {
        self.kill_current();
    }

    fn kill_current(&self) {
        let mut state = self.lock_state();
        if let Some(mut engine) = state.running.take() {
            stop_child(&mut engine.child);
        }
    }

    fn abort_engine(&self, base_url: &str) {
        let mut state = self.lock_state();
        let ours = state
            .running
            .as_ref()
            .is_some_and(|engine| engine.base_url == base_url);
        if ours {
            if let Some(mut engine) = state.running.take() {
                stop_child(&mut engine.child);
            }
        }
    }

    fn spawn_engine(
        &self,
        config: &EngineLaunchConfig,
        vram_budget_bytes: u64,
    ) -> Result<(Child, String), SidecarError> {
        let binary = self
            .inner
            .binary
            .as_ref()
            .filter(|path| path.is_file())
            .ok_or(SidecarError::EngineMissing)?;
        let port = free_local_port()?;
        let args = engine_args(config, port, vram_budget_bytes);
        let _ = std::fs::create_dir_all(&config.lora_dir);

        let mut command = Command::new(binary);
        command.args(args).stdin(Stdio::null());

        if let Some(work_dir) = self.inner.work_dir.as_ref() {
            if work_dir.is_dir() {
                command.current_dir(work_dir);
            }
        }

        prepend_engine_library_path(&mut command, binary);
        attach_log(&mut command, self.inner.log_path.as_deref());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;

            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let child = command.spawn().map_err(SidecarError::StartFailed)?;
        Ok((child, format!("http://127.0.0.1:{port}")))
    }

    fn lock_state(&self) -> MutexGuard<'_, EngineState> {
        self.inner
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn lock_activity(&self) -> MutexGuard<'_, Activity> {
        self.inner
            .activity
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Drop for SidecarInner {
    fn drop(&mut self) {
        if let Ok(mut state) = self.state.lock() {
            if let Some(mut engine) = state.running.take() {
                stop_child(&mut engine.child);
            }
        }
    }
}

fn stop_child(child: &mut Child) {
    if matches!(child.try_wait(), Ok(None)) {
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn free_local_port() -> Result<u16, SidecarError> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| SidecarError::NoPort)?;
    listener
        .local_addr()
        .map(|address| address.port())
        .map_err(|_| SidecarError::NoPort)
}

fn prepend_engine_library_path(command: &mut Command, binary: &Path) {
    let Some(engine_dir) = binary.parent() else {
        return;
    };

    let variable = if cfg!(windows) {
        "PATH"
    } else if cfg!(target_os = "macos") {
        "DYLD_LIBRARY_PATH"
    } else {
        "LD_LIBRARY_PATH"
    };

    let mut paths = vec![engine_dir.to_path_buf()];
    if let Some(existing) = std::env::var_os(variable) {
        paths.extend(std::env::split_paths(&existing));
    }
    if let Ok(joined) = std::env::join_paths(paths) {
        command.env(variable, joined);
    }
}

fn attach_log(command: &mut Command, log_path: Option<&Path>) {
    let Some(path) = log_path else {
        command.stdout(Stdio::null()).stderr(Stdio::null());
        return;
    };

    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    match File::create(path) {
        Ok(stdout) => {
            if let Ok(stderr) = stdout.try_clone() {
                command
                    .stdout(Stdio::from(stdout))
                    .stderr(Stdio::from(stderr));
            } else {
                command.stdout(Stdio::from(stdout)).stderr(Stdio::null());
            }
        }
        Err(_) => {
            command.stdout(Stdio::null()).stderr(Stdio::null());
        }
    }
}

fn engine_args(config: &EngineLaunchConfig, port: u16, vram_budget_bytes: u64) -> Vec<OsString> {
    let mut args: Vec<OsString> = Vec::new();

    add_flag(&mut args, "--listen-ip");
    add_flag(&mut args, "127.0.0.1");
    add_flag(&mut args, "--listen-port");
    add_flag(&mut args, &port.to_string());
    add_flag(&mut args, "--diffusion-model");
    args.push(config.models.diffusion_model.as_os_str().to_os_string());
    add_flag(&mut args, "--vae");
    args.push(config.models.vae.as_os_str().to_os_string());
    add_flag(&mut args, "--llm");
    args.push(config.models.text_encoder.as_os_str().to_os_string());
    add_flag(&mut args, "--llm_vision");
    args.push(config.models.mmproj.as_os_str().to_os_string());
    // The 8B text encoder is the largest component, and sd.cpp keeps its GPU
    // weights resident after prompt encoding instead of releasing them for the
    // diffusion pass. Run it on the CPU; prompt encoding is one pass per prompt
    // and the GPU VRAM stays available for the diffusion model.
    add_flag(&mut args, "--backend");
    add_flag(&mut args, "te=cpu");
    add_flag(&mut args, "--lora-model-dir");
    args.push(config.lora_dir.as_os_str().to_os_string());
    add_flag(&mut args, "--auto-fit");
    add_flag(&mut args, "on");
    add_flag(&mut args, "--max-vram");
    add_flag(&mut args, &format_vram_gib(vram_budget_bytes));
    add_flag(&mut args, "--flash-attn");
    add_flag(&mut args, "auto");
    add_flag(&mut args, "--vae-tiling");
    add_flag(&mut args, "--offload-to-cpu");
    add_flag(&mut args, "--log-level");
    add_flag(&mut args, "info");

    add_flag(&mut args, "--sigmas");
    add_flag(&mut args, sampling::TURBO_SIGMA_PRESET);
    add_flag(&mut args, "--steps");
    add_flag(&mut args, &sampling::TURBO_STEPS.to_string());
    add_flag(&mut args, "--cfg-scale");
    add_flag(&mut args, &format!("{:.1}", sampling::TURBO_CFG_SCALE));
    add_flag(&mut args, "--sampling-method");
    add_flag(&mut args, sampling::SAMPLE_METHOD);

    args
}

fn add_flag(args: &mut Vec<OsString>, value: &str) {
    args.push(OsString::from(value));
}

fn read_log_tail(path: &Path) -> Option<String> {
    let length = std::fs::metadata(path).ok()?.len();
    read_log_range(path, length.saturating_sub(STARTUP_LOG_TAIL_BYTES))
}

fn read_log_from(path: &Path, marker: Option<u64>) -> Option<String> {
    let length = std::fs::metadata(path).ok()?.len();
    let requested = marker
        .map(|marker| marker.min(length))
        .unwrap_or_else(|| length.saturating_sub(STARTUP_LOG_TAIL_BYTES));
    let earliest = length.saturating_sub(DIAGNOSTIC_LOG_LIMIT_BYTES);
    read_log_range(path, requested.max(earliest))
}

fn read_log_range(path: &Path, offset: u64) -> Option<String> {
    let mut file = File::open(path).ok()?;
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn classify_startup_log(log: &str) -> StartupFailure {
    let lower = log.to_lowercase();

    if [
        "out of memory",
        "failed to allocate",
        "allocation failed",
        "insufficient memory",
    ]
    .iter()
    .any(|pattern| lower.contains(pattern))
    {
        return StartupFailure::OutOfMemory;
    }
    if [
        "failed to initialize cuda",
        "cuda error",
        "cuda driver",
        "no cuda-capable device",
        "cuda runtime",
        "cuda failure",
        "cuinit",
        "driver version is insufficient",
        "nvidia driver",
        "libcuda",
    ]
    .iter()
    .any(|pattern| lower.contains(pattern))
    {
        return StartupFailure::CudaUnavailable;
    }
    if [
        "failed to load model",
        "could not load model",
        "invalid model",
        "failed to open model",
        "no such file or directory",
        "unable to load model",
    ]
    .iter()
    .any(|pattern| lower.contains(pattern))
    {
        return StartupFailure::ModelLoad;
    }

    StartupFailure::Unknown
}

fn format_vram_gib(bytes: u64) -> String {
    let gib = bytes as f64 / GIB;
    // Floor to 0.1 GiB so the printed argument never exceeds the byte budget.
    let floored = (gib * 10.0).floor() / 10.0;
    if (floored - floored.round()).abs() < 0.0001 {
        format!("{floored:.0}")
    } else {
        format!("{floored:.1}")
    }
}

fn format_gb(bytes: u64) -> String {
    let gib = bytes as f64 / GIB;
    let rounded = (gib * 10.0).round() / 10.0;
    if (rounded - rounded.round()).abs() < 0.0001 {
        format!("{rounded:.0} GB")
    } else {
        format!("{rounded:.1} GB")
    }
}

fn launch_vram_budget(
    configured_cap_bytes: u64,
    free_vram_bytes: Option<u64>,
    required_free_vram_bytes: u64,
    enforce_guard: bool,
) -> Option<u64> {
    let Some(free_vram) = free_vram_bytes else {
        return Some(configured_cap_bytes);
    };
    if enforce_guard && free_vram < required_free_vram_bytes {
        return None;
    }
    let available = free_vram.saturating_sub(LAUNCH_VRAM_RESERVE_BYTES);
    Some(configured_cap_bytes.min(available))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_config() -> EngineLaunchConfig {
        EngineLaunchConfig {
            models: EngineModelFiles {
                diffusion_model: PathBuf::from("/models/turbo-q4.gguf"),
                text_encoder: PathBuf::from("/models/text.gguf"),
                mmproj: PathBuf::from("/models/mmproj.gguf"),
                vae: PathBuf::from("/models/vae.safetensors"),
            },
            lora_dir: PathBuf::from("/models/loras"),
            max_vram_bytes: 4_831_838_208,
        }
    }

    fn args_as_strings(config: &EngineLaunchConfig, port: u16) -> Vec<String> {
        engine_args(config, port, config.max_vram_bytes)
            .into_iter()
            .map(|value| value.to_string_lossy().into_owned())
            .collect()
    }

    fn value_after(args: &[String], flag: &str) -> Option<String> {
        let index = args.iter().position(|value| value == flag)?;
        args.get(index + 1).cloned()
    }

    #[test]
    fn launch_arguments_always_carry_the_vram_guardrails() {
        let args = args_as_strings(&test_config(), 18473);

        assert_eq!(
            value_after(&args, "--listen-ip").as_deref(),
            Some("127.0.0.1")
        );
        assert_eq!(
            value_after(&args, "--listen-port").as_deref(),
            Some("18473")
        );
        assert_eq!(value_after(&args, "--auto-fit").as_deref(), Some("on"));
        assert_eq!(value_after(&args, "--max-vram").as_deref(), Some("4.5"));
        assert_eq!(value_after(&args, "--backend").as_deref(), Some("te=cpu"));
        assert_eq!(value_after(&args, "--flash-attn").as_deref(), Some("auto"));
        assert!(args.iter().any(|value| value == "--vae-tiling"));
        assert!(args.iter().any(|value| value == "--offload-to-cpu"));
        assert_eq!(
            value_after(&args, "--diffusion-model").as_deref(),
            Some("/models/turbo-q4.gguf")
        );
        assert_eq!(
            value_after(&args, "--vae").as_deref(),
            Some("/models/vae.safetensors")
        );
        assert_eq!(
            value_after(&args, "--llm").as_deref(),
            Some("/models/text.gguf")
        );
        assert_eq!(
            value_after(&args, "--llm_vision").as_deref(),
            Some("/models/mmproj.gguf")
        );
        assert_eq!(
            value_after(&args, "--lora-model-dir").as_deref(),
            Some("/models/loras")
        );
    }

    #[test]
    fn turbo_uses_the_locked_schedule() {
        let turbo = args_as_strings(&test_config(), 1200);
        assert_eq!(
            value_after(&turbo, "--sigmas").as_deref(),
            Some("qwen-image-2.1-turbo")
        );
        assert_eq!(value_after(&turbo, "--steps").as_deref(), Some("8"));
        assert_eq!(value_after(&turbo, "--cfg-scale").as_deref(), Some("1.0"));
        assert_eq!(
            value_after(&turbo, "--sampling-method").as_deref(),
            Some("euler")
        );
    }

    #[test]
    fn formats_profile_caps_in_gib() {
        assert_eq!(format_vram_gib(4_831_838_208), "4.5");
        assert_eq!(format_vram_gib(6_442_450_944), "6");
        assert_eq!(format_vram_gib(10_737_418_240), "10");
        assert_eq!(format_vram_gib(8_560_000_000), "7.9");
    }

    #[test]
    fn launch_budget_follows_live_free_vram_below_the_configured_cap() {
        let configured = 10 * GIB_BYTES;

        // A contended 12 GB card: 10 GiB free minus the 2 GiB reserve.
        assert_eq!(
            launch_vram_budget(
                configured,
                Some(10 * GIB_BYTES),
                MINIMUM_LAUNCH_FREE_VRAM_BYTES,
                true
            ),
            Some(8 * GIB_BYTES)
        );
        // An idle 16 GB+ card keeps the profile cap.
        assert_eq!(
            launch_vram_budget(
                configured,
                Some(14 * GIB_BYTES),
                MINIMUM_LAUNCH_FREE_VRAM_BYTES,
                true
            ),
            Some(configured)
        );
        // A lower manual/profile cap is never widened.
        assert_eq!(
            launch_vram_budget(
                4_831_838_208,
                Some(14 * GIB_BYTES),
                MINIMUM_LAUNCH_FREE_VRAM_BYTES,
                true
            ),
            Some(4_831_838_208)
        );
    }

    #[test]
    fn launch_refuses_when_free_vram_cannot_cover_the_model_and_reserve() {
        let configured = 10 * GIB_BYTES;

        assert_eq!(
            launch_vram_budget(configured, Some(0), MINIMUM_LAUNCH_FREE_VRAM_BYTES, true),
            None
        );
        assert_eq!(
            launch_vram_budget(
                configured,
                Some(GIB_BYTES),
                MINIMUM_LAUNCH_FREE_VRAM_BYTES,
                true
            ),
            None
        );
        assert_eq!(
            launch_vram_budget(
                configured,
                Some(MINIMUM_LAUNCH_FREE_VRAM_BYTES - 1),
                MINIMUM_LAUNCH_FREE_VRAM_BYTES,
                true
            ),
            None
        );
        assert_eq!(
            launch_vram_budget(
                configured,
                Some(MINIMUM_LAUNCH_FREE_VRAM_BYTES),
                MINIMUM_LAUNCH_FREE_VRAM_BYTES,
                true
            ),
            Some(8 * GIB_BYTES)
        );
        // Non-reference jobs (text-to-image, transparent, mask edit) use the
        // measured 8.5 GiB floor while reference edits keep 10 GiB.
        assert_eq!(
            launch_vram_budget(
                configured,
                Some(MINIMUM_NON_REF_FREE_VRAM_BYTES),
                MINIMUM_NON_REF_FREE_VRAM_BYTES,
                true
            ),
            Some(6 * GIB_BYTES + 512 * 1024 * 1024)
        );
        assert_eq!(
            launch_vram_budget(
                configured,
                Some(MINIMUM_NON_REF_FREE_VRAM_BYTES - 1),
                MINIMUM_NON_REF_FREE_VRAM_BYTES,
                true
            ),
            None
        );
        assert_eq!(
            launch_vram_budget(
                configured,
                Some(MINIMUM_NON_REF_FREE_VRAM_BYTES),
                MINIMUM_LAUNCH_FREE_VRAM_BYTES,
                true
            ),
            None
        );
        assert_eq!(
            launch_vram_budget(configured, None, MINIMUM_LAUNCH_FREE_VRAM_BYTES, true),
            Some(configured)
        );
    }

    #[test]
    fn insufficient_vram_error_reports_live_free_and_required_memory() {
        let non_ref = CommandError::from(SidecarError::InsufficientVram {
            free_bytes: 8 * GIB_BYTES + 200 * 1024 * 1024,
            required_bytes: MINIMUM_NON_REF_FREE_VRAM_BYTES,
            for_reference: false,
        });
        assert!(non_ref.message.contains("8.2 GB free"));
        assert!(non_ref.message.contains("8.5 GB"));
        assert!(non_ref.hint.expect("hint").contains("0.3 GB"));

        let reference = CommandError::from(SidecarError::InsufficientVram {
            free_bytes: 9 * GIB_BYTES + 307 * 1024 * 1024,
            required_bytes: MINIMUM_LAUNCH_FREE_VRAM_BYTES,
            for_reference: true,
        });
        assert!(reference.message.contains("9.3 GB free"));
        assert!(reference.message.contains("10 GB"));
        assert!(reference.hint.expect("hint").contains("remove the reference"));
    }

    #[test]
    fn developer_override_allows_characterizing_a_lower_vram_budget() {
        let configured = 10 * GIB_BYTES;
        assert_eq!(
            launch_vram_budget(
                configured,
                Some(7 * GIB_BYTES),
                MINIMUM_LAUNCH_FREE_VRAM_BYTES,
                false
            ),
            Some(5 * GIB_BYTES)
        );
    }

    #[test]
    fn an_unconfigured_manager_reports_a_sleeping_engine() {
        let manager = SidecarManager::new(None, None, None, IDLE_TIMEOUT);
        let status = manager.status();

        assert!(!status.running);
        assert!(!status.starting);
        assert!(!status.generating);
        assert_eq!(status.idle_seconds, None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn manages_a_real_child_process_and_sleeps_when_idle() {
        use std::os::unix::fs::PermissionsExt;

        if std::process::Command::new("python3")
            .arg("--version")
            .output()
            .is_err()
        {
            // The production path does not need Python; only this test's fake
            // HTTP engine does.
            return;
        }

        let temporary = tempfile::tempdir().expect("temporary directory");
        let fake_engine = temporary.path().join("sd-server");
        std::fs::write(
            &fake_engine,
            r#"#!/usr/bin/env python3
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

port = int(sys.argv[sys.argv.index("--listen-port") + 1])

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        body = b'{"state":"empty"}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format, *args):
        pass

HTTPServer(("127.0.0.1", port), Handler).serve_forever()
"#,
        )
        .expect("write fake engine");
        std::fs::set_permissions(&fake_engine, std::fs::Permissions::from_mode(0o755))
            .expect("make fake engine executable");

        let manager = SidecarManager::with_vram_probe(
            Some(fake_engine),
            Some(temporary.path().join("engine.log")),
            Some(temporary.path().to_path_buf()),
            Duration::from_millis(150),
            || Some(12 * GIB_BYTES),
        );
        let turbo = test_config();

        let first_url = manager
            .ensure_running_for_job(turbo.clone(), MINIMUM_NON_REF_FREE_VRAM_BYTES, false, None)
            .await
            .expect("engine starts");
        let status = manager.status();
        assert!(status.running);
        assert!(!status.starting);

        let second_url = manager
            .ensure_running_for_job(turbo.clone(), MINIMUM_NON_REF_FREE_VRAM_BYTES, false, None)
            .await
            .expect("same engine is reused");
        assert_eq!(second_url, first_url);

        // Upgrading from non-reference (8.5 GiB gate) to reference (10 GiB gate)
        // must restart so live free VRAM is re-checked against the higher guard.
        let upgraded_url = manager
            .ensure_running_for_job(turbo.clone(), MINIMUM_LAUNCH_FREE_VRAM_BYTES, true, None)
            .await
            .expect("engine restarts for higher vram guard");
        assert_ne!(upgraded_url, first_url);

        let lease = manager.acquire_generation();
        assert!(manager.status().generating);
        drop(lease);
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(manager.sleep_if_idle().await);
        assert!(!manager.status().running);

        let turbo_url = manager
            .ensure_running(turbo)
            .await
            .expect("engine restarts");
        let mut changed = test_config();
        changed.max_vram_bytes -= GIB_BYTES;
        let changed_url = manager
            .ensure_running(changed)
            .await
            .expect("configuration change restarts");
        assert_ne!(turbo_url, changed_url);

        manager.unload_model().await.expect("unload");
        assert!(!manager.status().running);
    }

    #[test]
    fn startup_logs_are_classified_for_common_failures() {
        assert_eq!(
            classify_startup_log("CUDA error: out of memory"),
            StartupFailure::OutOfMemory
        );
        assert_eq!(
            classify_startup_log("ggml_cuda_init: failed to initialize CUDA: no device"),
            StartupFailure::CudaUnavailable
        );
        assert_eq!(
            classify_startup_log("failed to load model from /models/turbo.gguf"),
            StartupFailure::ModelLoad
        );
        assert_eq!(
            classify_startup_log("loaded CPU backend\n"),
            StartupFailure::Unknown
        );
    }

    #[test]
    fn startup_failures_produce_actionable_error_codes() {
        let memory: CommandError = SidecarError::StartExited(StartupFailure::OutOfMemory).into();
        assert_eq!(memory.code, "engineStartOutOfMemory");

        let cuda: CommandError = SidecarError::StartExited(StartupFailure::CudaUnavailable).into();
        assert_eq!(cuda.code, "engineStartCudaUnavailable");
        assert!(cuda.hint.expect("CUDA hint").contains("NVIDIA driver"));

        let model: CommandError = SidecarError::StartExited(StartupFailure::ModelLoad).into();
        assert_eq!(model.code, "engineStartModelFailed");
    }

    #[test]
    fn job_diagnostics_ignore_log_output_before_the_marker() {
        use std::io::Write as _;

        let temporary = tempfile::tempdir().expect("temporary directory");
        let log_path = temporary.path().join("sd-server.log");
        std::fs::write(&log_path, "old run: cudaMalloc failed: out of memory\n")
            .expect("write old log");
        let manager = SidecarManager::new(None, Some(log_path.clone()), None, IDLE_TIMEOUT);

        let marker = manager.log_marker();
        assert_eq!(manager.failure_after(marker), None);

        let mut log = std::fs::OpenOptions::new()
            .append(true)
            .open(&log_path)
            .expect("open log");
        writeln!(log, "new run: cudaMalloc failed: out of memory").expect("append log");
        drop(log);

        assert_eq!(
            manager.failure_after(marker),
            Some(StartupFailure::OutOfMemory)
        );
    }
}
