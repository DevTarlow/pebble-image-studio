use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{ErrorKind, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Row};
use serde::{Deserialize, Deserializer, Serialize};

use crate::error::CommandError;

const STUDIO_DB_FILENAME: &str = "studio.db";
const SCHEMA_VERSION: i64 = 3;
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_BIN_NAME_CHARS: usize = 80;
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
const THUMBNAIL_DIR: &str = ".thumbs";
const THUMBNAIL_MAX_DIMENSION: u32 = 512;
const MIN_VRAM_CAP_GIB: f64 = 2.0;
const MAX_VRAM_CAP_GIB: f64 = 24.0;
pub const DEFAULT_IDLE_UNLOAD_MINUTES: u32 = 5;
pub const MIN_IDLE_UNLOAD_MINUTES: u32 = 1;
pub const MAX_IDLE_UNLOAD_MINUTES: u32 = 60;

fn default_idle_unload_minutes() -> u32 {
    DEFAULT_IDLE_UNLOAD_MINUTES
}

const MIGRATION_V1: &str = r#"
CREATE TABLE bins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE generations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT NOT NULL UNIQUE,
    prompt TEXT NOT NULL CHECK (length(trim(prompt)) > 0),
    mode TEXT NOT NULL CHECK (mode IN ('turbo', 'quality')),
    seed INTEGER NOT NULL CHECK (seed >= 0),
    width INTEGER NOT NULL CHECK (width > 0),
    height INTEGER NOT NULL CHECK (height > 0),
    is_rgba INTEGER NOT NULL DEFAULT 0 CHECK (is_rgba IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    bin_id INTEGER REFERENCES bins(id) ON DELETE SET NULL,
    parent_id INTEGER REFERENCES generations(id) ON DELETE SET NULL
);

CREATE INDEX generations_bin_id_idx ON generations(bin_id);
CREATE INDEX generations_parent_id_idx ON generations(parent_id);
CREATE INDEX generations_created_at_idx ON generations(created_at DESC, id DESC);

CREATE TABLE generation_references (
    generation_id INTEGER NOT NULL REFERENCES generations(id) ON DELETE CASCADE,
    ref_path TEXT NOT NULL,
    PRIMARY KEY (generation_id, ref_path)
);

CREATE TABLE loras (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    default_weight REAL NOT NULL DEFAULT 1.0
);
"#;

const MIGRATION_V2: &str = r#"
ALTER TABLE generations ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0, 1));

CREATE TABLE generation_loras (
    generation_id INTEGER NOT NULL REFERENCES generations(id) ON DELETE CASCADE,
    lora_path TEXT NOT NULL,
    weight REAL NOT NULL,
    PRIMARY KEY (generation_id, lora_path)
);

CREATE INDEX generations_is_favorite_idx ON generations(is_favorite);
"#;

const MIGRATION_V3: &str = r#"
ALTER TABLE generations ADD COLUMN sort_order INTEGER;
CREATE INDEX generations_sort_order_idx ON generations(sort_order ASC, created_at DESC, id DESC);
"#;

const GENERATION_SELECT: &str = "SELECT id, filename, prompt, mode, seed, width, height, \
    is_rgba, is_favorite, created_at, bin_id, parent_id, sort_order FROM generations";

#[derive(Clone)]
pub struct WorkspaceManager {
    inner: Arc<ManagerInner>,
}

struct ManagerInner {
    settings_path: PathBuf,
    default_models_dir: PathBuf,
    state: Mutex<ManagerState>,
}

struct ManagerState {
    restored: bool,
    workspace: Option<WorkspaceInfo>,
    notice: Option<String>,
    models_path: Option<String>,
    onboarding_complete: bool,
}

