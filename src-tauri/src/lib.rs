pub mod benchmark;
mod downloader;
mod error;
mod generation;
mod hardware;
mod models;
mod sampling;
mod sidecar;
mod workspace;

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use error::CommandError;
use generation::{ActiveJob, GenerateImageInput, GenerationGate, GenerationProgressEvent};
use hardware::HardwareReport;
use models::{ModelDownloadEvent, ModelDownloadGate, ModelPlan, ModelsError};
use sidecar::{EngineStatus, SidecarManager};
use tauri::{AppHandle, Emitter, Manager, State};
use workspace::{
    normalize_endpoint_url, AdvancedSettings, Bin, DeleteGenerationInput, DeleteGenerationResult,
    Generation, GenerationChanges, ListGenerations, NewGeneration, SavedLora, WorkspaceError,
    WorkspaceInspection, WorkspaceManager, WorkspaceOpenMode, WorkspaceSnapshot,
};

/// Thin IPC wrapper. The probe performs blocking driver and OS calls, so it
/// runs on Tauri's blocking pool rather than on an async worker.
#[tauri::command]
async fn probe_hardware() -> Result<HardwareReport, CommandError> {
    tauri::async_runtime::spawn_blocking(hardware::probe)
        .await
        .map_err(|_| CommandError::probe_failed())
}

async fn run_workspace_task<T, F>(task: F) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, WorkspaceError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|_| CommandError::workspace_task_failed())?
        .map_err(CommandError::from)
}

async fn run_models_task<T, F>(task: F) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, ModelsError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|_| CommandError::workspace_task_failed())?
        .map_err(CommandError::from)
}

async fn require_supported_hardware() -> Result<HardwareReport, CommandError> {
    let report = tauri::async_runtime::spawn_blocking(hardware::probe)
        .await
        .map_err(|_| CommandError::probe_failed())?;

    if report.supported {
        Ok(report)
    } else {
        Err(CommandError::new(
            "hardwareUnsupported",
            "This PC doesn't meet the 12 GB VRAM and 32 GB RAM requirements.",
            Some(
                "Review the hardware requirements in setup before downloading models.".to_string(),
            ),
        ))
    }
}

async fn model_plan_for_current_pc(workspace: WorkspaceManager) -> Result<ModelPlan, CommandError> {
    require_supported_hardware().await?;
    let models_dir = run_workspace_task(move || workspace.models_directory()).await?;
    run_models_task(move || models::build_plan(&models_dir)).await
}

async fn download_model_set(
    app: AppHandle,
    workspace: WorkspaceManager,
    gate: ModelDownloadGate,
) -> Result<ModelPlan, CommandError> {
    let Some(_permit) = gate.try_start() else {
        return Err(CommandError::new(
            "downloadInProgress",
            "Models are already downloading.",
            Some("Wait for the current download to finish before starting another.".to_string()),
        ));
    };

    require_supported_hardware().await?;
    let models_dir = run_workspace_task(move || workspace.models_directory()).await?;
    let client = models::build_http_client().map_err(CommandError::from)?;
    let event_app = app.clone();
    let progress = move |event: ModelDownloadEvent| {
        let _ = event_app.emit("model-download", event);
    };

    let cancel_flag = gate.cancel_flag();
    models::download_required_models(&client, &models_dir, Some(cancel_flag), progress)
        .await
        .map_err(CommandError::from)?;

    let plan_dir = models_dir.clone();
    run_models_task(move || models::build_plan(&plan_dir)).await
}

fn allow_workspace_scope(
    app: &AppHandle,
    snapshot: &WorkspaceSnapshot,
) -> Result<(), CommandError> {
    if let Some(workspace) = &snapshot.workspace {
        allow_workspace_path(app, &workspace.path)?;
    }
    Ok(())
}

fn allow_workspace_path(app: &AppHandle, path: &str) -> Result<(), CommandError> {
    let root = std::fs::canonicalize(Path::new(path)).unwrap_or_else(|_| PathBuf::from(path));
    app.asset_protocol_scope()
        .allow_directory(&root, true)
        .map_err(|_| {
            CommandError::new(
                "assetScopeFailed",
                "Pebble couldn't prepare the workspace for image previews.",
                Some("Restart Pebble Image Studio and try again.".to_string()),
            )
        })
}

