import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type { Generation } from "./workspace";

export interface GenerateImageInput {
  prompt: string;
  width: number;
  height: number;
  seed?: number | null;
  isRgba?: boolean;
  binId?: number | null;
  parentId?: number | null;
  referencePaths?: string[];
  initImagePath?: string | null;
  maskImage?: string | null;
  loras?: GenerationLora[];
}

export interface GenerationLora {
  path: string;
  weight: number;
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
  previewDataUrl?: string | null;
}

export interface EngineStatus {
  running: boolean;
  starting: boolean;
  generating: boolean;
  idleSeconds: number | null;
}

export async function generateImage(
  input: GenerateImageInput,
): Promise<Generation> {
  const payload: GenerateImageInput = {
    prompt: input.prompt,
    width: input.width,
    height: input.height,
  };
  if (input.seed !== undefined) payload.seed = input.seed;
  if (input.isRgba !== undefined) payload.isRgba = input.isRgba;
  if (input.binId !== undefined) payload.binId = input.binId;
  if (input.parentId !== undefined) payload.parentId = input.parentId;
  if (input.referencePaths !== undefined) {
    payload.referencePaths = input.referencePaths;
  }
  if (input.initImagePath !== undefined) {
    payload.initImagePath = input.initImagePath;
  }
  if (input.maskImage !== undefined) payload.maskImage = input.maskImage;
  if (input.loras !== undefined) payload.loras = input.loras;

  return invoke<Generation>("generate_image", { input: payload });
}

export async function unloadModel(): Promise<EngineStatus> {
  return invoke<EngineStatus>("unload_model");
}

/** Stops the in-flight generation. Returns false when none is running. */
export async function cancelGeneration(): Promise<boolean> {
  return invoke<boolean>("cancel_generation");
}

export const DEFAULT_IDLE_UNLOAD_MINUTES = 5;
export const IDLE_UNLOAD_MINUTE_OPTIONS = [1, 2, 5, 10, 15, 30, 60] as const;

export async function getEngineStatus(): Promise<EngineStatus> {
  return invoke<EngineStatus>("get_engine_status");
}

export async function getIdleUnloadMinutes(): Promise<number> {
  return invoke<number>("get_idle_unload_minutes");
}

export async function setIdleUnloadMinutes(minutes: number): Promise<number> {
  return invoke<number>("set_idle_unload_minutes", { minutes });
}

export function listenForGenerationProgress(
  listener: (event: GenerationProgressEvent) => void,
): Promise<UnlistenFn> {
  return listen<GenerationProgressEvent>("generation-progress", (event) => {
    listener(event.payload);
  });
}
