import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type { GenerationMode } from "./workspace";

export type ModelRole = "turbo" | "base" | "textEncoder" | "mmproj" | "vae";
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
  tierQuant: string;
  files: PlannedModel[];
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

export async function getModelPlan(): Promise<ModelPlan> {
  return invoke<ModelPlan>("get_model_plan");
}

export async function getModelPlanForMode(
  mode: GenerationMode,
): Promise<ModelPlan> {
  return invoke<ModelPlan>("get_model_plan_for_mode", { mode });
}

export async function downloadModels(): Promise<ModelPlan> {
  return invoke<ModelPlan>("download_models");
}

export async function downloadModelsForMode(
  mode: GenerationMode,
): Promise<ModelPlan> {
  return invoke<ModelPlan>("download_models_for_mode", { mode });
}

export function listenForModelDownloads(
  listener: (event: ModelDownloadEvent) => void,
): Promise<UnlistenFn> {
  return listen<ModelDownloadEvent>("model-download", (event) => {
    listener(event.payload);
  });
}
