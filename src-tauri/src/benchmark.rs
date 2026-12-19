//! Developer-only hardware benchmark for the supported Qwen-Image profile.
//!
//! The harness uses the same engine, model pack, and generation path as the
//! studio, but writes into an isolated workspace so it never adds images to a
//! user's gallery. It requires a working NVIDIA GPU and an already-downloaded
//! model pack. Nothing is uploaded.

use std::fs;
use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde::Serialize;
use serde_json::Value;

use crate::generation::{
    generate, ActiveJob, GenerateImageInput, GenerationGate, GenerationLoraInput,
    GenerationProgressEvent,
};
use crate::hardware::{self, HardwareReport};
use crate::models::{self, ModelPlan};
use crate::sidecar::{SidecarManager, IDLE_TIMEOUT};
use crate::workspace::WorkspaceManager;

const DEFAULT_RUNS: usize = 1;
const SAMPLE_INTERVAL: Duration = Duration::from_millis(500);
const APP_IDENTIFIER: &str = "com.pebble.imagestudio";

struct Options {
    models_dir: PathBuf,
    engine: PathBuf,
    out_dir: PathBuf,
    runs: usize,
    lora: Option<PathBuf>,
    allow_low_vram: bool,
}

impl Options {
    fn usage() -> String {
        format!(
            "Usage: pebble-bench [options]\n\
             \n\
             Runs the supported Qwen-Image 2.1 Turbo profile through the real\n\
             studio generation path and writes JSON and PNG results locally.\n\
             \n\
             Options:\n\
             --models-dir <path>   The model folder (default: the folder saved\n\
                                   in Pebble Settings).\n\
             --engine <path>       Path to sd-server (default: PEBBLE_SD_SERVER,\n\
                                   or engine/sd-server in the repo).\n\
             --out <path>          Output folder (default: pebble-benchmark-<time>).\n\
             --runs <n>            Repetitions per case (default: {DEFAULT_RUNS}).\n\
             --lora <path>         Also test one LoRA at weight 1.0.\n\
             --allow-low-vram      Developer diagnostic: bypass the 10 GB free-VRAM\n\
                                   gate so a lower budget can be characterized.\n\
             --help                Show this help.\n"
        )
    }
}

fn parse_args() -> Result<Option<Options>, String> {
    let mut args = std::env::args().skip(1);
    let mut models_dir: Option<PathBuf> = None;
    let mut engine: Option<PathBuf> = None;
    let mut out_dir: Option<PathBuf> = None;
    let mut runs = DEFAULT_RUNS;
    let mut lora: Option<PathBuf> = None;
    let mut allow_low_vram = false;

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--help" | "-h" => return Ok(None),
            "--models-dir" => {
                models_dir = Some(PathBuf::from(required_value(&mut args, "--models-dir")?));
            }
            "--engine" => {
                engine = Some(PathBuf::from(required_value(&mut args, "--engine")?));
            }
            "--out" => {
                out_dir = Some(PathBuf::from(required_value(&mut args, "--out")?));
            }
            "--lora" => {
                lora = Some(PathBuf::from(required_value(&mut args, "--lora")?));
            }
            "--allow-low-vram" => {
                allow_low_vram = true;
            }
            "--runs" => {
                let value = required_value(&mut args, "--runs")?;
                runs = value
                    .parse::<usize>()
                    .map_err(|_| "--runs must be a positive whole number".to_string())?;
                if runs == 0 || runs > 20 {
                    return Err("--runs must be between 1 and 20".to_string());
                }
            }
            other => return Err(format!("Unknown argument: {other}")),
        }
    }

    let models_dir = models_dir.or_else(configured_models_dir).ok_or_else(|| {
        "No models folder found. Pass --models-dir with the folder from Pebble Settings."
            .to_string()
    })?;
    let engine = match engine {
        Some(path) => path,
        None => engine_or_default().ok_or_else(|| {
            "No sd-server found. Pass --engine or set PEBBLE_SD_SERVER.".to_string()
        })?,
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or_default();
    let out_dir = out_dir.unwrap_or_else(|| PathBuf::from(format!("pebble-benchmark-{stamp}")));

    Ok(Some(Options {
        models_dir,
        engine,
        out_dir,
        runs,
        lora,
        allow_low_vram,
    }))
}