impl ManagerState {
    fn new() -> Self {
        Self {
            restored: false,
            workspace: None,
            notice: None,
            models_path: None,
            onboarding_complete: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub x: Option<i32>,
    #[serde(default)]
    pub y: Option<i32>,
    #[serde(default)]
    pub maximized: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    #[serde(default)]
    workspace_path: Option<String>,
    #[serde(default)]
    models_path: Option<String>,
    #[serde(default)]
    onboarding_completed: bool,
    #[serde(default)]
    advanced: AdvancedSettings,
    #[serde(default = "default_idle_unload_minutes")]
    idle_unload_minutes: u32,
    #[serde(default)]
    window: Option<WindowState>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdvancedSettings {
    #[serde(default)]
    pub vram_cap_gib: Option<f64>,
    #[serde(default)]
    pub endpoint_url: Option<String>,
}

impl AdvancedSettings {
    fn normalized(self) -> Result<Self, WorkspaceError> {
        let vram_cap_gib = match self.vram_cap_gib {
            Some(value) if !value.is_finite() => {
                return Err(WorkspaceError::InvalidInput(
                    "The VRAM cap must be a finite number.".to_string(),
                ));
            }
            Some(value) if !(MIN_VRAM_CAP_GIB..=MAX_VRAM_CAP_GIB).contains(&value) => {
                return Err(WorkspaceError::InvalidInput(format!(
                    "The VRAM cap must be between {MIN_VRAM_CAP_GIB:.0} and \
                     {MAX_VRAM_CAP_GIB:.0} GiB."
                )));
            }
            Some(value) => Some((value * 10.0).round() / 10.0),
            None => None,
        };
        let endpoint_url = normalize_endpoint_url(self.endpoint_url.as_deref().unwrap_or(""))?;

        Ok(Self {
            vram_cap_gib,
            endpoint_url,
        })
    }
}

pub fn normalize_endpoint_url(value: &str) -> Result<Option<String>, WorkspaceError> {
    let value = value.trim();
    if value.is_empty() {
        return Ok(None);
    }

    let mut url = reqwest::Url::parse(value).map_err(|_| {
        WorkspaceError::InvalidInput(
            "The endpoint URL must be a full http:// or https:// address.".to_string(),
        )
    })?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(WorkspaceError::InvalidInput(
            "The endpoint URL must use http:// or https://.".to_string(),
        ));
    }
    if url.host_str().is_none() {
        return Err(WorkspaceError::InvalidInput(
            "The endpoint URL needs a host name.".to_string(),
        ));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(WorkspaceError::InvalidInput(
            "The endpoint URL can't include a query string or fragment.".to_string(),
        ));
    }

    let path = url.path().trim_end_matches('/').to_string();
    let path = path.strip_suffix("/sdcpp/v1").unwrap_or(&path).to_string();
    url.set_path(&path);
    url.set_query(None);
    url.set_fragment(None);

    Ok(Some(url.as_str().trim_end_matches('/').to_string()))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInfo {
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub workspace: Option<WorkspaceInfo>,
    pub notice: Option<String>,
    pub models_path: String,
    pub onboarding_completed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WorkspaceFolderKind {
    Existing,
    Empty,
    Files,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInspection {
    pub kind: WorkspaceFolderKind,
    pub image_count: u64,
    pub bucket_count: u64,
    pub missing_image_count: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceOpenMode {
    Open,
    Create,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bin {
    pub id: i64,
    pub name: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GenerationMode {
    Turbo,
    Quality,
}

impl GenerationMode {
    fn as_db(self) -> &'static str {
        match self {
            Self::Turbo => "turbo",
            Self::Quality => "quality",
        }
    }

    fn from_db(value: &str) -> Option<Self> {
        match value {
            "turbo" => Some(Self::Turbo),
            "quality" => Some(Self::Quality),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationLora {
    pub path: String,
    pub weight: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedLora {
    pub id: i64,
    pub name: String,
    pub path: String,
    pub default_weight: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Generation {
    pub id: i64,
    pub filename: String,
    pub prompt: String,
    pub mode: GenerationMode,
    pub seed: i64,
    pub width: u32,
    pub height: u32,
    pub is_rgba: bool,
    pub is_favorite: bool,
    pub created_at: String,
    pub bin_id: Option<i64>,
    pub parent_id: Option<i64>,
    pub sort_order: Option<i64>,
    pub references: Vec<String>,
    pub loras: Vec<GenerationLora>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewGeneration {
    pub filename: String,
    pub prompt: String,
    pub mode: GenerationMode,
    pub seed: i64,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub is_rgba: bool,
    #[serde(default)]
    pub is_favorite: bool,
    #[serde(default)]
    pub bin_id: Option<i64>,
    #[serde(default)]
    pub parent_id: Option<i64>,
    #[serde(default)]
    pub references: Vec<String>,
    #[serde(default)]
    pub loras: Vec<GenerationLora>,
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationChanges {
    pub prompt: Option<String>,
    pub mode: Option<GenerationMode>,
    pub seed: Option<i64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub is_rgba: Option<bool>,
    pub is_favorite: Option<bool>,
    /// Missing means "leave unchanged"; `null` clears the bin.
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub bin_id: Option<Option<i64>>,
    pub references: Option<Vec<String>>,
    pub loras: Option<Vec<GenerationLora>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListGenerations {
    #[serde(default)]
    pub bin_id: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteGenerationInput {
    pub id: i64,
    #[serde(default)]
    pub delete_file: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteGenerationResult {
    pub id: i64,
    pub file_deleted: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum WorkspaceError {
    #[error("No workspace folder is selected.")]
    NoWorkspace,
    #[error("The workspace path must be an absolute path.")]
    WorkspacePathNotAbsolute,
    #[error("The workspace folder no longer exists or isn't a folder.")]
    WorkspaceFolderUnavailable,
    #[error("This folder doesn't contain a Pebble workspace.")]
    FolderNotWorkspace,
    #[error("Choose an empty folder for a new workspace.")]
    FolderNotEmpty,
    #[error("The workspace database could not be opened.")]
    DatabaseUnavailable,
    #[error(
        "This workspace was created by a newer version. Database version {found}; supported \
         version {supported}."
    )]
    UnsupportedSchema { found: i64, supported: i64 },
    #[error("{0}")]
    InvalidInput(String),
    #[error("The bin could not be found.")]
    BinNotFound,
    #[error("The generation could not be found.")]
    GenerationNotFound,
    #[error("This image file is already registered.")]
    DuplicateFilename,
    #[error("The image file could not be deleted.")]
    FileRemoval,
    #[error("The workspace settings could not be read.")]
    SettingsUnreadable,
    #[error("The workspace contains a record this version cannot read.")]
    CorruptData,
    #[error("The workspace is busy. Try again.")]
    StateUnavailable,
    #[error("We couldn't read or update the workspace database.")]
    Database(#[source] rusqlite::Error),
    #[error("We couldn't access a file in the workspace.")]
    Io(#[source] std::io::Error),
}

impl From<rusqlite::Error> for WorkspaceError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error)
    }
}

impl From<std::io::Error> for WorkspaceError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<WorkspaceError> for CommandError {
    fn from(error: WorkspaceError) -> Self {
        let message = error.to_string();
        let (code, hint) = match &error {
            WorkspaceError::NoWorkspace => (
                "noWorkspace",
                Some("Choose a workspace folder before continuing.".to_string()),
            ),
            WorkspaceError::WorkspacePathNotAbsolute => (
                "invalidWorkspacePath",
                Some("Choose a folder using the folder picker.".to_string()),
            ),
            WorkspaceError::WorkspaceFolderUnavailable => (
                "workspaceUnavailable",
                Some("Choose an existing folder that you can write to.".to_string()),
            ),
            WorkspaceError::FolderNotWorkspace => (
                "workspaceNotFound",
                Some(
                    "Choose a folder that contains studio.db, or use New workspace in an \
                     empty folder."
                        .to_string(),
                ),
            ),
            WorkspaceError::FolderNotEmpty => (
                "workspaceFolderNotEmpty",
                Some("Create an empty folder for the new workspace and choose it again.".to_string()),
            ),
            WorkspaceError::DatabaseUnavailable => (
                "workspaceDatabaseUnavailable",
                Some(
                    "Check that studio.db isn't open in another program, then choose the \
                     workspace again."
                        .to_string(),
                ),
            ),
            WorkspaceError::UnsupportedSchema { .. } => (
                "workspaceVersionUnsupported",
                Some(
                    "Update Pebble Image Studio to open this workspace, or choose a different \
                     workspace folder."
                        .to_string(),
                ),
            ),
            WorkspaceError::InvalidInput(_) => ("invalidInput", None),
            WorkspaceError::BinNotFound => (
                "binNotFound",
                Some("Refresh the bin list and try again.".to_string()),
            ),
            WorkspaceError::GenerationNotFound => (
                "generationNotFound",
                Some("Refresh the gallery and try again.".to_string()),
            ),
            WorkspaceError::DuplicateFilename => (
                "duplicateFilename",
                Some("Choose a different filename or remove the existing image.".to_string()),
            ),
            WorkspaceError::FileRemoval => (
                "imageFileDeleteFailed",
                Some(
                    "Check that the image isn't open in another program, then try again."
                        .to_string(),
                ),
            ),
            WorkspaceError::SettingsUnreadable => (
                "settingsUnreadable",
                Some("Choose the workspace folder again.".to_string()),
            ),
            WorkspaceError::CorruptData => (
                "workspaceDataInvalid",
                Some("This workspace's studio.db needs to be repaired or recreated.".to_string()),
            ),
            WorkspaceError::StateUnavailable => (
                "operationFailed",
                Some("Try again. If it keeps happening, restart Pebble Image Studio.".to_string()),
            ),
            WorkspaceError::Database(_) => (
                "workspaceDatabaseFailed",
                Some(
                    "Check that studio.db isn't in use by another program, then try again."
                        .to_string(),
                ),
            ),
            WorkspaceError::Io(_) => (
                "workspaceFileFailed",
                Some(
                    "Check that the workspace folder is still available and writable.".to_string(),
                ),
            ),
        };

        CommandError::new(code, message, hint)
    }
}

impl WorkspaceManager {
    pub fn new(settings_path: PathBuf, default_models_dir: PathBuf) -> Self {
        Self {
            inner: Arc::new(ManagerInner {
                settings_path,
                default_models_dir,
                state: Mutex::new(ManagerState::new()),
            }),
        }
    }

    pub fn snapshot(&self) -> Result<WorkspaceSnapshot, WorkspaceError> {
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);
        Ok(snapshot_of(&state, &self.inner.default_models_dir))
    }

    pub fn open_workspace(&self, path_text: &str) -> Result<WorkspaceSnapshot, WorkspaceError> {
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);
        let path = validate_workspace_folder(path_text)?;
        activate_workspace(&path, true)?;
        self.store_workspace(&mut state, path_text)
    }

    pub fn switch_workspace(
        &self,
        path_text: &str,
        mode: WorkspaceOpenMode,
    ) -> Result<WorkspaceSnapshot, WorkspaceError> {
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);
        let path = validate_workspace_folder(path_text)?;

        match mode {
            WorkspaceOpenMode::Open => {
                if inspect_workspace_dir(&path)?.kind != WorkspaceFolderKind::Existing {
                    return Err(WorkspaceError::FolderNotWorkspace);
                }
                activate_workspace(&path, false)?;
            }
            WorkspaceOpenMode::Create => {
                if inspect_workspace_dir(&path)?.kind != WorkspaceFolderKind::Empty {
                    return Err(WorkspaceError::FolderNotEmpty);
                }
                activate_workspace(&path, true)?;
            }
        }

        self.store_workspace(&mut state, path_text)
    }

    fn store_workspace(
        &self,
        state: &mut ManagerState,
        path_text: &str,
    ) -> Result<WorkspaceSnapshot, WorkspaceError> {
        let workspace = WorkspaceInfo {
            path: path_text.to_string(),
        };
        let mut settings = self.read_settings().unwrap_or_default();
        settings.workspace_path = Some(path_text.to_string());
        let saved = self.write_settings(&settings).is_ok();

        state.workspace = Some(workspace);
        state.restored = true;
        state.models_path = settings.models_path;
        state.onboarding_complete = settings.onboarding_completed;
        state.notice = if saved {
            None
        } else {
            Some(
                "The workspace is open for this session, but we couldn't save the folder for \
                 next time."
                    .to_string(),
            )
        };

        Ok(snapshot_of(state, &self.inner.default_models_dir))
    }

    pub fn models_directory(&self) -> Result<PathBuf, WorkspaceError> {
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);
        Ok(resolved_models_dir(&state, &self.inner.default_models_dir))
    }

    pub fn workspace_directory(&self) -> Result<PathBuf, WorkspaceError> {
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);
        let workspace = state
            .workspace
            .as_ref()
            .ok_or(WorkspaceError::NoWorkspace)?;
        Ok(PathBuf::from(&workspace.path))
    }

    pub fn set_models_folder(&self, path_text: &str) -> Result<WorkspaceSnapshot, WorkspaceError> {
        let path = validate_models_folder(path_text)?;
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);

        let mut settings = self.read_settings()?;
        settings.models_path = Some(path.to_string_lossy().into_owned());
        self.write_settings(&settings)?;

        state.models_path = settings.models_path;
        state.onboarding_complete = settings.onboarding_completed;
        Ok(snapshot_of(&state, &self.inner.default_models_dir))
    }

    pub fn complete_onboarding(&self) -> Result<WorkspaceSnapshot, WorkspaceError> {
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);
        if state.workspace.is_none() {
            return Err(WorkspaceError::NoWorkspace);
        }

        let mut settings = self.read_settings()?;
        settings.onboarding_completed = true;
        self.write_settings(&settings)?;

        state.onboarding_complete = true;
        Ok(snapshot_of(&state, &self.inner.default_models_dir))
    }

    pub fn reset_for_onboarding(&self) -> Result<WorkspaceSnapshot, WorkspaceError> {
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);
        let previous = self.read_settings().unwrap_or_default();

        let next_settings = Settings {
            workspace_path: None,
            models_path: previous.models_path,
            onboarding_completed: false,
            advanced: AdvancedSettings::default(),
            idle_unload_minutes: DEFAULT_IDLE_UNLOAD_MINUTES,
            window: previous.window,
        };
        self.write_settings(&next_settings)?;

        state.workspace = None;
        state.models_path = next_settings.models_path;
        state.onboarding_complete = false;
        state.notice = None;
        state.restored = true;
        Ok(snapshot_of(&state, &self.inner.default_models_dir))
    }

    pub fn advanced_settings(&self) -> Result<AdvancedSettings, WorkspaceError> {
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);
        Ok(self.read_settings()?.advanced)
    }

    pub fn window_state(&self) -> Result<Option<WindowState>, WorkspaceError> {
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);
        Ok(self.read_settings()?.window)
    }

    pub fn set_window_state(&self, window: WindowState) -> Result<(), WorkspaceError> {
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);
        let mut settings = self.read_settings()?;
        settings.window = Some(window);
        self.write_settings(&settings)?;
        Ok(())
    }

    pub fn idle_unload_minutes(&self) -> Result<u32, WorkspaceError> {
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);
        let value = self.read_settings()?.idle_unload_minutes;
        if (MIN_IDLE_UNLOAD_MINUTES..=MAX_IDLE_UNLOAD_MINUTES).contains(&value) {
            Ok(value)
        } else {
            Ok(DEFAULT_IDLE_UNLOAD_MINUTES)
        }
    }

    pub fn set_idle_unload_minutes(&self, minutes: u32) -> Result<u32, WorkspaceError> {
        if !(MIN_IDLE_UNLOAD_MINUTES..=MAX_IDLE_UNLOAD_MINUTES).contains(&minutes) {
            return Err(WorkspaceError::InvalidInput(format!(
                "Idle unload time must be between {MIN_IDLE_UNLOAD_MINUTES} and \
                 {MAX_IDLE_UNLOAD_MINUTES} minutes."
            )));
        }
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);
        let mut settings = self.read_settings()?;
        settings.idle_unload_minutes = minutes;
        self.write_settings(&settings)?;
        Ok(minutes)
    }

    pub fn update_advanced_settings(
        &self,
        next: AdvancedSettings,
    ) -> Result<AdvancedSettings, WorkspaceError> {
        let next = next.normalized()?;
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);

        let mut settings = self.read_settings()?;
        settings.advanced = next.clone();
        self.write_settings(&settings)?;
        Ok(next)
    }

    pub fn list_bins(&self) -> Result<Vec<Bin>, WorkspaceError> {
        self.with_database(|_, conn| {
            let mut statement =
                conn.prepare("SELECT id, name, created_at FROM bins ORDER BY created_at, id")?;
            let rows = statement.query_map([], bin_from_row)?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })
    }

    pub fn create_bin(&self, name: &str) -> Result<Bin, WorkspaceError> {
        let name = validate_bin_name(name)?;

        self.with_database(|_, conn| {
            conn.execute("INSERT INTO bins (name) VALUES (?1)", params![name])?;
            load_bin(conn, conn.last_insert_rowid())
        })
    }

    pub fn rename_bin(&self, id: i64, name: &str) -> Result<Bin, WorkspaceError> {
        let name = validate_bin_name(name)?;

        self.with_database(|_, conn| {
            let changed =
                conn.execute("UPDATE bins SET name = ?1 WHERE id = ?2", params![name, id])?;
            if changed == 0 {
                return Err(WorkspaceError::BinNotFound);
            }
            load_bin(conn, id)
        })
    }

    pub fn delete_bin(&self, id: i64) -> Result<(), WorkspaceError> {
        self.with_database(|_, conn| {
            let changed = conn.execute("DELETE FROM bins WHERE id = ?1", params![id])?;
            if changed == 0 {
                return Err(WorkspaceError::BinNotFound);
            }
            Ok(())
        })
    }

    pub fn list_generations(
        &self,
        filter: ListGenerations,
    ) -> Result<Vec<Generation>, WorkspaceError> {
        self.with_database(|_, conn| {
            let raw_generations = {
                let sql = format!(
                    "{GENERATION_SELECT} WHERE (?1 IS NULL OR bin_id = ?1) \
                     ORDER BY is_favorite DESC, \
                     CASE WHEN sort_order IS NULL THEN 0 ELSE 1 END ASC, \
                     sort_order ASC, created_at DESC, id DESC"
                );
                let mut statement = conn.prepare(&sql)?;
                let rows = statement.query_map(params![filter.bin_id], raw_generation_from_row)?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };

            let references = load_reference_map(conn)?;
            let loras = load_lora_map(conn)?;
            let mut generations = Vec::with_capacity(raw_generations.len());
            for raw in raw_generations {
                let mut generation = Generation::try_from(raw)?;
                generation.references = references.get(&generation.id).cloned().unwrap_or_default();
                generation.loras = loras.get(&generation.id).cloned().unwrap_or_default();
                generations.push(generation);
            }
            Ok(generations)
        })
    }

    pub fn get_generation(&self, id: i64) -> Result<Generation, WorkspaceError> {
        self.with_database(|_, conn| load_generation(conn, id))
    }

    pub fn create_generation(&self, input: NewGeneration) -> Result<Generation, WorkspaceError> {
        self.with_database(|root, conn| {
            let prompt = validate_prompt(&input.prompt)?;
            validate_seed(input.seed)?;
            validate_dimensions(input.width, input.height)?;
            validate_png_filename(&input.filename)?;
            validate_generation_file(root, &input.filename)?;
            let references = normalize_references(&input.references)?;
            let loras = normalize_loras(&input.loras)?;

            let transaction = conn.transaction()?;

            if generation_file_is_registered(&transaction, &input.filename)? {
                return Err(WorkspaceError::DuplicateFilename);
            }
            if let Some(bin_id) = input.bin_id {
                ensure_bin_exists(&transaction, bin_id)?;
            }
            if let Some(parent_id) = input.parent_id {
                ensure_generation_exists(&transaction, parent_id)?;
            }

            transaction.execute(
                "INSERT INTO generations \
                 (filename, prompt, mode, seed, width, height, is_rgba, is_favorite, bin_id, parent_id) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    input.filename,
                    prompt,
                    input.mode.as_db(),
                    input.seed,
                    i64::from(input.width),
                    i64::from(input.height),
                    bool_to_db(input.is_rgba),
                    bool_to_db(input.is_favorite),
                    input.bin_id,
                    input.parent_id,
                ],
            )?;

            let id = transaction.last_insert_rowid();
            insert_references(&transaction, id, &references)?;
            insert_generation_loras(&transaction, id, &loras)?;
            let generation = load_generation(&transaction, id)?;
            transaction.commit()?;
            Ok(generation)
        })
    }

