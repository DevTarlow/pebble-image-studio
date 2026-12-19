mod downloader;
mod error;
mod generation;
mod hardware;
mod models;
mod sampling;
mod sidecar;
mod workspace;

use std::path::{Path, PathBuf};
use std::time::Duration;

use error::CommandError;
use generation::{GenerateImageInput, GenerationGate, GenerationProgressEvent};
use hardware::HardwareReport;
use models::{ModelDownloadEvent, ModelDownloadGate, ModelPlan, ModelsError};
use sidecar::{EngineStatus, SidecarManager, IDLE_TIMEOUT};
use tauri::{AppHandle, Emitter, Manager, State};
use workspace::{
    Bin, DeleteGenerationInput, DeleteGenerationResult, Generation, GenerationChanges,
    ListGenerations, NewGeneration, WorkspaceError, WorkspaceManager, WorkspaceSnapshot,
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

async fn detected_model_tier() -> Result<&'static str, CommandError> {
    let report = tauri::async_runtime::spawn_blocking(hardware::probe)
        .await
        .map_err(|_| CommandError::probe_failed())?;

    match report.tier {
        Some(tier) if report.supported => Ok(tier.turbo_quant.as_str()),
        _ => Err(CommandError::new(
            "hardwareUnsupported",
            "This PC doesn't meet the hardware requirements for downloading models.",
            Some("Review the hardware requirements before downloading models.".to_string()),
        )),
    }
}

#[tauri::command]
async fn get_workspace(
    workspace: State<'_, WorkspaceManager>,
) -> Result<WorkspaceSnapshot, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.snapshot()).await
}

#[tauri::command]
async fn open_workspace(
    path: String,
    workspace: State<'_, WorkspaceManager>,
) -> Result<WorkspaceSnapshot, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.open_workspace(&path)).await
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
async fn set_models_folder(
    path: String,
    workspace: State<'_, WorkspaceManager>,
) -> Result<WorkspaceSnapshot, CommandError> {
    let workspace = workspace.inner().clone();
    run_workspace_task(move || workspace.set_models_folder(&path)).await
}

#[tauri::command]
async fn get_model_plan(workspace: State<'_, WorkspaceManager>) -> Result<ModelPlan, CommandError> {
    let tier_quant = detected_model_tier().await?;
    let workspace = workspace.inner().clone();
    let models_dir = run_workspace_task(move || workspace.models_directory()).await?;
    run_models_task(move || models::build_plan(&models_dir, tier_quant)).await
}

#[tauri::command]
async fn download_models(
    app: AppHandle,
    workspace: State<'_, WorkspaceManager>,
    gate: State<'_, ModelDownloadGate>,
) -> Result<ModelPlan, CommandError> {
    let Some(_permit) = gate.try_start() else {
        return Err(CommandError::new(
            "downloadInProgress",
            "Models are already downloading.",
            Some("Wait for the current download to finish before starting another.".to_string()),
        ));
    };

    let tier_quant = detected_model_tier().await?;
    let workspace = workspace.inner().clone();
    let models_dir = run_workspace_task(move || workspace.models_directory()).await?;
    let client = models::build_http_client().map_err(CommandError::from)?;
    let event_app = app.clone();
    let progress = move |event: ModelDownloadEvent| {
        let _ = event_app.emit("model-download", event);
    };

    models::download_required_models(&client, &models_dir, tier_quant, progress)
        .await
        .map_err(CommandError::from)?;

    let plan_dir = models_dir.clone();
    run_models_task(move || models::build_plan(&plan_dir, tier_quant)).await
}

#[tauri::command]
async fn complete_onboarding(
    workspace: State<'_, WorkspaceManager>,
) -> Result<WorkspaceSnapshot, CommandError> {
    let tier_quant = detected_model_tier().await?;
    let workspace = workspace.inner().clone();
    let workspace_for_plan = workspace.clone();
    let models_dir = run_workspace_task(move || workspace_for_plan.models_directory()).await?;
    let plan = run_models_task({
        let models_dir = models_dir.clone();
        move || models::build_plan(&models_dir, tier_quant)
    })
    .await?;

    if !plan.all_ready {
        return Err(CommandError::new(
            "modelsNotReady",
            "The required models aren't verified yet.",
            Some("Finish downloading and verifying the models before continuing.".to_string()),
        ));
    }

    run_workspace_task(move || workspace.complete_onboarding()).await
}

#[tauri::command]
async fn generate_image(
    app: AppHandle,
    input: GenerateImageInput,
    workspace: State<'_, WorkspaceManager>,
    sidecar: State<'_, SidecarManager>,
    gate: State<'_, GenerationGate>,
) -> Result<Generation, CommandError> {
    let workspace = workspace.inner().clone();
    let sidecar = sidecar.inner().clone();
    let gate = gate.inner().clone();
    let event_app = app.clone();
    let progress = move |event: GenerationProgressEvent| {
        let _ = event_app.emit("generation-progress", event);
    };

    generation::generate(input, &workspace, &sidecar, &gate, progress)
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

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let models_dir = app.path().app_data_dir()?.join("models");
            app.manage(WorkspaceManager::new(
                config_dir.join("settings.json"),
                models_dir,
            ));
            app.manage(ModelDownloadGate::default());

            let (log_path, work_dir) = prepare_engine_runtime(app.handle());
            let sidecar = SidecarManager::new(
                resolve_engine_binary(app.handle()),
                log_path,
                work_dir,
                IDLE_TIMEOUT,
            );
            app.manage(sidecar.clone());
            app.manage(GenerationGate::default());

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
            list_bins,
            create_bin,
            rename_bin,
            delete_bin,
            list_generations,
            get_generation,
            create_generation,
            update_generation,
            delete_generation,
            set_models_folder,
            get_model_plan,
            download_models,
            complete_onboarding,
            generate_image,
            unload_model,
            get_engine_status,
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
