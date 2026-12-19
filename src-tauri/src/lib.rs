mod error;
mod hardware;
mod workspace;

use error::CommandError;
use hardware::HardwareReport;
use tauri::{Manager, State};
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

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            app.manage(WorkspaceManager::new(config_dir.join("settings.json")));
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running Pebble Image Studio");
}