fn required_value(args: &mut impl Iterator<Item = String>, flag: &str) -> Result<String, String> {
    args.next().ok_or_else(|| format!("{flag} needs a value"))
}

fn engine_or_default() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("PEBBLE_SD_SERVER") {
        if !path.is_empty() {
            return Some(PathBuf::from(path));
        }
    }
    let executable = if cfg!(windows) {
        "sd-server.exe"
    } else {
        "sd-server"
    };
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    [
        manifest_dir.join("engine").join(executable),
        manifest_dir.join("binaries").join(executable),
    ]
    .into_iter()
    .find(|candidate| candidate.is_file())
}

fn configured_models_dir() -> Option<PathBuf> {
    let config_dir = if cfg!(windows) {
        std::env::var_os("APPDATA").map(|path| PathBuf::from(path).join(APP_IDENTIFIER))
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|path| PathBuf::from(path).join(".config")))
            .map(|path| path.join(APP_IDENTIFIER))
    }?;
    let bytes = fs::read(config_dir.join("settings.json")).ok()?;
    models_dir_from_settings(&bytes)
}

fn models_dir_from_settings(bytes: &[u8]) -> Option<PathBuf> {
    let settings: Value = serde_json::from_slice(bytes).ok()?;
    let path = settings.get("modelsPath")?.as_str()?;
    (!path.trim().is_empty()).then(|| PathBuf::from(path))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct StageTiming {
    stage: String,
    elapsed_ms: Option<u64>,
    detail: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RunResult {
    case: String,
    run: usize,
    cold: bool,
    prompt: String,
    width: u32,
    height: u32,
    seed: i64,
    is_rgba: bool,
    references: usize,
    mask_edit: bool,
    lora: bool,
    status: &'static str,
    duration_ms: u64,
    image: Option<String>,
    error: Option<String>,
    peak_vram_used_bytes: Option<u64>,
    peak_system_ram_used_bytes: Option<u64>,
    stages: Vec<StageTiming>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BenchReport {
    schema_version: u32,
    app_version: &'static str,
    engine: String,
    models: ModelPlan,
    hardware: HardwareReport,
    runs: Vec<RunResult>,
    halted_early: bool,
    vram_guard_bypassed: bool,
    open_file_descriptors: Option<usize>,
    note: &'static str,
}

struct MemoryPeaks {
    min_free_vram: Arc<AtomicU64>,
    min_available_ram: Arc<AtomicU64>,
}

impl MemoryPeaks {
    fn start() -> (Self, Arc<AtomicBool>, thread::JoinHandle<()>) {
        let stop = Arc::new(AtomicBool::new(false));
        let peaks = Self {
            min_free_vram: Arc::new(AtomicU64::new(u64::MAX)),
            min_available_ram: Arc::new(AtomicU64::new(u64::MAX)),
        };
        let stop_thread = Arc::clone(&stop);
        let min_vram = Arc::clone(&peaks.min_free_vram);
        let min_ram = Arc::clone(&peaks.min_available_ram);
        let handle = thread::spawn(move || {
            while !stop_thread.load(Ordering::Relaxed) {
                if let Some(free) = hardware::free_vram_bytes() {
                    min_vram.fetch_min(free, Ordering::Relaxed);
                }
                if let Some(available) = hardware::available_ram_bytes() {
                    min_ram.fetch_min(available, Ordering::Relaxed);
                }
                thread::sleep(SAMPLE_INTERVAL);
            }
        });
        (peaks, stop, handle)
    }
}

fn used_from_min(total: u64, min_free: u64) -> Option<u64> {
    (min_free != u64::MAX).then_some(total.saturating_sub(min_free))
}

#[allow(clippy::too_many_arguments)]
async fn run_case(
    id: &str,
    input: &GenerateImageInput,
    runs: usize,
    cold_first_run: bool,
    workspace: &WorkspaceManager,
    workspace_dir: &Path,
    sidecar: &SidecarManager,
    gate: &GenerationGate,
    hardware: &HardwareReport,
    out: &mut Vec<RunResult>,
) -> Option<PathBuf> {
    let mut last_image = None;

    for index in 0..runs {
        let seed = input.seed.unwrap_or_default();
        let stages = Arc::new(Mutex::new(Vec::<StageTiming>::new()));
        let stages_for_progress = Arc::clone(&stages);
        let progress = move |event: GenerationProgressEvent| {
            if let Ok(mut entries) = stages_for_progress.lock() {
                if let Some(existing) = entries.iter_mut().find(|entry| entry.stage == event.stage)
                {
                    existing.elapsed_ms = event.elapsed_ms;
                    existing.detail = event.detail;
                } else {
                    entries.push(StageTiming {
                        stage: event.stage,
                        elapsed_ms: event.elapsed_ms,
                        detail: event.detail,
                    });
                }
            }
        };

        let (peaks, stop, sampler) = MemoryPeaks::start();
        let started = Instant::now();
        let active_job = ActiveJob::default();
        let outcome =
            generate(input.clone(), workspace, sidecar, gate, &active_job, progress).await;
        let duration_ms = started.elapsed().as_millis() as u64;
        stop.store(true, Ordering::Relaxed);
        let _ = sampler.join();

        let total_vram = hardware.gpu.as_ref().map(|gpu| gpu.vram_bytes);
        let total_ram = hardware.ram_bytes;
        let peak_vram = total_vram
            .and_then(|total| used_from_min(total, peaks.min_free_vram.load(Ordering::Relaxed)));
        let peak_ram = total_ram.and_then(|total| {
            used_from_min(total, peaks.min_available_ram.load(Ordering::Relaxed))
        });

        match outcome {
            Ok(generation) => {
                let path = workspace_dir.join(&generation.filename);
                last_image = Some(path.clone());
                out.push(RunResult {
                    case: id.to_string(),
                    run: index + 1,
                    cold: cold_first_run && index == 0,
                    prompt: input.prompt.clone(),
                    width: input.width,
                    height: input.height,
                    seed,
                    is_rgba: input.is_rgba,
                    references: input.reference_paths.len(),
                    mask_edit: input.mask_image.is_some(),
                    lora: !input.loras.is_empty(),
                    status: "ok",
                    duration_ms,
                    image: Some(path.to_string_lossy().into_owned()),
                    error: None,
                    peak_vram_used_bytes: peak_vram,
                    peak_system_ram_used_bytes: peak_ram,
                    stages: stages.lock().map(|value| value.clone()).unwrap_or_default(),
                });
            }
            Err(error) => {
                out.push(RunResult {
                    case: id.to_string(),
                    run: index + 1,
                    cold: cold_first_run && index == 0,
                    prompt: input.prompt.clone(),
                    width: input.width,
                    height: input.height,
                    seed,
                    is_rgba: input.is_rgba,
                    references: input.reference_paths.len(),
                    mask_edit: input.mask_image.is_some(),
                    lora: !input.loras.is_empty(),
                    status: "failed",
                    duration_ms,
                    image: None,
                    error: Some(error.to_string()),
                    peak_vram_used_bytes: peak_vram,
                    peak_system_ram_used_bytes: peak_ram,
                    stages: stages.lock().map(|value| value.clone()).unwrap_or_default(),
                });
                return last_image;
            }
        }
    }

    last_image
}

fn base_input(prompt: &str, width: u32, height: u32, seed: i64) -> GenerateImageInput {
    GenerateImageInput {
        prompt: prompt.to_string(),
        width,
        height,
        seed: Some(seed),
        is_rgba: false,
        bin_id: None,
        parent_id: None,
        reference_paths: Vec::new(),
        init_image_path: None,
        mask_image: None,
        loras: Vec::new(),
    }
}

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) -> Result<(), String> {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|error| format!("Could not write {}: {error}", path.display()))?;
        let mut data = Vec::with_capacity((width as usize) * (height as usize) * 4);
        for _ in 0..width * height {
            data.extend_from_slice(&rgba);
        }
        writer
            .write_image_data(&data)
            .map_err(|error| format!("Could not encode {}: {error}", path.display()))?;
    }
    fs::write(path, bytes).map_err(|error| format!("Could not write {}: {error}", path.display()))
}