#[tauri::command]
async fn get_workspace(
    app: AppHandle,
    workspace: State<'_, WorkspaceManager>,
) -> Result<WorkspaceSnapshot, CommandError> {
    let workspace = workspace.inner().clone();
    let snapshot = run_workspace_task(move || workspace.snapshot()).await?;
    allow_workspace_scope(&app, &snapshot)?;
    Ok(snapshot)
}

#[tauri::command]
async fn open_workspace(
    app: AppHandle,
    path: String,
    workspace: State<'_, WorkspaceManager>,
) -> Result<WorkspaceSnapshot, CommandError> {
    let workspace = workspace.inner().clone();
    let snapshot = run_workspace_task(move || workspace.open_workspace(&path)).await?;
    allow_workspace_scope(&app, &snapshot)?;
    Ok(snapshot)
}

#[tauri::command]
async fn inspect_workspace_folder(path: String) -> Result<WorkspaceInspection, CommandError> {
    run_workspace_task(move || workspace::inspect_workspace_folder(&path)).await
}

#[tauri::command]
async fn switch_workspace(
    app: AppHandle,
    path: String,
    mode: WorkspaceOpenMode,
    workspace: State<'_, WorkspaceManager>,
    gate: State<'_, GenerationGate>,
) -> Result<WorkspaceSnapshot, CommandError> {
    let Some(_permit) = gate.try_start() else {
        return Err(folder_change_busy());
    };

    let inspection_path = path.clone();
    let inspection =
        run_workspace_task(move || workspace::inspect_workspace_folder(&inspection_path)).await?;
    match mode {
        WorkspaceOpenMode::Open if inspection.kind != workspace::WorkspaceFolderKind::Existing => {
            return Err(WorkspaceError::FolderNotWorkspace.into());
        }
        WorkspaceOpenMode::Create if inspection.kind != workspace::WorkspaceFolderKind::Empty => {
            return Err(WorkspaceError::FolderNotEmpty.into());
        }
        _ => {}
    }

    allow_workspace_path(&app, &path)?;
    let workspace_manager = workspace.inner().clone();
    let snapshot =
        run_workspace_task(move || workspace_manager.switch_workspace(&path, mode)).await?;
    Ok(snapshot)
}

fn folder_change_busy() -> CommandError {
    CommandError::new(
        "generationInProgress",
        "An image is currently being generated.",
        Some("Wait for it to finish before changing folders.".to_string()),
    )
}

#[tauri::command]
async fn get_advanced_settings(
    workspace: State<'_, WorkspaceManager>,
) -> Result<AdvancedSettings, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.advanced_settings()).await
}

#[tauri::command]
async fn get_idle_unload_minutes(
    workspace: State<'_, WorkspaceManager>,
) -> Result<u32, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.idle_unload_minutes()).await
}

#[tauri::command]
async fn set_idle_unload_minutes(
    minutes: u32,
    workspace: State<'_, WorkspaceManager>,
    sidecar: State<'_, SidecarManager>,
) -> Result<u32, CommandError> {
    let workspace = workspace.inner().clone();
    let saved = run_workspace_task(move || workspace.set_idle_unload_minutes(minutes)).await?;
    sidecar.set_idle_timeout(Duration::from_secs(u64::from(saved) * 60));
    Ok(saved)
}

#[tauri::command]
async fn update_advanced_settings(
    settings: AdvancedSettings,
    workspace: State<'_, WorkspaceManager>,
    sidecar: State<'_, SidecarManager>,
) -> Result<AdvancedSettings, CommandError> {
    let workspace_manager = workspace.inner().clone();
    let previous_manager = workspace_manager.clone();
    let previous = run_workspace_task(move || previous_manager.advanced_settings()).await?;
    let update_manager = workspace_manager.clone();
    let saved =
        run_workspace_task(move || update_manager.update_advanced_settings(settings)).await?;

    if previous.vram_cap_gib != saved.vram_cap_gib || previous.endpoint_url != saved.endpoint_url {
        let _ = sidecar.unload_model().await;
    }
    Ok(saved)
}

