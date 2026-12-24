import { invoke } from "@tauri-apps/api/core";

import type { ModelPlan } from "./models";
import { applyThemePreference } from "./theme";

const SIMULATE_MODEL_DOWNLOAD_KEY = "pebble:simulate-model-download";
const CLIENT_PREF_STORAGE_KEYS = [
  "pebble:gallery-size",
  "pebble:gallery-sort",
  "pebble:promptbar-open",
  "pebble:draft",
  "pebble:prompt-history",
] as const;

export function isModelDownloadSimulated(): boolean {
  try {
    return window.localStorage.getItem(SIMULATE_MODEL_DOWNLOAD_KEY) === "1";
  } catch {
    return false;
  }
}

export function setModelDownloadSimulated(enabled: boolean): void {
  try {
    if (enabled) {
      window.localStorage.setItem(SIMULATE_MODEL_DOWNLOAD_KEY, "1");
    } else {
      window.localStorage.removeItem(SIMULATE_MODEL_DOWNLOAD_KEY);
    }
  } catch {
    // Storage may be unavailable; ignore quietly.
  }
}

export function clearClientPreferences(): void {
  for (const key of CLIENT_PREF_STORAGE_KEYS) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Storage may be unavailable; ignore quietly.
    }
  }
  applyThemePreference("system");
}

export interface WorkspaceInfo {
  path: string;
}

export interface WorkspaceSnapshot {
  workspace: WorkspaceInfo | null;
  notice: string | null;
  modelsPath: string;
  onboardingCompleted: boolean;
}

export interface WorkspaceInspection {
  kind: "existing" | "empty" | "files";
  imageCount: number;
  bucketCount: number;
  missingImageCount: number;
}

export type WorkspaceOpenMode = "open" | "create";

export interface Bin {
  id: number;
  name: string;
  createdAt: string;
}

export type GenerationMode = "turbo" | "quality";

export interface GenerationLora {
  path: string;
  weight: number;
}

export interface SavedLora {
  id: number;
  name: string;
  path: string;
  defaultWeight: number;
}

export interface Generation {
  id: number;
  filename: string;
  prompt: string;
  mode: GenerationMode;
  seed: number;
  width: number;
  height: number;
  isRgba: boolean;
  isFavorite: boolean;
  createdAt: string;
  binId: number | null;
  parentId: number | null;
  sortOrder: number | null;
  references: string[];
  loras: GenerationLora[];
}

export interface NewGenerationInput {
  filename: string;
  prompt: string;
  mode: GenerationMode;
  seed: number;
  width: number;
  height: number;
  isRgba?: boolean;
  isFavorite?: boolean;
  binId?: number | null;
  parentId?: number | null;
  references?: string[];
  loras?: GenerationLora[];
}

export interface GenerationChanges {
  prompt?: string;
  mode?: GenerationMode;
  seed?: number;
  width?: number;
  height?: number;
  isRgba?: boolean;
  isFavorite?: boolean;
  /** Leave undefined to keep the current bin; null removes it from its bin. */
  binId?: number | null;
  references?: string[];
  loras?: GenerationLora[];
}

export interface ListGenerationsInput {
  binId?: number | null;
}

export interface DeleteGenerationInput {
  id: number;
  deleteFile?: boolean;
}

export interface DeleteGenerationResult {
  id: number;
  fileDeleted: boolean;
}

export async function getWorkspace(): Promise<WorkspaceSnapshot> {
  return invoke<WorkspaceSnapshot>("get_workspace");
}

export async function openWorkspace(path: string): Promise<WorkspaceSnapshot> {
  return invoke<WorkspaceSnapshot>("open_workspace", { path });
}

export async function inspectWorkspaceFolder(
  path: string,
): Promise<WorkspaceInspection> {
  return invoke<WorkspaceInspection>("inspect_workspace_folder", { path });
}

export async function switchWorkspace(
  path: string,
  mode: WorkspaceOpenMode,
): Promise<WorkspaceSnapshot> {
  return invoke<WorkspaceSnapshot>("switch_workspace", { path, mode });
}

export async function allowMediaFiles(paths: string[]): Promise<void> {
  return invoke<void>("allow_media_files", { paths });
}

export async function openWorkspaceFolder(): Promise<void> {
  return invoke<void>("open_workspace_folder");
}

export async function revealWorkspaceFile(filename: string): Promise<void> {
  return invoke<void>("reveal_workspace_file", { filename });
}