fn write_benchmark_assets(out_dir: &Path, reference_count: usize) -> Result<Vec<PathBuf>, String> {
    let assets = out_dir.join("assets");
    fs::create_dir_all(&assets)
        .map_err(|error| format!("Could not create {}: {error}", assets.display()))?;
    let colors = [
        [178, 92, 71, 255],
        [88, 126, 156, 255],
        [112, 139, 93, 255],
        [191, 147, 78, 255],
        [126, 98, 154, 255],
        [95, 151, 143, 255],
    ];
    let mut references = Vec::with_capacity(reference_count);
    for index in 0..reference_count {
        let path = assets.join(format!("reference-{}.png", index + 1));
        write_solid_png(&path, 1024, 1024, colors[index % colors.len()])?;
        references.push(path);
    }
    Ok(references)
}

fn absolute_path(path: &Path) -> Result<PathBuf, String> {
    if path.is_absolute() {
        Ok(path.to_path_buf())
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .map_err(|error| format!("Could not resolve {}: {error}", path.display()))
    }
}

async fn execute(options: Options) -> Result<(bool, PathBuf), String> {
    let out_dir = absolute_path(&options.out_dir)?;
    fs::create_dir_all(&out_dir)
        .map_err(|error| format!("Could not create {}: {error}", out_dir.display()))?;
    let workspace_dir = out_dir.join("workspace");
    fs::create_dir_all(&workspace_dir)
        .map_err(|error| format!("Could not create {}: {error}", workspace_dir.display()))?;

    let models_dir = fs::canonicalize(&options.models_dir).map_err(|error| {
        format!(
            "Could not open models folder {}: {error}. Pass --models-dir with the folder from \
             Pebble Settings.",
            options.models_dir.display()
        )
    })?;
    let engine = fs::canonicalize(&options.engine)
        .or_else(|_| absolute_path(&options.engine))
        .map_err(|error| format!("Could not open engine: {error}"))?;
    if !engine.is_file() {
        return Err(format!("The engine was not found at {}", engine.display()));
    }
    let lora_path = match &options.lora {
        Some(path) => Some(
            fs::canonicalize(path).map_err(|error| format!("Could not open LoRA file: {error}"))?,
        ),
        None => None,
    };

    let report = tokio::task::spawn_blocking(hardware::probe)
        .await
        .map_err(|_| "The hardware check did not finish.".to_string())?;
    if !report.supported {
        return Err(report
            .blocking
            .map(|blocking| blocking.message)
            .unwrap_or_else(|| "This PC does not meet the hardware requirements.".to_string()));
    }
    let profile = report
        .profile
        .clone()
        .ok_or_else(|| "The hardware report had no profile.".to_string())?;

    let model_plan = models::build_plan(&models_dir).map_err(|error| error.to_string())?;
    if !model_plan.all_ready {
        return Err(
            "The model pack is not fully downloaded. Finish setup in Pebble before benchmarking."
                .to_string(),
        );
    }

    // Keep the report handle open for the whole run. A diagnostic run must
    // still leave a report when a long case has exhausted another resource.
    let report_path = out_dir.join("report.json");
    let mut report_file = fs::File::create(&report_path)
        .map_err(|error| format!("Could not create {}: {error}", report_path.display()))?;

    let config_dir = out_dir.join("config");
    fs::create_dir_all(&config_dir)
        .map_err(|error| format!("Could not create {}: {error}", config_dir.display()))?;
    let workspace = WorkspaceManager::new(config_dir.join("settings.json"), models_dir.clone());
    workspace
        .set_models_folder(&models_dir.to_string_lossy())
        .map_err(|error| error.to_string())?;
    workspace
        .open_workspace(&workspace_dir.to_string_lossy())
        .map_err(|error| error.to_string())?;

    let runtime_dir = out_dir.join("engine-runtime");
    fs::create_dir_all(&runtime_dir)
        .map_err(|error| format!("Could not create {}: {error}", runtime_dir.display()))?;
    let sidecar = SidecarManager::new(
        Some(engine.clone()),
        Some(runtime_dir.join("sd-server.log")),
        Some(runtime_dir),
        IDLE_TIMEOUT,
    );
    let gate = GenerationGate::default();

    let reference_count = profile.max_references as usize;
    let references = write_benchmark_assets(&out_dir, reference_count)?;
    let mask_bytes = {
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, 1024, 1024);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder
                .write_header()
                .map_err(|error| format!("Could not encode mask: {error}"))?;
            let mut data = Vec::with_capacity(1024 * 1024 * 4);
            for _ in 0..1024 * 1024 {
                data.extend_from_slice(&[255, 255, 255, 255]);
            }
            writer
                .write_image_data(&data)
                .map_err(|error| format!("Could not encode mask: {error}"))?;
        }
        bytes
    };
    let mask_uri = format!("data:image/png;base64,{}", STANDARD.encode(mask_bytes));

    let mut results = Vec::new();
    let mut halted = false;
    let square_prompt =
        "A small ceramic cup on a sunlit wooden table, soft morning light, detailed photograph";
    let square = run_case(
        "text-to-image-square",
        &base_input(square_prompt, 1024, 1024, 42),
        options.runs,
        true,
        &workspace,
        &workspace_dir,
        &sidecar,
        &gate,
        &report,
        &mut results,
    )
    .await;
    if !results.iter().all(|result| result.status == "ok") {
        halted = true;
    }

    if !halted {
        let wide = base_input(
            "A narrow cobblestone street at dusk, warm windows, cinematic wide shot",
            1344,
            768,
            43,
        );
        run_case(
            "text-to-image-wide",
            &wide,
            options.runs,
            false,
            &workspace,
            &workspace_dir,
            &sidecar,
            &gate,
            &report,
            &mut results,
        )
        .await;
        if !results.iter().all(|result| result.status == "ok") {
            halted = true;
        }
    }

    if !halted {
        let mut transparent = base_input(
            "A single smooth blue pebble, studio product photo",
            1024,
            1024,
            44,
        );
        transparent.is_rgba = true;
        run_case(
            "transparent-square",
            &transparent,
            options.runs,
            false,
            &workspace,
            &workspace_dir,
            &sidecar,
            &gate,
            &report,
            &mut results,
        )
        .await;
        if !results.iter().all(|result| result.status == "ok") {
            halted = true;
        }
    }

    if !halted {
        let mut one_ref = base_input(
            "Recreate this reference as a hand-painted postcard with visible brush texture",
            1024,
            1024,
            45,
        );
        one_ref.reference_paths = references
            .iter()
            .take(1)
            .map(|path| path.to_string_lossy().into_owned())
            .collect();
        run_case(
            "reference-edit-one",
            &one_ref,
            options.runs,
            false,
            &workspace,
            &workspace_dir,
            &sidecar,
            &gate,
            &report,
            &mut results,
        )
        .await;
        if !results.iter().all(|result| result.status == "ok") {
            halted = true;
        }
    }

    if !halted && reference_count > 1 {
        let mut max_refs = base_input(
            "Combine these references into a balanced composition with warm colors",
            1024,
            1024,
            46,
        );
        max_refs.reference_paths = references
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect();
        run_case(
            "reference-edit-max",
            &max_refs,
            options.runs,
            false,
            &workspace,
            &workspace_dir,
            &sidecar,
            &gate,
            &report,
            &mut results,
        )
        .await;
        if !results.iter().all(|result| result.status == "ok") {
            halted = true;
        }
    }

    if !halted {
        if let Some(source) = square {
            let mut mask = base_input(
                "Replace the selected area with a soft terracotta texture",
                1024,
                1024,
                47,
            );
            mask.init_image_path = Some(source.to_string_lossy().into_owned());
            mask.mask_image = Some(mask_uri);
            run_case(
                "mask-edit",
                &mask,
                options.runs,
                false,
                &workspace,
                &workspace_dir,
                &sidecar,
                &gate,
                &report,
                &mut results,
            )
            .await;
            if !results.iter().all(|result| result.status == "ok") {
                halted = true;
            }
        }
    }

    if !halted {
        if let Some(lora_path) = &lora_path {
            let mut lora = base_input(
                "A quiet portrait by a rain-streaked window, cinematic lighting",
                1024,
                1024,
                48,
            );
            lora.loras = vec![GenerationLoraInput {
                path: lora_path.to_string_lossy().into_owned(),
                weight: 1.0,
            }];
            run_case(
                "lora-square",
                &lora,
                options.runs,
                false,
                &workspace,
                &workspace_dir,
                &sidecar,
                &gate,
                &report,
                &mut results,
            )
            .await;
            if !results.iter().all(|result| result.status == "ok") {
                halted = true;
            }
        }
    }

    let _ = sidecar.unload_model().await;

    let report_document = BenchReport {
        schema_version: 1,
        app_version: env!("CARGO_PKG_VERSION"),
        engine: engine.to_string_lossy().into_owned(),
        models: model_plan,
        hardware: report,
        runs: results,
        halted_early: halted,
        vram_guard_bypassed: options.allow_low_vram,
        open_file_descriptors: open_fd_count(),
        note: "Reference and mask images are synthetic, so use their timings for memory and \
               engine-speed evidence, not for judging image quality. Text-to-image cases and an \
               optional LoRA case are for visual quality review.",
    };
    let bytes = serde_json::to_vec_pretty(&report_document)
        .map_err(|error| format!("Could not encode the report: {error}"))?;
    report_file
        .set_len(0)
        .map_err(|error| format!("Could not write {}: {error}", report_path.display()))?;
    report_file
        .seek(SeekFrom::Start(0))
        .map_err(|error| format!("Could not write {}: {error}", report_path.display()))?;
    report_file
        .write_all(&bytes)
        .and_then(|_| report_file.flush())
        .map_err(|error| format!("Could not write {}: {error}", report_path.display()))?;

    Ok((!halted, report_path))
}