#[tauri::command]
async fn test_endpoint(url: String) -> Result<(), CommandError> {
    let Some(base_url) = normalize_endpoint_url(&url).map_err(CommandError::from)? else {
        return Err(CommandError::new(
            "endpointMissing",
            "Enter an endpoint URL first.",
            Some("Use an address such as http://127.0.0.1:7860.".to_string()),
        ));
    };

    let client = reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| {
            CommandError::new(
                "endpointCheckFailed",
                "We couldn't prepare the endpoint check.",
                Some("Try the check again.".to_string()),
            )
        })?;
    let response = client
        .get(format!("{base_url}/sdcpp/v1/models/status"))
        .send()
        .await
        .map_err(|_| {
            CommandError::new(
                "endpointUnreachable",
                "We couldn't reach that endpoint.",
                Some(
                    "Check that the address is correct, the server is running, and it is \
                     reachable from this PC."
                        .to_string(),
                ),
            )
        })?;

    if response.status().is_success() {
        Ok(())
    } else {
        Err(CommandError::new(
            "endpointUnhealthy",
            format!("The endpoint answered with HTTP {}.", response.status()),
            Some(
                "Check that it is a compatible sd-server endpoint and that its model is \
                 available."
                    .to_string(),
            ),
        ))
    }
}

#[tauri::command]
async fn list_bins(workspace: State<'_, WorkspaceManager>) -> Result<Vec<Bin>, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.list_bins()).await
}

#[tauri::command]
async fn create_bin(
    name: String,
    workspace: State<'_, WorkspaceManager>,
) -> Result<Bin, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.create_bin(&name)).await
}

#[tauri::command]
async fn rename_bin(
    id: i64,
    name: String,
    workspace: State<'_, WorkspaceManager>,
) -> Result<Bin, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.rename_bin(id, &name)).await
}

#[tauri::command]
async fn delete_bin(id: i64, workspace: State<'_, WorkspaceManager>) -> Result<(), CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.delete_bin(id)).await
}

#[tauri::command]
async fn list_generations(
    filter: ListGenerations,
    workspace: State<'_, WorkspaceManager>,
) -> Result<Vec<Generation>, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.list_generations(filter)).await
}

#[tauri::command]
async fn get_generation(
    id: i64,
    workspace: State<'_, WorkspaceManager>,
) -> Result<Generation, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.get_generation(id)).await
}

#[tauri::command]
async fn create_generation(
    input: NewGeneration,
    workspace: State<'_, WorkspaceManager>,
) -> Result<Generation, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.create_generation(input)).await
}

#[tauri::command]
async fn update_generation(
    id: i64,
    changes: GenerationChanges,
    workspace: State<'_, WorkspaceManager>,
) -> Result<Generation, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.update_generation(id, changes)).await
}

#[tauri::command]
async fn delete_generation(
    input: DeleteGenerationInput,
    workspace: State<'_, WorkspaceManager>,
) -> Result<DeleteGenerationResult, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.delete_generation(input)).await
}

#[tauri::command]
async fn reorder_generations(
    ids: Vec<i64>,
    workspace: State<'_, WorkspaceManager>,
) -> Result<(), CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.reorder_generations(&ids)).await
}

#[tauri::command]
async fn batch_move_generations(
    ids: Vec<i64>,
    bin_id: Option<i64>,
    workspace: State<'_, WorkspaceManager>,
) -> Result<u64, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.batch_move_generations(&ids, bin_id)).await
}

#[tauri::command]
async fn batch_delete_generations(
    ids: Vec<i64>,
    delete_files: bool,
    workspace: State<'_, WorkspaceManager>,
) -> Result<u64, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.batch_delete_generations(&ids, delete_files)).await
}

#[tauri::command]
async fn list_loras(workspace: State<'_, WorkspaceManager>) -> Result<Vec<SavedLora>, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.list_loras()).await
}