export async function saveGenerationAs(
  filename: string,
  destination: string,
): Promise<void> {
  return invoke<void>("save_generation_as", { filename, destination });
}

export async function savePastedReference(bytes: number[]): Promise<string> {
  return invoke<string>("save_pasted_reference", { bytes });
}

export async function openModelsFolder(): Promise<void> {
  return invoke<void>("open_models_folder");
}

export async function setModelsFolder(path: string): Promise<WorkspaceSnapshot> {
  return invoke<WorkspaceSnapshot>("set_models_folder", { path });
}

export async function inspectModelsFolder(path: string): Promise<ModelPlan> {
  return invoke<ModelPlan>("inspect_models_folder", { path });
}

export async function changeModelsFolder(
  path: string,
): Promise<WorkspaceSnapshot> {
  return invoke<WorkspaceSnapshot>("change_models_folder", { path });
}

export async function completeOnboarding(): Promise<WorkspaceSnapshot> {
  return invoke<WorkspaceSnapshot>("complete_onboarding");
}

export async function resetApp(): Promise<WorkspaceSnapshot> {
  return invoke<WorkspaceSnapshot>("reset_app");
}

export async function listBins(): Promise<Bin[]> {
  return invoke<Bin[]>("list_bins");
}

export async function createBin(name: string): Promise<Bin> {
  return invoke<Bin>("create_bin", { name });
}

export async function renameBin(id: number, name: string): Promise<Bin> {
  return invoke<Bin>("rename_bin", { id, name });
}

export async function deleteBin(id: number): Promise<void> {
  return invoke<void>("delete_bin", { id });
}

export async function listGenerations(
  filter: ListGenerationsInput = {},
): Promise<Generation[]> {
  return invoke<Generation[]>("list_generations", { filter });
}

export async function getGeneration(id: number): Promise<Generation> {
  return invoke<Generation>("get_generation", { id });
}

export async function createGeneration(
  input: NewGenerationInput,
): Promise<Generation> {
  return invoke<Generation>("create_generation", { input });
}

export async function updateGeneration(
  id: number,
  changes: GenerationChanges,
): Promise<Generation> {
  // An omitted field means "leave unchanged", while an explicit null binId
  // means "unfile this image". Strip undefined so it can never become null.
  const cleaned: GenerationChanges = {};
  if (changes.prompt !== undefined) cleaned.prompt = changes.prompt;
  if (changes.mode !== undefined) cleaned.mode = changes.mode;
  if (changes.seed !== undefined) cleaned.seed = changes.seed;
  if (changes.width !== undefined) cleaned.width = changes.width;
  if (changes.height !== undefined) cleaned.height = changes.height;
  if (changes.isRgba !== undefined) cleaned.isRgba = changes.isRgba;
  if (changes.isFavorite !== undefined) cleaned.isFavorite = changes.isFavorite;
  if (changes.binId !== undefined) cleaned.binId = changes.binId;
  if (changes.references !== undefined) cleaned.references = changes.references;
  if (changes.loras !== undefined) cleaned.loras = changes.loras;

  return invoke<Generation>("update_generation", { id, changes: cleaned });
}

export async function deleteGeneration(
  input: DeleteGenerationInput,
): Promise<DeleteGenerationResult> {
  return invoke<DeleteGenerationResult>("delete_generation", { input });
}

export async function reorderGenerations(ids: number[]): Promise<void> {
  return invoke<void>("reorder_generations", { ids });
}

export async function batchMoveGenerations(
  ids: number[],
  binId: number | null,
): Promise<number> {
  return invoke<number>("batch_move_generations", { ids, binId });
}

export async function batchDeleteGenerations(
  ids: number[],
  deleteFiles: boolean,
): Promise<number> {
  return invoke<number>("batch_delete_generations", { ids, deleteFiles });
}

export async function listLoras(): Promise<SavedLora[]> {
  return invoke<SavedLora[]>("list_loras");
}

export async function saveLora(
  name: string,
  path: string,
  defaultWeight: number,
): Promise<SavedLora> {
  return invoke<SavedLora>("save_lora", { name, path, defaultWeight });
}

export async function deleteLora(id: number): Promise<void> {
  return invoke<void>("delete_lora", { id });
}

export async function ensureGenerationThumbnail(
  filename: string,
): Promise<string> {
  return invoke<string>("ensure_generation_thumbnail", { filename });
}