    pub fn update_generation(
        &self,
        id: i64,
        changes: GenerationChanges,
    ) -> Result<Generation, WorkspaceError> {
        self.with_database(|_, conn| {
            let transaction = conn.transaction()?;
            let mut generation = load_generation(&transaction, id)?;

            let GenerationChanges {
                prompt,
                mode,
                seed,
                width,
                height,
                is_rgba,
                is_favorite,
                bin_id,
                references,
                loras,
            } = changes;

            if let Some(value) = prompt {
                generation.prompt = validate_prompt(&value)?;
            }
            if let Some(value) = mode {
                generation.mode = value;
            }
            if let Some(value) = seed {
                validate_seed(value)?;
                generation.seed = value;
            }
            if let Some(value) = width {
                validate_dimensions(value, generation.height)?;
                generation.width = value;
            }
            if let Some(value) = height {
                validate_dimensions(generation.width, value)?;
                generation.height = value;
            }
            if let Some(value) = is_rgba {
                generation.is_rgba = value;
            }
            if let Some(value) = is_favorite {
                generation.is_favorite = value;
            }
            if let Some(bin_choice) = bin_id {
                if let Some(value) = bin_choice {
                    ensure_bin_exists(&transaction, value)?;
                }
                generation.bin_id = bin_choice;
            }
            if let Some(value) = references {
                let normalized = normalize_references(&value)?;
                transaction.execute(
                    "DELETE FROM generation_references WHERE generation_id = ?1",
                    params![id],
                )?;
                insert_references(&transaction, id, &normalized)?;
                generation.references = normalized;
            }
            if let Some(value) = loras {
                let normalized = normalize_loras(&value)?;
                transaction.execute(
                    "DELETE FROM generation_loras WHERE generation_id = ?1",
                    params![id],
                )?;
                insert_generation_loras(&transaction, id, &normalized)?;
                generation.loras = normalized;
            }

            transaction.execute(
                "UPDATE generations SET prompt = ?1, mode = ?2, seed = ?3, width = ?4, \
                 height = ?5, is_rgba = ?6, is_favorite = ?7, bin_id = ?8 WHERE id = ?9",
                params![
                    generation.prompt,
                    generation.mode.as_db(),
                    generation.seed,
                    i64::from(generation.width),
                    i64::from(generation.height),
                    bool_to_db(generation.is_rgba),
                    bool_to_db(generation.is_favorite),
                    generation.bin_id,
                    id,
                ],
            )?;

            let updated = load_generation(&transaction, id)?;
            transaction.commit()?;
            Ok(updated)
        })
    }

    pub fn delete_generation(
        &self,
        input: DeleteGenerationInput,
    ) -> Result<DeleteGenerationResult, WorkspaceError> {
        self.with_database(|root, conn| {
            let transaction = conn.transaction()?;
            let filename = transaction
                .query_row(
                    "SELECT filename FROM generations WHERE id = ?1",
                    params![input.id],
                    |row| row.get::<_, String>(0),
                )
                .optional()?
                .ok_or(WorkspaceError::GenerationNotFound)?;

            if input.delete_file {
                validate_png_filename(&filename)?;
            }

            transaction.execute("DELETE FROM generations WHERE id = ?1", params![input.id])?;

            let mut file_deleted = false;
            if input.delete_file {
                file_deleted = trash_or_remove_file(&root.join(&filename))?;
                let _ = fs::remove_file(root.join(THUMBNAIL_DIR).join(&filename));
            }

            transaction.commit()?;
            Ok(DeleteGenerationResult {
                id: input.id,
                file_deleted,
            })
        })
    }

    /// Returns the workspace-relative path of the cached grid thumbnail for
    /// a generation PNG, creating it on first use. Thumbnails live in a
    /// `.thumbs` subfolder so the workspace root stays clean.
    pub fn ensure_generation_thumbnail(
        &self,
        filename: &str,
    ) -> Result<String, WorkspaceError> {
        validate_png_filename(filename)?;
        let root = self.workspace_directory()?;
        validate_generation_file(&root, filename)?;
        let source_path = root.join(filename);
        let thumbnail_dir = root.join(THUMBNAIL_DIR);
        let thumbnail_path = thumbnail_dir.join(filename);
        let relative = format!("{THUMBNAIL_DIR}/{filename}");

        if let (Ok(thumbnail_meta), Ok(source_meta)) =
            (fs::metadata(&thumbnail_path), fs::metadata(&source_path))
        {
            let thumbnail_fresh = match (thumbnail_meta.modified(), source_meta.modified()) {
                (Ok(thumbnail_time), Ok(source_time)) => thumbnail_time >= source_time,
                _ => true,
            };
            if thumbnail_fresh {
                return Ok(relative);
            }
        }

        let source_image = image::open(&source_path).map_err(|_| {
            WorkspaceError::InvalidInput(format!(
                "\"{filename}\" could not be decoded for a thumbnail."
            ))
        })?;
        let thumbnail = source_image.resize(
            THUMBNAIL_MAX_DIMENSION,
            THUMBNAIL_MAX_DIMENSION,
            image::imageops::FilterType::Lanczos3,
        );
        fs::create_dir_all(&thumbnail_dir)?;
        thumbnail.save(&thumbnail_path).map_err(|_| {
            WorkspaceError::InvalidInput(format!(
                "\"{filename}\" thumbnail could not be written."
            ))
        })?;
        Ok(relative)
    }

    pub fn batch_move_generations(
        &self,
        ids: &[i64],
        bin_id: Option<i64>,
    ) -> Result<u64, WorkspaceError> {
        if ids.is_empty() {
            return Ok(0);
        }
        self.with_database(|_, conn| {
            let transaction = conn.transaction()?;
            if let Some(target_bin) = bin_id {
                ensure_bin_exists(&transaction, target_bin)?;
            }
            let mut moved = 0u64;
            let mut stmt =
                transaction.prepare("UPDATE generations SET bin_id = ?1 WHERE id = ?2")?;
            for id in ids {
                moved += stmt.execute(params![bin_id, id])? as u64;
            }
            drop(stmt);
            transaction.commit()?;
            Ok(moved)
        })
    }

    pub fn reorder_generations(&self, ids: &[i64]) -> Result<(), WorkspaceError> {
        if ids.is_empty() {
            return Ok(());
        }
        self.with_database(|_, conn| {
            let transaction = conn.transaction()?;
            {
                let mut stmt =
                    transaction.prepare("UPDATE generations SET sort_order = ?1 WHERE id = ?2")?;
                for (index, id) in ids.iter().enumerate() {
                    stmt.execute(params![index as i64, id])?;
                }
            }
            transaction.commit()?;
            Ok(())
        })
    }

    pub fn batch_delete_generations(
        &self,
        ids: &[i64],
        delete_files: bool,
    ) -> Result<u64, WorkspaceError> {
        if ids.is_empty() {
            return Ok(0);
        }
        self.with_database(|root, conn| {
            let transaction = conn.transaction()?;
            let mut filenames = Vec::new();
            let mut deleted = 0u64;
            {
                let mut select =
                    transaction.prepare("SELECT filename FROM generations WHERE id = ?1")?;
                let mut del = transaction.prepare("DELETE FROM generations WHERE id = ?1")?;
                for id in ids {
                    if let Some(filename) = select
                        .query_row(params![id], |row| row.get::<_, String>(0))
                        .optional()?
                    {
                        if delete_files {
                            validate_png_filename(&filename)?;
                            filenames.push(filename);
                        }
                        deleted += del.execute(params![id])? as u64;
                    }
                }
            }
            if delete_files {
                for filename in filenames {
                    let _ = trash_or_remove_file(&root.join(&filename))?;
                    let _ = fs::remove_file(root.join(THUMBNAIL_DIR).join(&filename));
                }
            }
            transaction.commit()?;
            Ok(deleted)
        })
    }