#[tauri::command]
async fn save_lora(
    name: String,
    path: String,
    default_weight: f64,
    workspace: State<'_, WorkspaceManager>,
) -> Result<SavedLora, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.save_lora(&name, &path, default_weight)).await
}

#[tauri::command]
async fn delete_lora(id: i64, workspace: State<'_, WorkspaceManager>) -> Result<(), CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.delete_lora(id)).await
}

#[tauri::command]
async fn ensure_generation_thumbnail(
    filename: String,
    workspace: State<'_, WorkspaceManager>,
) -> Result<String, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.ensure_generation_thumbnail(&filename)).await
}

#[tauri::command]
async fn set_models_folder(
    path: String,
    workspace: State<'_, WorkspaceManager>,
) -> Result<WorkspaceSnapshot, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.set_models_folder(&path)).await
}

#[tauri::command]
async fn inspect_models_folder(path: String) -> Result<ModelPlan, CommandError> {
    let validated = tauri::async_runtime::spawn_blocking(move || {
        workspace::validate_models_folder(&path)
    })
    .await
    .map_err(|_| CommandError::workspace_task_failed())?
    .map_err(CommandError::from)?;
    run_models_task(move || models::build_plan(&validated)).await
}

#[tauri::command]
async fn change_models_folder(
    path: String,
    workspace: State<'_, WorkspaceManager>,
    sidecar: State<'_, SidecarManager>,
    generation: State<'_, GenerationGate>,
    downloads: State<'_, ModelDownloadGate>,
) -> Result<WorkspaceSnapshot, CommandError> {
    let Some(_generation_permit) = generation.try_start() else {
        return Err(folder_change_busy());
    };
    let Some(_download_permit) = downloads.try_start() else {
        return Err(CommandError::new(
            "downloadInProgress",
            "Models are currently downloading.",
            Some("Wait for the download to finish before changing the models folder.".to_string()),
        ));
    };

    let validation_path = path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        workspace::validate_models_folder(&validation_path)
    })
    .await
    .map_err(|_| CommandError::workspace_task_failed())?
    .map_err(CommandError::from)?;

    let sidecar = sidecar.inner().clone();
    sidecar
        .unload_model()
        .await
        .map_err(CommandError::from)?;

    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.set_models_folder(&path)).await
}

#[tauri::command]
async fn get_model_plan(workspace: State<'_, WorkspaceManager>) -> Result<ModelPlan, CommandError> {
    let workspace = workspace.inner().clone();
    model_plan_for_current_pc(workspace).await
}

#[tauri::command]
async fn download_models(
    app: AppHandle,
    workspace: State<'_, WorkspaceManager>,
    gate: State<'_, ModelDownloadGate>,
) -> Result<ModelPlan, CommandError> {
    let workspace = workspace.inner().clone();
    let gate = gate.inner().clone();
    download_model_set(app, workspace, gate).await
}

#[tauri::command]
async fn get_folder_disk_space(path: String) -> Result<models::FolderDiskSpace, CommandError> {
    let target = PathBuf::from(path);
    tokio::task::spawn_blocking(move || models::folder_disk_space(&target))
        .await
        .map_err(|_| {
            CommandError::new(
                "diskSpaceTask",
                "We couldn't check free disk space.",
                Some("Try choosing the folder again.".to_string()),
            )
        })?
        .map_err(CommandError::from)
}

#[tauri::command]
async fn complete_onboarding(
    app: AppHandle,
    workspace: State<'_, WorkspaceManager>,
    sidecar: State<'_, SidecarManager>,
    gate: State<'_, GenerationGate>,
) -> Result<WorkspaceSnapshot, CommandError> {
    let workspace = workspace.inner().clone();
    let sidecar = sidecar.inner().clone();
    let gate = gate.inner().clone();
    let workspace_for_plan = workspace.clone();
    let plan = model_plan_for_current_pc(workspace_for_plan).await?;

    if !plan.all_ready {
        return Err(CommandError::new(
            "modelsNotReady",
            "The required models aren't verified yet.",
            Some("Finish downloading and verifying the models before continuing.".to_string()),
        ));
    }

    let event_app = app.clone();
    generation::smoke_test(&workspace, &sidecar, &gate, move |progress| {
        let _ = event_app.emit("onboarding-smoke-progress", progress);
    })
    .await
    .map_err(CommandError::from)?;

    run_workspace_task(move || workspace.complete_onboarding()).await
}

