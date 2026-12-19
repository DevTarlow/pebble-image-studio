import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type { Generation, GenerationMode } from "./workspace";

export interface GenerateImageInput {
  prompt: string;
  mode: GenerationMode;
  width: number;
  height: number;
  seed?: number | null;
  isRgba?: boolean;
  binId?: number | null;
  parentId?: number | null;
  referencePaths?: string[];
}

export interface GenerationProgressEvent {
  jobId: string | null;
  stage: string;
  detail: string | null;
  pass: number | null;
  completed: number | null;
  total: number | null;
  unit: string | null;
  elapsedMs: number | null;
  message: string | null;
}

export interface EngineStatus {
  running: boolean;
  starting: boolean;
  generating: boolean;
  mode: GenerationMode | null;
  idleSeconds: number | null;
}

export async function generateImage(
  input: GenerateImageInput,
): Promise<Generation> {
  return invoke<Generation>("generate_image", { input });
}

export async function unloadModel(): Promise<EngineStatus> {
  return invoke<EngineStatus>("unload_model");
}

export async function getEngineStatus(): Promise<EngineStatus> {
  return invoke<EngineStatus>("get_engine_status");
}

export function listenForGenerationProgress(
  listener: (event: GenerationProgressEvent) => void,
): Promise<UnlistenFn> {
  return listen<GenerationProgressEvent>("generation-progress", (event) => {
    listener(event.payload);
  });
}