    pub fn list_loras(&self) -> Result<Vec<SavedLora>, WorkspaceError> {
        self.with_database(|_, conn| {
            let mut statement = conn.prepare(
                "SELECT id, name, path, default_weight FROM loras ORDER BY name COLLATE NOCASE, id",
            )?;
            let rows = statement.query_map([], |row| {
                Ok(SavedLora {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    path: row.get(2)?,
                    default_weight: row.get(3)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })
    }

    pub fn save_lora(
        &self,
        name: &str,
        path: &str,
        default_weight: f64,
    ) -> Result<SavedLora, WorkspaceError> {
        let name = name.trim();
        let path = path.trim();
        if name.is_empty() || path.is_empty() || path.contains('\0') {
            return Err(WorkspaceError::InvalidInput(
                "LoRA name and path cannot be empty.".to_string(),
            ));
        }
        if !default_weight.is_finite() || !(-10.0..=10.0).contains(&default_weight) {
            return Err(WorkspaceError::InvalidInput(
                "LoRA weight must be between -10 and 10.".to_string(),
            ));
        }
        self.with_database(|_, conn| {
            let existing: Option<i64> = conn
                .query_row(
                    "SELECT id FROM loras WHERE path = ?1",
                    params![path],
                    |row| row.get(0),
                )
                .optional()?;
            let id = if let Some(id) = existing {
                conn.execute(
                    "UPDATE loras SET name = ?1, default_weight = ?2 WHERE id = ?3",
                    params![name, default_weight, id],
                )?;
                id
            } else {
                conn.execute(
                    "INSERT INTO loras (name, path, default_weight) VALUES (?1, ?2, ?3)",
                    params![name, path, default_weight_clamp(default_weight)],
                )?;
                conn.last_insert_rowid()
            };
            conn.query_row(
                "SELECT id, name, path, default_weight FROM loras WHERE id = ?1",
                params![id],
                |row| {
                    Ok(SavedLora {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        path: row.get(2)?,
                        default_weight: row.get(3)?,
                    })
                },
            )
            .map_err(WorkspaceError::from)
        })
    }

    pub fn delete_lora(&self, id: i64) -> Result<(), WorkspaceError> {
        self.with_database(|_, conn| {
            conn.execute("DELETE FROM loras WHERE id = ?1", params![id])?;
            Ok(())
        })
    }

    fn lock(&self) -> Result<MutexGuard<'_, ManagerState>, WorkspaceError> {
        self.inner
            .state
            .lock()
            .map_err(|_| WorkspaceError::StateUnavailable)
    }

    fn ensure_restored(&self, state: &mut ManagerState) {
        if state.restored {
            return;
        }
        state.restored = true;

        let settings = match self.read_settings() {
            Ok(settings) => settings,
            Err(_) => {
                state.workspace = None;
                state.models_path = None;
                state.onboarding_complete = false;
                state.notice = Some(
                    "We couldn't read your saved studio settings. Choose your folders again."
                        .to_string(),
                );
                return;
            }
        };

        state.models_path = settings.models_path.clone();
        state.onboarding_complete = settings.onboarding_completed;

        let Some(path_text) = settings.workspace_path else {
            return;
        };

        let restored =
            validate_workspace_folder(&path_text).and_then(|path| activate_workspace(&path, false));
        match restored {
            Ok(()) => {
                state.workspace = Some(WorkspaceInfo { path: path_text });
                state.notice = None;
            }
            Err(error) => {
                let failure = CommandError::from(error);
                state.workspace = None;
                state.notice = Some(format!(
                    "We couldn't reopen your saved workspace. {}",
                    failure.message
                ));
            }
        }
    }

    fn read_settings(&self) -> Result<Settings, WorkspaceError> {
        match fs::read(&self.inner.settings_path) {
            Ok(bytes) => {
                serde_json::from_slice(&bytes).map_err(|_| WorkspaceError::SettingsUnreadable)
            }
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(Settings::default()),
            Err(_) => Err(WorkspaceError::SettingsUnreadable),
        }
    }

    fn write_settings(&self, settings: &Settings) -> Result<(), WorkspaceError> {
        let bytes =
            serde_json::to_vec_pretty(settings).map_err(|_| WorkspaceError::SettingsUnreadable)?;
        let Some(parent) = self.inner.settings_path.parent() else {
            return Err(WorkspaceError::SettingsUnreadable);
        };

        fs::create_dir_all(parent)?;
        let temporary = parent.join(format!(".settings-{}.tmp", std::process::id()));
        fs::write(&temporary, bytes)?;

        if fs::rename(&temporary, &self.inner.settings_path).is_err() {
            let _ = fs::remove_file(&temporary);
            return Err(WorkspaceError::SettingsUnreadable);
        }

        Ok(())
    }

    fn with_database<T>(
        &self,
        operation: impl FnOnce(&Path, &mut Connection) -> Result<T, WorkspaceError>,
    ) -> Result<T, WorkspaceError> {
        let mut state = self.lock()?;
        self.ensure_restored(&mut state);
        let workspace = state
            .workspace
            .as_ref()
            .ok_or(WorkspaceError::NoWorkspace)?;
        let root = PathBuf::from(&workspace.path);
        let mut connection = open_database(&root, false)?;
        configure_connection(&connection)?;
        operation(&root, &mut connection)
    }
}

fn snapshot_of(state: &ManagerState, default_models_dir: &Path) -> WorkspaceSnapshot {
    let models_path = resolved_models_dir(state, default_models_dir);
    WorkspaceSnapshot {
        workspace: state.workspace.clone(),
        notice: state.notice.clone(),
        models_path: models_path.to_string_lossy().into_owned(),
        onboarding_completed: state.onboarding_complete,
    }
}

fn resolved_models_dir(state: &ManagerState, default_models_dir: &Path) -> PathBuf {
    state
        .models_path
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(|| default_models_dir.to_path_buf())
}

fn validate_workspace_folder(path_text: &str) -> Result<PathBuf, WorkspaceError> {
    let path = PathBuf::from(path_text);
    if path_text.is_empty() || !path.is_absolute() {
        return Err(WorkspaceError::WorkspacePathNotAbsolute);
    }

    match fs::metadata(&path) {
        Ok(metadata) if metadata.is_dir() => Ok(path),
        _ => Err(WorkspaceError::WorkspaceFolderUnavailable),
    }
}

pub fn inspect_workspace_folder(path_text: &str) -> Result<WorkspaceInspection, WorkspaceError> {
    let path = validate_workspace_folder(path_text)?;
    inspect_workspace_dir(&path)
}

fn inspect_workspace_dir(path: &Path) -> Result<WorkspaceInspection, WorkspaceError> {
    let database_path = path.join(STUDIO_DB_FILENAME);
    match fs::metadata(&database_path) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => return Err(WorkspaceError::DatabaseUnavailable),
        Err(error) if error.kind() == ErrorKind::NotFound => {
            let mut entries = fs::read_dir(path)?;
            let kind = if entries.next().transpose()?.is_none() {
                WorkspaceFolderKind::Empty
            } else {
                WorkspaceFolderKind::Files
            };
            return Ok(WorkspaceInspection {
                kind,
                image_count: 0,
                bucket_count: 0,
                missing_image_count: 0,
            });
        }
        Err(error) => return Err(WorkspaceError::Io(error)),
    }

    let connection = Connection::open_with_flags(
        &database_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    connection.busy_timeout(BUSY_TIMEOUT)?;
    let version: i64 =
        connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version > SCHEMA_VERSION {
        return Err(WorkspaceError::UnsupportedSchema {
            found: version,
            supported: SCHEMA_VERSION,
        });
    }
    if version < 1 {
        return Err(WorkspaceError::CorruptData);
    }

    let image_count: i64 =
        connection.query_row("SELECT COUNT(*) FROM generations", [], |row| row.get(0))?;
    let bucket_count: i64 =
        connection.query_row("SELECT COUNT(*) FROM bins", [], |row| row.get(0))?;
    let mut statement = connection.prepare("SELECT filename FROM generations")?;
    let filenames = statement
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let missing_image_count = filenames
        .iter()
        .filter(|filename| !path.join(filename).is_file())
        .count() as u64;

    Ok(WorkspaceInspection {
        kind: WorkspaceFolderKind::Existing,
        image_count: image_count.max(0) as u64,
        bucket_count: bucket_count.max(0) as u64,
        missing_image_count,
    })
}

pub(crate) fn validate_models_folder(path_text: &str) -> Result<PathBuf, WorkspaceError> {
    let path = PathBuf::from(path_text);
    if path_text.is_empty() || !path.is_absolute() {
        return Err(WorkspaceError::InvalidInput(
            "Choose an absolute path for the models folder.".to_string(),
        ));
    }

    match fs::metadata(&path) {
        Ok(metadata) if metadata.is_dir() => Ok(path),
        Ok(_) => Err(WorkspaceError::InvalidInput(
            "The models path must be a folder.".to_string(),
        )),
        Err(_) => Err(WorkspaceError::InvalidInput(
            "The models folder no longer exists.".to_string(),
        )),
    }
}

fn activate_workspace(root: &Path, create_database: bool) -> Result<(), WorkspaceError> {
    let mut connection = open_database(root, create_database)?;
    configure_connection(&connection)?;
    migrate(&mut connection)
}

fn open_database(root: &Path, create_database: bool) -> Result<Connection, WorkspaceError> {
    let mut flags = OpenFlags::SQLITE_OPEN_READ_WRITE;
    if create_database {
        flags |= OpenFlags::SQLITE_OPEN_CREATE;
    }

    Connection::open_with_flags(root.join(STUDIO_DB_FILENAME), flags)
        .map_err(|_| WorkspaceError::DatabaseUnavailable)
}

fn configure_connection(connection: &Connection) -> Result<(), WorkspaceError> {
    connection.busy_timeout(BUSY_TIMEOUT)?;
    connection.pragma_update(None, "foreign_keys", "ON")?;
    connection.pragma_update(None, "journal_mode", "WAL")?;
    connection.pragma_update(None, "synchronous", "NORMAL")?;
    Ok(())
}

fn migrate(connection: &mut Connection) -> Result<(), WorkspaceError> {
    let version: i64 = connection.query_row("PRAGMA user_version", [], |row| row.get(0))?;

    if version > SCHEMA_VERSION {
        return Err(WorkspaceError::UnsupportedSchema {
            found: version,
            supported: SCHEMA_VERSION,
        });
    }

    if version < 1 {
        let transaction = connection.transaction()?;
        transaction.execute_batch(MIGRATION_V1)?;
        transaction.execute_batch(MIGRATION_V2)?;
        transaction.execute_batch(MIGRATION_V3)?;
        transaction.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        transaction.commit()?;
    } else if version < 3 {
        let transaction = connection.transaction()?;
        if version < 2 {
            transaction.execute_batch(MIGRATION_V2)?;
        }
        transaction.execute_batch(MIGRATION_V3)?;
        transaction.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        transaction.commit()?;
    }

    Ok(())
}

fn validate_bin_name(name: &str) -> Result<String, WorkspaceError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(WorkspaceError::InvalidInput(
            "Bin names cannot be empty.".to_string(),
        ));
    }
    if trimmed.chars().count() > MAX_BIN_NAME_CHARS {
        return Err(WorkspaceError::InvalidInput(format!(
            "Bin names must be {MAX_BIN_NAME_CHARS} characters or fewer."
        )));
    }
    Ok(trimmed.to_string())
}

fn validate_prompt(prompt: &str) -> Result<String, WorkspaceError> {
    let trimmed = prompt.trim();
    if trimmed.is_empty() {
        return Err(WorkspaceError::InvalidInput(
            "The prompt cannot be empty.".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_seed(seed: i64) -> Result<(), WorkspaceError> {
    if seed < 0 {
        return Err(WorkspaceError::InvalidInput(
            "The seed must be zero or greater.".to_string(),
        ));
    }
    Ok(())
}

fn validate_dimensions(width: u32, height: u32) -> Result<(), WorkspaceError> {
    if width == 0 || height == 0 {
        return Err(WorkspaceError::InvalidInput(
            "Image dimensions must be greater than zero.".to_string(),
        ));
    }
    Ok(())
}

pub(crate) fn trash_or_remove_file(path: &Path) -> Result<bool, WorkspaceError> {
    if !path.exists() {
        return Ok(false);
    }
    #[cfg(not(test))]
    {
        if trash::delete(path).is_ok() {
            return Ok(true);
        }
    }
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(_) => Err(WorkspaceError::FileRemoval),
    }
}

pub fn validate_png_filename(filename: &str) -> Result<(), WorkspaceError> {
    let has_unsafe_character = filename.is_empty()
        || filename.chars().any(|character| {
            character.is_control()
                || matches!(
                    character,
                    '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
                )
        });
    if has_unsafe_character {
        return Err(WorkspaceError::InvalidInput(
            "Image filenames must be a single .png filename inside the workspace.".to_string(),
        ));
    }

    let path = Path::new(filename);
    let mut components = path.components();
    let is_single_component =
        matches!(components.next(), Some(Component::Normal(_))) && components.next().is_none();
    let has_png_extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("png"));

    if !is_single_component || !has_png_extension {
        return Err(WorkspaceError::InvalidInput(
            "Image filenames must be a single .png filename inside the workspace.".to_string(),
        ));
    }

    Ok(())
}

fn validate_generation_file(root: &Path, filename: &str) -> Result<(), WorkspaceError> {
    let path = root.join(filename);
    let metadata = fs::symlink_metadata(&path).map_err(|error| {
        if error.kind() == ErrorKind::NotFound {
            WorkspaceError::InvalidInput(format!("\"{filename}\" was not found in the workspace."))
        } else {
            WorkspaceError::Io(error)
        }
    })?;

    if !metadata.file_type().is_file() {
        return Err(WorkspaceError::InvalidInput(format!(
            "\"{filename}\" is not a regular file."
        )));
    }

    let mut file = File::open(&path)?;
    let mut signature = [0u8; 8];
    if file.read_exact(&mut signature).is_err() || signature != PNG_SIGNATURE {
        return Err(WorkspaceError::InvalidInput(format!(
            "\"{filename}\" is not a valid PNG image."
        )));
    }

    Ok(())
}

fn normalize_references(references: &[String]) -> Result<Vec<String>, WorkspaceError> {
    let mut normalized: Vec<String> = Vec::with_capacity(references.len());

    for reference in references {
        if reference.trim().is_empty() || reference.contains('\0') {
            return Err(WorkspaceError::InvalidInput(
                "Reference image paths cannot be empty.".to_string(),
            ));
        }
        if !normalized.iter().any(|existing| existing == reference) {
            normalized.push(reference.clone());
        }
    }

    Ok(normalized)
}

fn bin_from_row(row: &Row<'_>) -> rusqlite::Result<Bin> {
    Ok(Bin {
        id: row.get(0)?,
        name: row.get(1)?,
        created_at: row.get(2)?,
    })
}

fn load_bin(connection: &Connection, id: i64) -> Result<Bin, WorkspaceError> {
    connection
        .query_row(
            "SELECT id, name, created_at FROM bins WHERE id = ?1",
            params![id],
            bin_from_row,
        )
        .optional()?
        .ok_or(WorkspaceError::BinNotFound)
}

fn ensure_bin_exists(connection: &Connection, id: i64) -> Result<(), WorkspaceError> {
    let exists: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM bins WHERE id = ?1)",
        params![id],
        |row| row.get(0),
    )?;
    if !exists {
        return Err(WorkspaceError::BinNotFound);
    }
    Ok(())
}

fn ensure_generation_exists(connection: &Connection, id: i64) -> Result<(), WorkspaceError> {
    let exists: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM generations WHERE id = ?1)",
        params![id],
        |row| row.get(0),
    )?;
    if !exists {
        return Err(WorkspaceError::GenerationNotFound);
    }
    Ok(())
}