#[tauri::command]
async fn reset_app(
    workspace: State<'_, WorkspaceManager>,
    sidecar: State<'_, SidecarManager>,
    generation: State<'_, GenerationGate>,
    downloads: State<'_, ModelDownloadGate>,
) -> Result<WorkspaceSnapshot, CommandError> {
    let Some(_generation_permit) = generation.try_start() else {
        return Err(CommandError::new(
            "generationInProgress",
            "An image is currently being generated.",
            Some("Wait for it to finish before resetting the app.".to_string()),
        ));
    };
    let Some(_download_permit) = downloads.try_start() else {
        return Err(CommandError::new(
            "downloadInProgress",
            "Models are currently downloading.",
            Some("Wait for the download to finish before resetting the app.".to_string()),
        ));
    };

    let sidecar = sidecar.inner().clone();
    sidecar.unload_model().await.map_err(CommandError::from)?;
    sidecar.set_idle_timeout(Duration::from_secs(
        u64::from(workspace::DEFAULT_IDLE_UNLOAD_MINUTES) * 60,
    ));

    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.reset_for_onboarding()).await
}

#[tauri::command]
async fn generate_image(
    app: AppHandle,
    input: GenerateImageInput,
    workspace: State<'_, WorkspaceManager>,
    sidecar: State<'_, SidecarManager>,
    gate: State<'_, GenerationGate>,
    active_job: State<'_, ActiveJob>,
) -> Result<Generation, CommandError> {
    let workspace = workspace.inner().clone();
    let sidecar = sidecar.inner().clone();
    let gate = gate.inner().clone();
    let active_job = active_job.inner().clone();
    let event_app = app.clone();
    let progress = move |event: GenerationProgressEvent| {
        let _ = event_app.emit("generation-progress", event);
    };

    generation::generate(input, &workspace, &sidecar, &gate, &active_job, progress)
        .await
        .map_err(CommandError::from)
}

#[tauri::command]
async fn cancel_generation(
    active_job: State<'_, ActiveJob>,
) -> Result<bool, CommandError> {
    let tracker = active_job.inner().clone();
    generation::cancel_active(&tracker)
        .await
        .map_err(CommandError::from)
}

#[tauri::command]
async fn unload_model(sidecar: State<'_, SidecarManager>) -> Result<EngineStatus, CommandError> {
    let sidecar = sidecar.inner().clone();
    sidecar.unload_model().await.map_err(CommandError::from)?;
    Ok(sidecar.status())
}

#[tauri::command]
fn get_engine_status(sidecar: State<'_, SidecarManager>) -> EngineStatus {
    sidecar.inner().status()
}

#[tauri::command]
fn allow_media_files(app: AppHandle, paths: Vec<String>) -> Result<(), CommandError> {
    let scope = app.asset_protocol_scope();

    for path_text in paths {
        let path = Path::new(&path_text);
        let supported_extension = path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| {
                matches!(
                    extension.to_ascii_lowercase().as_str(),
                    "png" | "jpg" | "jpeg" | "webp"
                )
            });

        if !path.is_absolute() || !path.is_file() || !supported_extension {
            return Err(CommandError::new(
                "referenceImageUnavailable",
                format!("That reference image can't be used: {path_text}"),
                Some("Choose an existing PNG, JPEG, or WebP image.".to_string()),
            ));
        }

        let canonical = std::fs::canonicalize(path).map_err(|_| {
            CommandError::new(
                "referenceImageUnavailable",
                format!("That reference image can't be used: {path_text}"),
                Some("Choose an existing PNG, JPEG, or WebP image.".to_string()),
            )
        })?;
        scope.allow_file(&canonical).map_err(|_| {
            CommandError::new(
                "assetScopeFailed",
                "Pebble couldn't prepare that image for preview.",
                Some("Try adding the image again.".to_string()),
            )
        })?;
    }

    Ok(())
}