fn open_fd_count() -> Option<usize> {
    #[cfg(target_os = "linux")]
    {
        std::fs::read_dir("/proc/self/fd")
            .ok()
            .map(|entries| entries.count())
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

pub fn run() -> i32 {
    let options = match parse_args() {
        Ok(Some(options)) => options,
        Ok(None) => {
            print!("{}", Options::usage());
            return 0;
        }
        Err(error) => {
            eprintln!("pebble-bench: {error}\n\n{}", Options::usage());
            return 2;
        }
    };
    if options.allow_low_vram {
        // This process is the developer benchmark, never the studio. The
        // sidecar reads the flag only for its launch-budget guard.
        std::env::set_var("PEBBLE_ALLOW_LOW_VRAM", "1");
        eprintln!(
            "pebble-bench: 10 GB free-VRAM guard bypassed for this diagnostic run; \
             memory failures are expected at low free VRAM."
        );
    }

    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("pebble-bench: could not start the async runtime: {error}");
            return 1;
        }
    };

    match runtime.block_on(execute(options)) {
        Ok((ok, report)) => {
            println!("report: {}", report.display());
            if ok {
                0
            } else {
                1
            }
        }
        Err(error) => {
            eprintln!("pebble-bench: {error}");
            2
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn png_fixtures_have_a_valid_header() {
        let directory =
            std::env::temp_dir().join(format!("pebble-bench-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).expect("temp directory");
        let path = directory.join("fixture.png");
        write_solid_png(&path, 4, 4, [1, 2, 3, 255]).expect("write png");
        let bytes = fs::read(&path).expect("read png");
        assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
        assert_eq!(&bytes[16..20], &[0, 0, 0, 4]);
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn finds_the_models_folder_in_saved_settings() {
        let settings = br#"{
            "workspacePath": "/tmp/workspace",
            "modelsPath": "/mnt/models/pebble",
            "onboardingCompleted": true
        }"#;
        assert_eq!(
            models_dir_from_settings(settings),
            Some(PathBuf::from("/mnt/models/pebble"))
        );
        assert_eq!(models_dir_from_settings(br#"{"modelsPath": " "}"#), None);
        assert_eq!(models_dir_from_settings(b"not json"), None);
    }
}
