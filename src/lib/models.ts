import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type ModelRole = "turbo" | "textEncoder" | "mmproj" | "vae";
export type ModelFileState = "missing" | "partial" | "unverified" | "ready";

export interface PlannedModel {
  id: string;
  role: ModelRole;
  label: string;
  fileName: string;
  sizeBytes: number;
  status: ModelFileState;
  availableBytes: number;
}

export interface ModelPlan {
  modelsDir: string;
  files: PlannedModel[];
  legacyFiles: string[];
  allReady: boolean;
}

export type ModelDownloadEventStatus =
  | "starting"
  | "downloading"
  | "verifying"
  | "retrying"
  | "ready"
  | "error";

export interface ModelDownloadEvent {
  id: string;
  fileName: string;
  status: ModelDownloadEventStatus;
  downloadedBytes: number;
  totalBytes: number;
  speedBytesPerSecond: number;
  etaSeconds: number | null;
  message: string | null;
}

export interface FolderDiskSpace {
  availableBytes: number | null;
  requiredBytes: number;
}

export async function getModelPlan(): Promise<ModelPlan> {
  return invoke<ModelPlan>("get_model_plan");
}

export async function getFolderDiskSpace(path: string): Promise<FolderDiskSpace> {
  return invoke<FolderDiskSpace>("get_folder_disk_space", { path });
}

export async function downloadModels(): Promise<ModelPlan> {
  return invoke<ModelPlan>("download_models");
}

export async function cancelModelDownload(): Promise<boolean> {
  return invoke<boolean>("cancel_model_download");
}

export function listenForModelDownloads(
  listener: (event: ModelDownloadEvent) => void,
): Promise<UnlistenFn> {
  return listen<ModelDownloadEvent>("model-download", (event) => {
    listener(event.payload);
  });
}

export function toSimulatedModelPlan(plan: ModelPlan): ModelPlan {
  return {
    ...plan,
    allReady: false,
    files: plan.files.map((file) => ({
      ...file,
      status: "missing",
      availableBytes: 0,
    })),
  };
}