#[tauri::command]
async fn open_workspace_folder(workspace: State<'_, WorkspaceManager>) -> Result<(), CommandError> {
    let workspace = workspace.inner().clone();
    let folder = run_workspace_task(move || workspace.workspace_directory()).await?;
    open_folder(&folder).map_err(|_| {
        CommandError::new(
            "openFolderFailed",
            "We couldn't open the workspace folder.",
            Some(
                "Open the workspace folder from Explorer or your file manager instead.".to_string(),
            ),
        )
    })
}

#[tauri::command]
async fn reveal_workspace_file(
    filename: String,
    workspace: State<'_, WorkspaceManager>,
) -> Result<(), CommandError> {
    let workspace = workspace.inner().clone();
    workspace::validate_png_filename(&filename).map_err(CommandError::from)?;
    let folder = run_workspace_task(move || workspace.workspace_directory()).await?;
    let file_path = folder.join(&filename);
    if !file_path.is_file() {
        return open_folder(&folder).map_err(|_| {
            CommandError::new(
                "openFolderFailed",
                "We couldn't open the workspace folder.",
                None,
            )
        });
    }
    reveal_file(&file_path, &folder).map_err(|_| {
        CommandError::new(
            "openFolderFailed",
            "We couldn't reveal that image in your file manager.",
            Some("Try opening the workspace folder instead.".to_string()),
        )
    })
}

fn reveal_file(file: &Path, fallback_folder: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        let mut child = Command::new("explorer.exe")
            .arg(format!("/select,{}", file.display()))
            .spawn()?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        let uri = format!("file://{}", file.display());
        let dbus = Command::new("dbus-send")
            .args([
                "--session",
                "--print-reply",
                "--dest=org.freedesktop.FileManager1",
                "--type=method_call",
                "/org/freedesktop/FileManager1",
                "org.freedesktop.FileManager1.ShowItems",
                &format!("array:string:{uri}"),
                "string:",
            ])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        if dbus.is_ok_and(|status| status.success()) {
            return Ok(());
        }
        return open_folder(fallback_folder);
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = file;
        open_folder(fallback_folder)
    }
}

#[tauri::command]
async fn save_generation_as(
    filename: String,
    destination: String,
    workspace: State<'_, WorkspaceManager>,
) -> Result<(), CommandError> {
    let workspace = workspace.inner().clone();
    workspace::validate_png_filename(&filename).map_err(CommandError::from)?;
    let folder = run_workspace_task(move || workspace.workspace_directory()).await?;
    let source = folder.join(&filename);
    let dest = PathBuf::from(&destination);
    if !source.is_file() {
        return Err(CommandError::new(
            "fileMissing",
            "That PNG is no longer in the workspace folder.",
            None,
        ));
    }
    tokio::fs::copy(&source, &dest).await.map_err(|_| {
        CommandError::new(
            "saveAsFailed",
            "We couldn't save a copy of that image to the chosen location.",
            Some("Check that the destination folder is writable and try again.".to_string()),
        )
    })?;
    Ok(())
}

#[tauri::command]
async fn save_pasted_reference(
    app: AppHandle,
    bytes: Vec<u8>,
) -> Result<String, CommandError> {
    const MAX_PASTED_BYTES: usize = 32 * 1024 * 1024;
    if bytes.is_empty() || bytes.len() > MAX_PASTED_BYTES {
        return Err(CommandError::new(
            "invalidPastedImage",
            "That pasted image couldn't be used.",
            Some("Paste a PNG, JPEG, or WebP image under 32 MB.".to_string()),
        ));
    }
    let cache_dir = app.path().app_cache_dir().map_err(|_| {
        CommandError::new(
            "pastedReferenceFailed",
            "Pebble couldn't prepare a folder for the pasted image.",
            None,
        )
    })?;
    let refs_dir = cache_dir.join("pasted-refs");
    tokio::fs::create_dir_all(&refs_dir).await.map_err(|_| {
        CommandError::new(
            "pastedReferenceFailed",
            "Pebble couldn't save the pasted image.",
            None,
        )
    })?;
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = refs_dir.join(format!("paste-{millis}.png"));
    tokio::fs::write(&path, &bytes).await.map_err(|_| {
        CommandError::new(
            "pastedReferenceFailed",
            "Pebble couldn't save the pasted image.",
            None,
        )
    })?;
    let canonical = std::fs::canonicalize(&path).unwrap_or(path);
    let _ = app.asset_protocol_scope().allow_file(&canonical);
    Ok(canonical.to_string_lossy().into_owned())
}