struct RawGeneration {
    id: i64,
    filename: String,
    prompt: String,
    mode: String,
    seed: i64,
    width: i64,
    height: i64,
    is_rgba: i64,
    is_favorite: i64,
    created_at: String,
    bin_id: Option<i64>,
    parent_id: Option<i64>,
    sort_order: Option<i64>,
}

impl TryFrom<RawGeneration> for Generation {
    type Error = WorkspaceError;

    fn try_from(raw: RawGeneration) -> Result<Self, Self::Error> {
        let mode = GenerationMode::from_db(&raw.mode).ok_or(WorkspaceError::CorruptData)?;
        let width = u32::try_from(raw.width).map_err(|_| WorkspaceError::CorruptData)?;
        let height = u32::try_from(raw.height).map_err(|_| WorkspaceError::CorruptData)?;

        if raw.seed < 0
            || !(raw.is_rgba == 0 || raw.is_rgba == 1)
            || !(raw.is_favorite == 0 || raw.is_favorite == 1)
        {
            return Err(WorkspaceError::CorruptData);
        }

        Ok(Self {
            id: raw.id,
            filename: raw.filename,
            prompt: raw.prompt,
            mode,
            seed: raw.seed,
            width,
            height,
            is_rgba: raw.is_rgba == 1,
            is_favorite: raw.is_favorite == 1,
            created_at: raw.created_at,
            bin_id: raw.bin_id,
            parent_id: raw.parent_id,
            sort_order: raw.sort_order,
            references: Vec::new(),
            loras: Vec::new(),
        })
    }
}

fn raw_generation_from_row(row: &Row<'_>) -> rusqlite::Result<RawGeneration> {
    Ok(RawGeneration {
        id: row.get(0)?,
        filename: row.get(1)?,
        prompt: row.get(2)?,
        mode: row.get(3)?,
        seed: row.get(4)?,
        width: row.get(5)?,
        height: row.get(6)?,
        is_rgba: row.get(7)?,
        is_favorite: row.get(8)?,
        created_at: row.get(9)?,
        bin_id: row.get(10)?,
        parent_id: row.get(11)?,
        sort_order: row.get(12)?,
    })
}

fn load_generation(connection: &Connection, id: i64) -> Result<Generation, WorkspaceError> {
    let sql = format!("{GENERATION_SELECT} WHERE id = ?1");
    let raw = connection
        .query_row(&sql, params![id], raw_generation_from_row)
        .optional()?
        .ok_or(WorkspaceError::GenerationNotFound)?;
    let mut generation = Generation::try_from(raw)?;
    generation.references = load_references(connection, id)?;
    generation.loras = load_generation_loras(connection, id)?;
    Ok(generation)
}

fn load_references(
    connection: &Connection,
    generation_id: i64,
) -> Result<Vec<String>, WorkspaceError> {
    let mut statement = connection.prepare(
        "SELECT ref_path FROM generation_references WHERE generation_id = ?1 ORDER BY rowid",
    )?;
    let rows = statement.query_map(params![generation_id], |row| row.get::<_, String>(0))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn load_reference_map(
    connection: &Connection,
) -> Result<HashMap<i64, Vec<String>>, WorkspaceError> {
    let mut statement = connection.prepare(
        "SELECT generation_id, ref_path FROM generation_references ORDER BY generation_id, rowid",
    )?;
    let rows = statement.query_map([], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
    })?;

    let mut references: HashMap<i64, Vec<String>> = HashMap::new();
    for row in rows {
        let (generation_id, reference) = row?;
        references.entry(generation_id).or_default().push(reference);
    }
    Ok(references)
}

fn insert_references(
    connection: &Connection,
    generation_id: i64,
    references: &[String],
) -> Result<(), WorkspaceError> {
    let mut statement = connection
        .prepare("INSERT INTO generation_references (generation_id, ref_path) VALUES (?1, ?2)")?;
    for reference in references {
        statement.execute(params![generation_id, reference])?;
    }
    Ok(())
}

fn default_weight_clamp(value: f64) -> f64 {
    value.clamp(-10.0, 10.0)
}

fn normalize_loras(loras: &[GenerationLora]) -> Result<Vec<GenerationLora>, WorkspaceError> {
    let mut normalized: Vec<GenerationLora> = Vec::with_capacity(loras.len());
    for lora in loras {
        if lora.path.trim().is_empty() || lora.path.contains('\0') {
            return Err(WorkspaceError::InvalidInput(
                "LoRA paths cannot be empty.".to_string(),
            ));
        }
        if !lora.weight.is_finite() || !(-10.0..=10.0).contains(&lora.weight) {
            return Err(WorkspaceError::InvalidInput(
                "LoRA weight must be between -10 and 10.".to_string(),
            ));
        }
        if !normalized.iter().any(|existing| existing.path == lora.path) {
            normalized.push(lora.clone());
        }
    }
    Ok(normalized)
}

fn load_generation_loras(
    connection: &Connection,
    generation_id: i64,
) -> Result<Vec<GenerationLora>, WorkspaceError> {
    let mut statement = connection.prepare(
        "SELECT lora_path, weight FROM generation_loras WHERE generation_id = ?1 ORDER BY rowid",
    )?;
    let rows = statement.query_map(params![generation_id], |row| {
        Ok(GenerationLora {
            path: row.get(0)?,
            weight: row.get(1)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn load_lora_map(
    connection: &Connection,
) -> Result<HashMap<i64, Vec<GenerationLora>>, WorkspaceError> {
    let mut statement = connection.prepare(
        "SELECT generation_id, lora_path, weight FROM generation_loras ORDER BY generation_id, rowid",
    )?;
    let rows = statement.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            GenerationLora {
                path: row.get(1)?,
                weight: row.get(2)?,
            },
        ))
    })?;

    let mut loras: HashMap<i64, Vec<GenerationLora>> = HashMap::new();
    for row in rows {
        let (generation_id, lora) = row?;
        loras.entry(generation_id).or_default().push(lora);
    }
    Ok(loras)
}

fn insert_generation_loras(
    connection: &Connection,
    generation_id: i64,
    loras: &[GenerationLora],
) -> Result<(), WorkspaceError> {
    let mut statement = connection.prepare(
        "INSERT INTO generation_loras (generation_id, lora_path, weight) VALUES (?1, ?2, ?3)",
    )?;
    for lora in loras {
        statement.execute(params![generation_id, lora.path, lora.weight])?;
    }
    Ok(())
}

fn generation_file_is_registered(
    connection: &Connection,
    filename: &str,
) -> Result<bool, WorkspaceError> {
    let exists: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM generations WHERE filename = ?1)",
        params![filename],
        |row| row.get(0),
    )?;
    Ok(exists)
}