#[tauri::command]
fn cancel_model_download(gate: State<'_, ModelDownloadGate>) -> bool {
    gate.inner().request_cancel()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct MemoryStatus {
    free_vram_bytes: Option<u64>,
    available_ram_bytes: Option<u64>,
}

#[tauri::command]
async fn get_memory_status() -> Result<MemoryStatus, CommandError> {
    tauri::async_runtime::spawn_blocking(|| MemoryStatus {
        free_vram_bytes: hardware::free_vram_bytes(),
        available_ram_bytes: hardware::available_ram_bytes(),
    })
    .await
    .map_err(|_| CommandError::probe_failed())
}

#[tauri::command]
async fn open_engine_log(app: AppHandle) -> Result<(), CommandError> {
    let data_dir = app.path().app_data_dir().map_err(|_| {
        CommandError::new(
            "openLogFailed",
            "We couldn't locate the engine log folder.",
            None,
        )
    })?;
    let runtime_dir = data_dir.join("engine-runtime");
    let log_path = runtime_dir.join("sd-server.log");
    let target = if log_path.is_file() {
        log_path
    } else {
        std::fs::create_dir_all(&runtime_dir).map_err(|_| {
            CommandError::new(
                "openLogFailed",
                "We couldn't prepare the engine log folder.",
                None,
            )
        })?;
        runtime_dir
    };
    open_folder(&target).map_err(|_| {
        CommandError::new(
            "openLogFailed",
            "We couldn't open the engine log.",
            Some("Open the engine-runtime folder in your app data directory instead.".to_string()),
        )
    })
}

#[tauri::command]
async fn open_models_folder(workspace: State<'_, WorkspaceManager>) -> Result<(), CommandError> {
    let workspace = workspace.inner().clone();
    let folder = run_workspace_task(move || workspace.models_directory()).await?;
    std::fs::create_dir_all(&folder).map_err(|_| {
        CommandError::new(
            "openFolderFailed",
            "We couldn't prepare the models folder.",
            Some(
                "Check that the models folder location is writable, then try again.".to_string(),
            ),
        )
    })?;
    open_folder(&folder).map_err(|_| {
        CommandError::new(
            "openFolderFailed",
            "We couldn't open the models folder.",
            Some(
                "Open the models folder from Explorer or your file manager instead.".to_string(),
            ),
        )
    })
}

fn open_folder(folder: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    let mut child = Command::new("explorer.exe").arg(folder).spawn()?;
    #[cfg(target_os = "linux")]
    let mut child = Command::new("xdg-open").arg(folder).spawn()?;
    #[cfg(not(any(windows, target_os = "linux")))]
    let mut child = {
        let _ = folder;
        return Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "opening folders is not supported on this platform",
        ));
    };

    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn resolve_engine_binary(app: &AppHandle) -> Option<PathBuf> {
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

    if let Ok(resource_dir) = app.path().resource_dir() {
        let candidate = resource_dir.join("engine").join(executable);
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    #[cfg(debug_assertions)]
    {
        let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        for candidate in [
            manifest_dir.join("engine").join(executable),
            manifest_dir.join("binaries").join(executable),
        ] {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    None
}

fn prepare_engine_runtime(app: &AppHandle) -> (Option<PathBuf>, Option<PathBuf>) {
    let Ok(data_dir) = app.path().app_data_dir() else {
        return (None, None);
    };
    let runtime_dir = data_dir.join("engine-runtime");
    let _ = std::fs::create_dir_all(&runtime_dir);
    (Some(runtime_dir.join("sd-server.log")), Some(runtime_dir))
}

fn restore_window_state(app: &AppHandle, saved: &workspace::WindowState) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if saved.width >= 880 && saved.height >= 620 {
        let _ = window.set_size(tauri::LogicalSize::new(
            f64::from(saved.width),
            f64::from(saved.height),
        ));
    }
    if let (Some(x), Some(y)) = (saved.x, saved.y) {
        let on_monitor = window
            .available_monitors()
            .ok()
            .map(|monitors| {
                monitors.iter().any(|monitor| {
                    let pos = monitor.position();
                    let size = monitor.size();
                    let right = pos.x + size.width as i32;
                    let bottom = pos.y + size.height as i32;
                    x >= pos.x - 100 && x < right - 80 && y >= pos.y - 40 && y < bottom - 80
                })
            })
            .unwrap_or(false);
        if on_monitor {
            let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
        }
    }
    if saved.maximized {
        let _ = window.maximize();
    }
}

fn save_window_state(window: &tauri::Window) {
    let Some(workspace_manager) = window.app_handle().try_state::<WorkspaceManager>() else {
        return;
    };
    let maximized = window.is_maximized().unwrap_or(false);
    let mut state = workspace_manager
        .window_state()
        .ok()
        .flatten()
        .unwrap_or(workspace::WindowState {
            width: 1100,
            height: 760,
            x: None,
            y: None,
            maximized: false,
        });
    state.maximized = maximized;
    if !maximized {
        if let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) {
            let logical = size.to_logical::<u32>(scale);
            if logical.width >= 880 && logical.height >= 620 {
                state.width = logical.width;
                state.height = logical.height;
            }
        }
        if let Ok(pos) = window.outer_position() {
            state.x = Some(pos.x);
            state.y = Some(pos.y);
        }
    }
    let _ = workspace_manager.set_window_state(state);
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                save_window_state(window);
            }
        })
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let models_dir = app.path().app_data_dir()?.join("models");
            let workspace_manager = WorkspaceManager::new(
                config_dir.join("settings.json"),
                models_dir,
            );
            let idle_minutes = workspace_manager
                .idle_unload_minutes()
                .unwrap_or(workspace::DEFAULT_IDLE_UNLOAD_MINUTES);
            if let Ok(Some(saved_window)) = workspace_manager.window_state() {
                restore_window_state(app.handle(), &saved_window);
            }
            app.manage(workspace_manager);
            app.manage(ModelDownloadGate::default());

            let (log_path, work_dir) = prepare_engine_runtime(app.handle());
            let sidecar = SidecarManager::new(
                resolve_engine_binary(app.handle()),
                log_path,
                work_dir,
                Duration::from_secs(u64::from(idle_minutes) * 60),
            );
            app.manage(sidecar.clone());
            app.manage(GenerationGate::default());
            app.manage(ActiveJob::default());

            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(10)).await;
                    let _ = sidecar.sleep_if_idle().await;
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            probe_hardware,
            get_workspace,
            open_workspace,
            inspect_workspace_folder,
            switch_workspace,
            get_advanced_settings,
            update_advanced_settings,
            get_idle_unload_minutes,
            set_idle_unload_minutes,
            test_endpoint,
            list_bins,
            create_bin,
            rename_bin,
            delete_bin,
            list_generations,
            get_generation,
            create_generation,
            update_generation,
            delete_generation,
            reorder_generations,
            batch_move_generations,
            batch_delete_generations,
            list_loras,
            save_lora,
            delete_lora,
            ensure_generation_thumbnail,
            set_models_folder,
            inspect_models_folder,
            change_models_folder,
            get_model_plan,
            get_folder_disk_space,
            download_models,
            cancel_model_download,
            get_memory_status,
            open_engine_log,
            complete_onboarding,
            reset_app,
            generate_image,
            cancel_generation,
            unload_model,
            get_engine_status,
            allow_media_files,
            open_workspace_folder,
            reveal_workspace_file,
            save_generation_as,
            save_pasted_reference,
            open_models_folder,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Pebble Image Studio");

    app.run(|app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            if let Some(sidecar) = app_handle.try_state::<SidecarManager>() {
                sidecar.shutdown_now();
            }
        }
    });
}