fn bool_to_db(value: bool) -> i64 {
    if value {
        1
    } else {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    struct Fixture {
        _temporary: TempDir,
        root: PathBuf,
        settings_path: PathBuf,
        default_models_dir: PathBuf,
        manager: WorkspaceManager,
    }

    impl Fixture {
        fn new() -> Self {
            let temporary = tempfile::tempdir().expect("temporary directory");
            let root = temporary.path().join("workspace");
            fs::create_dir_all(&root).expect("create workspace");
            let settings_path = temporary.path().join("config").join("settings.json");
            let default_models_dir = temporary.path().join("appdata").join("models");
            let manager = WorkspaceManager::new(settings_path.clone(), default_models_dir.clone());
            let snapshot = manager
                .open_workspace(root.to_str().expect("UTF-8 workspace path"))
                .expect("open workspace");
            assert!(snapshot.workspace.is_some());

            Self {
                _temporary: temporary,
                root,
                settings_path,
                default_models_dir,
                manager,
            }
        }

        fn root_text(&self) -> &str {
            self.root.to_str().expect("UTF-8 workspace path")
        }
    }

    fn write_png(root: &Path, filename: &str) {
        fs::write(root.join(filename), PNG_SIGNATURE).expect("write test PNG");
    }

    fn new_generation(filename: &str) -> NewGeneration {
        NewGeneration {
            filename: filename.to_string(),
            prompt: "A smooth pebble on a windowsill".to_string(),
            mode: GenerationMode::Turbo,
            seed: 42,
            width: 1024,
            height: 1024,
            is_rgba: false,
            is_favorite: false,
            bin_id: None,
            parent_id: None,
            references: Vec::new(),
            loras: Vec::new(),
        }
    }

    fn schema_version(root: &Path) -> i64 {
        Connection::open(root.join(STUDIO_DB_FILENAME))
            .expect("open database")
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("read schema version")
    }

    #[test]
    fn creates_the_database_and_schema() {
        let fixture = Fixture::new();
        assert!(fixture.root.join(STUDIO_DB_FILENAME).is_file());
        assert_eq!(schema_version(&fixture.root), SCHEMA_VERSION);

        let connection =
            Connection::open(fixture.root.join(STUDIO_DB_FILENAME)).expect("open database");
        let mut tables = connection
            .prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table' \
                 AND name NOT LIKE 'sqlite_%' ORDER BY name",
            )
            .expect("prepare table query")
            .query_map([], |row| row.get::<_, String>(0))
            .expect("query tables")
            .collect::<rusqlite::Result<Vec<_>>>()
            .expect("collect tables");

        tables.sort();
        assert_eq!(
            tables,
            vec!["bins", "generation_loras", "generation_references", "generations", "loras"]
        );
    }

    #[test]
    fn refuses_workspaces_from_newer_app_versions() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let root = temporary.path().join("workspace");
        fs::create_dir_all(&root).expect("create workspace");
        Connection::open(root.join(STUDIO_DB_FILENAME))
            .expect("open database")
            .pragma_update(None, "user_version", 99)
            .expect("set newer schema version");

        let manager = WorkspaceManager::new(
            temporary.path().join("settings.json"),
            temporary.path().join("models"),
        );
        let error = manager
            .open_workspace(root.to_str().expect("UTF-8 workspace path"))
            .expect_err("newer schema must be rejected");

        assert!(matches!(
            error,
            WorkspaceError::UnsupportedSchema {
                found: 99,
                supported: SCHEMA_VERSION
            }
        ));
    }

    #[test]
    fn rejects_invalid_workspace_folders() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let manager = WorkspaceManager::new(
            temporary.path().join("settings.json"),
            temporary.path().join("models"),
        );

        assert!(matches!(
            manager.open_workspace("relative/folder"),
            Err(WorkspaceError::WorkspacePathNotAbsolute)
        ));

        let missing = temporary.path().join("missing");
        assert!(matches!(
            manager.open_workspace(missing.to_str().expect("UTF-8 path")),
            Err(WorkspaceError::WorkspaceFolderUnavailable)
        ));
    }

    #[test]
    fn inspects_workspace_images_buckets_and_missing_files() {
        let fixture = Fixture::new();
        let bin = fixture.manager.create_bin("Favorites").expect("create bin");
        write_png(&fixture.root, "pebble.png");
        let mut generation = new_generation("pebble.png");
        generation.bin_id = Some(bin.id);
        fixture
            .manager
            .create_generation(generation)
            .expect("create generation");

        let existing = inspect_workspace_folder(fixture.root_text()).expect("inspect workspace");
        assert_eq!(existing.kind, WorkspaceFolderKind::Existing);
        assert_eq!(existing.image_count, 1);
        assert_eq!(existing.bucket_count, 1);
        assert_eq!(existing.missing_image_count, 0);

        fs::remove_file(fixture.root.join("pebble.png")).expect("remove image");
        let missing = inspect_workspace_folder(fixture.root_text()).expect("inspect workspace");
        assert_eq!(missing.missing_image_count, 1);

        let empty = fixture._temporary.path().join("empty");
        fs::create_dir_all(&empty).expect("create empty folder");
        assert_eq!(
            inspect_workspace_folder(empty.to_str().expect("UTF-8 path"))
                .expect("inspect empty")
                .kind,
            WorkspaceFolderKind::Empty
        );
        assert!(!empty.join(STUDIO_DB_FILENAME).exists());

        let files = fixture._temporary.path().join("files");
        fs::create_dir_all(&files).expect("create files folder");
        fs::write(files.join("notes.txt"), "keep me").expect("write unrelated file");
        assert_eq!(
            inspect_workspace_folder(files.to_str().expect("UTF-8 path"))
                .expect("inspect files")
                .kind,
            WorkspaceFolderKind::Files
        );
    }

    #[test]
    fn switch_workspace_requires_the_explicit_open_or_create_mode() {
        let fixture = Fixture::new();
        let empty = fixture._temporary.path().join("new-workspace");
        fs::create_dir_all(&empty).expect("create empty folder");

        assert!(matches!(
            fixture
                .manager
                .switch_workspace(empty.to_str().expect("UTF-8 path"), WorkspaceOpenMode::Open),
            Err(WorkspaceError::FolderNotWorkspace)
        ));

        let created = fixture
            .manager
            .switch_workspace(
                empty.to_str().expect("UTF-8 path"),
                WorkspaceOpenMode::Create,
            )
            .expect("create workspace");
        assert_eq!(
            PathBuf::from(created.workspace.expect("workspace").path),
            empty
        );
        assert!(empty.join(STUDIO_DB_FILENAME).is_file());
        assert!(fixture
            .manager
            .list_generations(ListGenerations { bin_id: None })
            .expect("list generations")
            .is_empty());

        assert!(matches!(
            fixture.manager.switch_workspace(
                fixture.root_text(),
                WorkspaceOpenMode::Create
            ),
            Err(WorkspaceError::FolderNotEmpty)
        ));
        assert_eq!(
            PathBuf::from(
                fixture
                    .manager
                    .snapshot()
                    .expect("snapshot")
                    .workspace
                    .expect("workspace")
                    .path
            ),
            empty
        );
        let reopened = fixture
            .manager
            .switch_workspace(fixture.root_text(), WorkspaceOpenMode::Open)
            .expect("open existing workspace");
        assert_eq!(
            PathBuf::from(reopened.workspace.expect("workspace").path),
            fixture.root
        );
    }

    #[test]
    fn restores_the_saved_workspace_and_its_data() {
        let fixture = Fixture::new();
        let root_text = fixture.root_text().to_string();
        let bin = fixture.manager.create_bin("Favorites").expect("create bin");
        drop(fixture.manager);

        let restored = WorkspaceManager::new(
            fixture.settings_path.clone(),
            fixture.default_models_dir.clone(),
        );
        let snapshot = restored.snapshot().expect("restore workspace");

        assert_eq!(snapshot.workspace.expect("workspace").path, root_text);
        assert_eq!(snapshot.notice, None);
        let bins = restored.list_bins().expect("list restored bins");
        assert_eq!(bins.len(), 1);
        assert_eq!(bins[0].id, bin.id);
    }

    #[test]
    fn missing_saved_database_is_reported_without_recreating_it() {
        let fixture = Fixture::new();
        drop(fixture.manager);
        fs::remove_file(fixture.root.join(STUDIO_DB_FILENAME)).expect("remove database");

        let restored = WorkspaceManager::new(
            fixture.settings_path.clone(),
            fixture.default_models_dir.clone(),
        );
        let snapshot = restored.snapshot().expect("snapshot");

        assert_eq!(snapshot.workspace, None);
        assert!(snapshot.notice.is_some());
        assert!(!fixture.root.join(STUDIO_DB_FILENAME).exists());
    }

    #[test]
    fn bin_crud_works() {
        let fixture = Fixture::new();
        assert!(fixture.manager.list_bins().expect("list bins").is_empty());

        let created = fixture
            .manager
            .create_bin("  Characters  ")
            .expect("create bin");
        assert_eq!(created.name, "Characters");
        assert!(created.created_at.ends_with('Z'));

        let renamed = fixture
            .manager
            .rename_bin(created.id, "Creatures")
            .expect("rename bin");
        assert_eq!(renamed.name, "Creatures");

        let bins = fixture.manager.list_bins().expect("list bins");
        assert_eq!(bins, vec![renamed]);

        fixture.manager.delete_bin(created.id).expect("delete bin");
        assert!(fixture.manager.list_bins().expect("list bins").is_empty());
        assert!(matches!(
            fixture.manager.rename_bin(created.id, "Missing"),
            Err(WorkspaceError::BinNotFound)
        ));
    }

    #[test]
    fn rejects_blank_and_overlong_bin_names() {
        let fixture = Fixture::new();

        assert!(matches!(
            fixture.manager.create_bin("   "),
            Err(WorkspaceError::InvalidInput(_))
        ));
        let long_name = "x".repeat(MAX_BIN_NAME_CHARS + 1);
        assert!(matches!(
            fixture.manager.create_bin(&long_name),
            Err(WorkspaceError::InvalidInput(_))
        ));
    }

    #[test]
    fn generation_crud_round_trips_real_metadata_and_references() {
        let fixture = Fixture::new();
        write_png(&fixture.root, "first.png");
        let bin = fixture.manager.create_bin("Favorites").expect("create bin");

        let mut input = new_generation("first.png");
        input.is_rgba = true;
        input.bin_id = Some(bin.id);
        input.references = vec![
            "/refs/one.png".to_string(),
            "/refs/two.png".to_string(),
            "/refs/one.png".to_string(),
        ];

        let created = fixture
            .manager
            .create_generation(input)
            .expect("create generation");
        assert_eq!(created.filename, "first.png");
        assert_eq!(created.mode, GenerationMode::Turbo);
        assert!(created.is_rgba);
        assert_eq!(created.bin_id, Some(bin.id));
        assert_eq!(created.references, vec!["/refs/one.png", "/refs/two.png"]);
        assert!(created.created_at.ends_with('Z'));

        let listed = fixture
            .manager
            .list_generations(ListGenerations {
                bin_id: Some(bin.id),
            })
            .expect("list generations");
        assert_eq!(listed, vec![created.clone()]);
        assert!(fixture
            .manager
            .list_generations(ListGenerations {
                bin_id: Some(bin.id + 1)
            })
            .expect("empty filter")
            .is_empty());

        let updated = fixture
            .manager
            .update_generation(
                created.id,
                GenerationChanges {
                    prompt: Some("A pebble in warm morning light".to_string()),
                    mode: Some(GenerationMode::Quality),
                    seed: Some(7),
                    width: Some(1536),
                    height: Some(1024),
                    is_rgba: Some(false),
                    is_favorite: Some(true),
                    bin_id: Some(None),
                    references: Some(vec!["/refs/three.png".to_string()]),
                    loras: Some(vec![GenerationLora {
                        path: "/loras/style.safetensors".to_string(),
                        weight: 0.75,
                    }]),
                },
            )
            .expect("update generation");

        assert_eq!(updated.prompt, "A pebble in warm morning light");
        assert_eq!(updated.mode, GenerationMode::Quality);
        assert_eq!(updated.seed, 7);
        assert_eq!((updated.width, updated.height), (1536, 1024));
        assert!(!updated.is_rgba);
        assert_eq!(updated.bin_id, None);
        assert_eq!(updated.references, vec!["/refs/three.png"]);

        assert_eq!(
            fixture
                .manager
                .get_generation(created.id)
                .expect("get generation"),
            updated
        );
    }

    #[test]
    fn deleting_a_bin_keeps_generations_and_their_files() {
        let fixture = Fixture::new();
        write_png(&fixture.root, "kept.png");
        let bin = fixture.manager.create_bin("Temporary").expect("create bin");
        let mut input = new_generation("kept.png");
        input.bin_id = Some(bin.id);
        let generation = fixture
            .manager
            .create_generation(input)
            .expect("create generation");

        fixture.manager.delete_bin(bin.id).expect("delete bin");

        let kept = fixture
            .manager
            .get_generation(generation.id)
            .expect("generation stays");
        assert_eq!(kept.bin_id, None);
        assert!(fixture.root.join("kept.png").is_file());
    }

    #[test]
    fn deleting_a_generation_can_remove_its_file_and_related_rows() {
        let fixture = Fixture::new();
        write_png(&fixture.root, "parent.png");
        write_png(&fixture.root, "child.png");

        let mut parent_input = new_generation("parent.png");
        parent_input.references = vec!["/refs/parent.png".to_string()];
        let parent = fixture
            .manager
            .create_generation(parent_input)
            .expect("create parent");
        let mut child_input = new_generation("child.png");
        child_input.parent_id = Some(parent.id);
        child_input.references = vec!["/refs/parent.png".to_string()];
        let child = fixture
            .manager
            .create_generation(child_input)
            .expect("create child");

        let result = fixture
            .manager
            .delete_generation(DeleteGenerationInput {
                id: parent.id,
                delete_file: true,
            })
            .expect("delete parent");
        assert_eq!(
            result,
            DeleteGenerationResult {
                id: parent.id,
                file_deleted: true
            }
        );
        assert!(!fixture.root.join("parent.png").exists());
        assert!(fixture.manager.get_generation(parent.id).is_err());

        let surviving_child = fixture
            .manager
            .get_generation(child.id)
            .expect("child stays");
        assert_eq!(surviving_child.parent_id, None);

        let connection =
            Connection::open(fixture.root.join(STUDIO_DB_FILENAME)).expect("open database");
        let references: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM generation_references WHERE generation_id = ?1",
                params![child.id],
                |row| row.get(0),
            )
            .expect("count references");
        assert_eq!(references, 1);

        let parent_references: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM generation_references WHERE generation_id = ?1",
                params![parent.id],
                |row| row.get(0),
            )
            .expect("count removed parent references");
        assert_eq!(parent_references, 0);
    }

    #[test]
    fn deleting_a_generation_keeps_its_file_when_not_requested() {
        let fixture = Fixture::new();
        write_png(&fixture.root, "kept-on-disk.png");
        let generation = fixture
            .manager
            .create_generation(new_generation("kept-on-disk.png"))
            .expect("create generation");

        let result = fixture
            .manager
            .delete_generation(DeleteGenerationInput {
                id: generation.id,
                delete_file: false,
            })
            .expect("delete generation");

        assert!(!result.file_deleted);
        assert!(fixture.root.join("kept-on-disk.png").is_file());
    }

    #[test]
    fn only_real_unregistered_pngs_can_be_added() {
        let fixture = Fixture::new();

        assert!(matches!(
            fixture
                .manager
                .create_generation(new_generation("missing.png")),
            Err(WorkspaceError::InvalidInput(_))
        ));

        fs::write(fixture.root.join("not-a-png.png"), b"not an image").expect("write text file");
        assert!(fixture
            .manager
            .create_generation(new_generation("not-a-png.png"))
            .is_err());

        write_png(&fixture.root, "first.png");
        fixture
            .manager
            .create_generation(new_generation("first.png"))
            .expect("register first");
        assert!(matches!(
            fixture
                .manager
                .create_generation(new_generation("first.png")),
            Err(WorkspaceError::DuplicateFilename)
        ));
    }

    #[test]
    fn filename_validation_blocks_paths_outside_the_workspace() {
        for filename in [
            "",
            "../escape.png",
            "nested/image.png",
            "nested\\image.png",
            "image.jpg",
            "nul\0byte.png",
            "C:image.png",
        ] {
            assert!(
                validate_png_filename(filename).is_err(),
                "{filename:?} should be rejected"
            );
        }

        assert!(validate_png_filename("pebble_01.png").is_ok());
        assert!(validate_png_filename("PEBBLE.PNG").is_ok());
    }

    #[test]
    fn input_validation_catches_empty_prompts_dimensions_and_references() {
        let fixture = Fixture::new();
        write_png(&fixture.root, "first.png");

        let mut input = new_generation("first.png");
        input.prompt = "  ".to_string();
        assert!(matches!(
            fixture.manager.create_generation(input),
            Err(WorkspaceError::InvalidInput(_))
        ));

        let mut input = new_generation("first.png");
        input.width = 0;
        assert!(matches!(
            fixture.manager.create_generation(input),
            Err(WorkspaceError::InvalidInput(_))
        ));

        let mut input = new_generation("first.png");
        input.seed = -1;
        assert!(matches!(
            fixture.manager.create_generation(input),
            Err(WorkspaceError::InvalidInput(_))
        ));

        let mut input = new_generation("first.png");
        input.references = vec!["  ".to_string()];
        assert!(matches!(
            fixture.manager.create_generation(input),
            Err(WorkspaceError::InvalidInput(_))
        ));

        let mut input = new_generation("first.png");
        input.bin_id = Some(999);
        assert!(matches!(
            fixture.manager.create_generation(input),
            Err(WorkspaceError::BinNotFound)
        ));
    }

    #[test]
    fn reference_and_bin_update_semantics_distinguish_missing_and_null() {
        let fixture = Fixture::new();
        write_png(&fixture.root, "first.png");
        let bin = fixture.manager.create_bin("Favorites").expect("create bin");
        let mut input = new_generation("first.png");
        input.bin_id = Some(bin.id);
        let generation = fixture
            .manager
            .create_generation(input)
            .expect("create generation");

        let unchanged = fixture
            .manager
            .update_generation(
                generation.id,
                GenerationChanges {
                    prompt: Some("A new prompt".to_string()),
                    ..GenerationChanges::default()
                },
            )
            .expect("update prompt");
        assert_eq!(unchanged.bin_id, Some(bin.id));

        let cleared = fixture
            .manager
            .update_generation(
                generation.id,
                GenerationChanges {
                    bin_id: Some(None),
                    ..GenerationChanges::default()
                },
            )
            .expect("clear bin");
        assert_eq!(cleared.bin_id, None);
    }

    #[test]
    fn updates_reject_invalid_values_without_changing_the_record() {
        let fixture = Fixture::new();
        write_png(&fixture.root, "first.png");
        let generation = fixture
            .manager
            .create_generation(new_generation("first.png"))
            .expect("create generation");

        assert!(matches!(
            fixture.manager.update_generation(
                generation.id,
                GenerationChanges {
                    prompt: Some("   ".to_string()),
                    ..GenerationChanges::default()
                },
            ),
            Err(WorkspaceError::InvalidInput(_))
        ));

        assert!(matches!(
            fixture.manager.update_generation(
                generation.id,
                GenerationChanges {
                    bin_id: Some(Some(999)),
                    ..GenerationChanges::default()
                },
            ),
            Err(WorkspaceError::BinNotFound)
        ));

        assert_eq!(
            fixture
                .manager
                .get_generation(generation.id)
                .expect("generation is unchanged"),
            generation
        );
    }

    #[test]
    fn change_deserialization_preserves_missing_versus_null_bin() {
        let missing: GenerationChanges = serde_json::from_value(json!({})).expect("empty changes");
        assert_eq!(missing.bin_id, None);

        let cleared: GenerationChanges =
            serde_json::from_value(json!({ "binId": null })).expect("clear bin");
        assert_eq!(cleared.bin_id, Some(None));

        let moved: GenerationChanges =
            serde_json::from_value(json!({ "binId": 5 })).expect("move bin");
        assert_eq!(moved.bin_id, Some(Some(5)));
    }

    #[test]
    fn frontend_camel_case_input_deserializes() {
        let input: NewGeneration = serde_json::from_value(json!({
            "filename": "first.png",
            "prompt": "A pebble",
            "mode": "turbo",
            "seed": 42,
            "width": 1024,
            "height": 1024,
            "isRgba": true,
            "binId": 3,
            "parentId": null,
            "references": ["/refs/one.png"]
        }))
        .expect("deserialize generation input");

        assert!(input.is_rgba);
        assert_eq!(input.bin_id, Some(3));
        assert_eq!(input.references, vec!["/refs/one.png"]);
    }

    #[test]
    fn generation_serializes_the_contract_expected_by_the_frontend() {
        let fixture = Fixture::new();
        write_png(&fixture.root, "first.png");
        let mut input = new_generation("first.png");
        input.is_rgba = true;
        input.references = vec!["/refs/one.png".to_string()];
        let generation = fixture
            .manager
            .create_generation(input)
            .expect("create generation");

        let value = serde_json::to_value(&generation).expect("serializable generation");

        assert_eq!(value["id"], serde_json::json!(generation.id));
        assert_eq!(value["filename"], "first.png");
        assert_eq!(value["prompt"], "A smooth pebble on a windowsill");
        assert_eq!(value["mode"], "turbo");
        assert_eq!(value["seed"], 42);
        assert_eq!(value["width"], 1024);
        assert_eq!(value["height"], 1024);
        assert_eq!(value["isRgba"], true);
        assert!(value["createdAt"].is_string());
        assert!(value["binId"].is_null());
        assert!(value["parentId"].is_null());
        assert_eq!(value["references"], serde_json::json!(["/refs/one.png"]));
    }

    #[test]
    fn commands_report_no_workspace_before_a_folder_is_selected() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let manager = WorkspaceManager::new(
            temporary.path().join("settings.json"),
            temporary.path().join("models"),
        );

        let snapshot = manager.snapshot().expect("snapshot without workspace");
        assert_eq!(snapshot.workspace, None);
        assert_eq!(snapshot.notice, None);
        assert!(matches!(
            manager.list_bins(),
            Err(WorkspaceError::NoWorkspace)
        ));
        assert!(matches!(
            manager.list_generations(ListGenerations::default()),
            Err(WorkspaceError::NoWorkspace)
        ));
        assert!(matches!(
            manager.create_generation(new_generation("first.png")),
            Err(WorkspaceError::NoWorkspace)
        ));
    }

    #[test]
    fn tampered_filenames_cannot_delete_files_outside_the_workspace() {
        let fixture = Fixture::new();
        let outside = fixture._temporary.path().join("outside.png");
        fs::write(&outside, PNG_SIGNATURE).expect("write outside file");

        let connection =
            Connection::open(fixture.root.join(STUDIO_DB_FILENAME)).expect("open database");
        connection
            .execute(
                "INSERT INTO generations (filename, prompt, mode, seed, width, height) \
                 VALUES ('../outside.png', 'Tampered', 'turbo', 0, 512, 512)",
                [],
            )
            .expect("insert tampered generation");
        let id = connection.last_insert_rowid();
        drop(connection);

        let error = fixture
            .manager
            .delete_generation(DeleteGenerationInput {
                id,
                delete_file: true,
            })
            .expect_err("unsafe file deletion must be refused");

        assert!(matches!(error, WorkspaceError::InvalidInput(_)));
        assert!(outside.is_file(), "the outside file must remain untouched");
        assert!(fixture.manager.get_generation(id).is_ok());
    }

    #[test]
    fn defaults_to_the_app_data_models_folder_and_incomplete_onboarding() {
        let fixture = Fixture::new();
        let snapshot = fixture.manager.snapshot().expect("snapshot");

        assert_eq!(
            PathBuf::from(&snapshot.models_path),
            fixture.default_models_dir
        );
        assert!(!snapshot.onboarding_completed);
    }

    #[test]
    fn models_folder_and_onboarding_completion_are_persisted() {
        let fixture = Fixture::new();
        let custom_models = fixture._temporary.path().join("custom-models");
        fs::create_dir_all(&custom_models).expect("create custom models folder");

        let updated = fixture
            .manager
            .set_models_folder(custom_models.to_str().expect("UTF-8 path"))
            .expect("set models folder");
        assert_eq!(PathBuf::from(&updated.models_path), custom_models);
        assert!(!updated.onboarding_completed);

        let completed = fixture
            .manager
            .complete_onboarding()
            .expect("complete onboarding");
        assert!(completed.onboarding_completed);

        let restored = WorkspaceManager::new(
            fixture.settings_path.clone(),
            fixture.default_models_dir.clone(),
        );
        let restored_snapshot = restored.snapshot().expect("restore snapshot");
        assert_eq!(PathBuf::from(restored_snapshot.models_path), custom_models);
        assert!(restored_snapshot.onboarding_completed);
        assert_eq!(
            restored_snapshot.workspace.expect("workspace").path,
            fixture.root_text()
        );
        assert!(fixture
            .manager
            .list_bins()
            .expect("workspace is still usable after settings changes")
            .is_empty());
    }

    #[test]
    fn onboarding_cannot_complete_without_a_workspace() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let manager = WorkspaceManager::new(
            temporary.path().join("settings.json"),
            temporary.path().join("models"),
        );

        assert!(matches!(
            manager.complete_onboarding(),
            Err(WorkspaceError::NoWorkspace)
        ));
    }

    #[test]
    fn reset_for_onboarding_clears_setup_and_preserves_models_path_and_window() {
        let fixture = Fixture::new();
        let custom_models = fixture._temporary.path().join("custom-models");
        fs::create_dir_all(&custom_models).expect("create custom models folder");

        fixture
            .manager
            .set_models_folder(custom_models.to_str().expect("UTF-8 path"))
            .expect("set models folder");
        fixture
            .manager
            .update_advanced_settings(AdvancedSettings {
                vram_cap_gib: Some(9.5),
                endpoint_url: Some("http://127.0.0.1:7860".to_string()),
            })
            .expect("update advanced");
        fixture
            .manager
            .set_idle_unload_minutes(15)
            .expect("set idle unload");
        let saved_window = WindowState {
            width: 1400,
            height: 900,
            x: Some(40),
            y: Some(60),
            maximized: false,
        };
        fixture
            .manager
            .set_window_state(saved_window.clone())
            .expect("set window state");
        fixture
            .manager
            .complete_onboarding()
            .expect("complete onboarding");

        let reset = fixture
            .manager
            .reset_for_onboarding()
            .expect("reset for onboarding");
        assert!(reset.workspace.is_none());
        assert!(!reset.onboarding_completed);
        assert!(reset.notice.is_none());
        assert_eq!(PathBuf::from(&reset.models_path), custom_models);
        assert_eq!(
            fixture.manager.advanced_settings().expect("advanced"),
            AdvancedSettings::default()
        );
        assert_eq!(
            fixture.manager.idle_unload_minutes().expect("idle"),
            DEFAULT_IDLE_UNLOAD_MINUTES
        );
        assert_eq!(
            fixture.manager.window_state().expect("window"),
            Some(saved_window.clone())
        );

        let restored = WorkspaceManager::new(
            fixture.settings_path.clone(),
            fixture.default_models_dir.clone(),
        );
        let restored_snapshot = restored.snapshot().expect("restore snapshot");
        assert!(restored_snapshot.workspace.is_none());
        assert!(!restored_snapshot.onboarding_completed);
        assert_eq!(
            PathBuf::from(&restored_snapshot.models_path),
            custom_models
        );
        assert_eq!(restored.window_state().expect("window"), Some(saved_window));
        assert!(fixture.root.join("studio.db").exists());
    }

    #[test]
    fn models_folder_must_be_an_existing_directory() {
        let fixture = Fixture::new();
        let missing = fixture._temporary.path().join("missing-models");

        assert!(matches!(
            fixture
                .manager
                .set_models_folder(missing.to_str().expect("UTF-8 path")),
            Err(WorkspaceError::InvalidInput(_))
        ));
        assert!(matches!(
            fixture.manager.set_models_folder("relative/models"),
            Err(WorkspaceError::InvalidInput(_))
        ));
    }

    #[test]
    fn advanced_settings_default_and_round_trip() {
        let fixture = Fixture::new();
        assert_eq!(
            fixture
                .manager
                .advanced_settings()
                .expect("default advanced settings"),
            AdvancedSettings::default()
        );

        let saved = fixture
            .manager
            .update_advanced_settings(AdvancedSettings {
                vram_cap_gib: Some(6.25),
                endpoint_url: Some("http://127.0.0.1:7860/sdcpp/v1/".to_string()),
            })
            .expect("save advanced settings");
        assert_eq!(saved.vram_cap_gib, Some(6.3));
        assert_eq!(saved.endpoint_url.as_deref(), Some("http://127.0.0.1:7860"));

        let restored = WorkspaceManager::new(
            fixture.settings_path.clone(),
            fixture.default_models_dir.clone(),
        );
        assert_eq!(
            restored
                .advanced_settings()
                .expect("restored advanced settings"),
            saved
        );

        let value = serde_json::to_value(&saved).expect("serialized advanced settings");
        assert_eq!(value["vramCapGib"], 6.3);
        assert_eq!(value["endpointUrl"], "http://127.0.0.1:7860");
    }

    #[test]
    fn advanced_settings_reject_unsafe_values() {
        let fixture = Fixture::new();

        for cap in [1.0, 25.0, f64::NAN, f64::INFINITY] {
            assert!(matches!(
                fixture.manager.update_advanced_settings(AdvancedSettings {
                    vram_cap_gib: Some(cap),
                    ..AdvancedSettings::default()
                }),
                Err(WorkspaceError::InvalidInput(_))
            ));
        }

        for endpoint in [
            "not-a-url",
            "ftp://127.0.0.1:7860",
            "http://127.0.0.1:7860/sdcpp/v1?x=1",
            "http://127.0.0.1:7860/sdcpp/v1#fragment",
        ] {
            assert!(
                matches!(
                    fixture.manager.update_advanced_settings(AdvancedSettings {
                        endpoint_url: Some(endpoint.to_string()),
                        ..AdvancedSettings::default()
                    }),
                    Err(WorkspaceError::InvalidInput(_))
                ),
                "{endpoint} should be rejected"
            );
        }

        let cleared = fixture
            .manager
            .update_advanced_settings(AdvancedSettings {
                endpoint_url: Some("   ".to_string()),
                ..AdvancedSettings::default()
            })
            .expect("blank endpoint clears the setting");
        assert_eq!(cleared.endpoint_url, None);
    }

    #[test]
    fn older_settings_files_default_the_advanced_section() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let settings_path = temporary.path().join("config").join("settings.json");
        fs::create_dir_all(settings_path.parent().expect("settings parent"))
            .expect("create config directory");
        fs::write(
            &settings_path,
            br#"{"workspacePath": null, "modelsPath": null, "onboardingCompleted": false}"#,
        )
        .expect("write older settings");
        let manager = WorkspaceManager::new(settings_path, temporary.path().join("models"));

        assert_eq!(
            manager.advanced_settings().expect("advanced defaults"),
            AdvancedSettings::default()
        );
        assert_eq!(
            manager.idle_unload_minutes().expect("idle default"),
            DEFAULT_IDLE_UNLOAD_MINUTES
        );
    }

    #[test]
    fn idle_unload_minutes_round_trips_and_validates_bounds() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let settings_path = temporary.path().join("config").join("settings.json");
        let manager = WorkspaceManager::new(settings_path, temporary.path().join("models"));

        assert_eq!(manager.idle_unload_minutes().expect("default"), 5);
        assert!(manager.set_idle_unload_minutes(0).is_err());
        assert!(manager.set_idle_unload_minutes(61).is_err());
        assert_eq!(manager.set_idle_unload_minutes(15).expect("save 15"), 15);
        assert_eq!(manager.idle_unload_minutes().expect("reload 15"), 15);
    }

    #[test]
    fn reorder_generations_persists_positions_and_keeps_starred_first() {
        let fixture = Fixture::new();
        write_png(&fixture.root, "one.png");
        write_png(&fixture.root, "two.png");
        write_png(&fixture.root, "three.png");
        write_png(&fixture.root, "four.png");

        let first = fixture
            .manager
            .create_generation(new_generation("one.png"))
            .expect("first");
        let second = fixture
            .manager
            .create_generation(new_generation("two.png"))
            .expect("second");
        let third = fixture
            .manager
            .create_generation(new_generation("three.png"))
            .expect("third");

        fixture
            .manager
            .reorder_generations(&[first.id, third.id, second.id])
            .expect("reorder generations");
        let listed = fixture
            .manager
            .list_generations(ListGenerations::default())
            .expect("list reordered");
        assert_eq!(
            listed.iter().map(|entry| entry.id).collect::<Vec<_>>(),
            vec![first.id, third.id, second.id]
        );

        fixture
            .manager
            .update_generation(
                second.id,
                GenerationChanges {
                    is_favorite: Some(true),
                    ..Default::default()
                },
            )
            .expect("star second");
        let starred_first = fixture
            .manager
            .list_generations(ListGenerations::default())
            .expect("list starred first");
        assert_eq!(
            starred_first.iter().map(|entry| entry.id).collect::<Vec<_>>(),
            vec![second.id, first.id, third.id]
        );

        // A newly generated image (sort_order = NULL) lands at the top of the unstarred group.
        let fourth = fixture
            .manager
            .create_generation(new_generation("four.png"))
            .expect("fourth");
        let with_new = fixture
            .manager
            .list_generations(ListGenerations::default())
            .expect("list with new");
        assert_eq!(
            with_new.iter().map(|entry| entry.id).collect::<Vec<_>>(),
            vec![second.id, fourth.id, first.id, third.id]
        );
    }
}
