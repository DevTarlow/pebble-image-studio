import { useEffect, useState } from "react";

import type { ImageGenerationState } from "../hooks/useImageGeneration";
import { InlineError } from "./InlineError";

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function stageLabel(
  progress: Extract<ImageGenerationState, { status: "generating" }>["progress"],
  stopping: boolean,
): string {
  if (stopping) {
    return "Stopping generation…";
  }
  if (progress === null) {
    return "Starting the studio engine…";
  }

  const detail = progress.detail?.toLowerCase() ?? "";
  switch (progress.stage) {
    case "starting":
      return "Starting the studio engine…";
    case "queued":
      return "Waiting for the engine…";
    case "conditioning":
      if (detail.includes("image") || detail.includes("ref")) {
        return "Reading the reference images…";
      }
      return "Reading the prompt…";
    case "sampling":
      if (progress.completed !== null && progress.total !== null) {
        return `Generating image · step ${progress.completed} of ${progress.total}`;
      }
      return "Generating image…";
    case "vae_decode":
      return "Decoding the image…";
    case "encoding":
      return "Saving the image…";
    default:
      return detail.length > 0
        ? `${progress.stage.replaceAll("_", " ")} · ${progress.detail}`
        : progress.stage.replaceAll("_", " ");
  }
}

export function GenerationStatus({ state }: { state: ImageGenerationState }) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const generating = state.status === "generating";
  const latestPreview =
    state.status === "generating" ? (state.progress?.previewDataUrl ?? null) : null;

  useEffect(() => {
    if (!generating) {
      setElapsedSeconds(0);
      setPreviewUrl(null);
      return;
    }
    const startedAt = Date.now();
    setElapsedSeconds(0);
    setPreviewUrl(null);
    const id = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [generating]);

  useEffect(() => {
    if (latestPreview !== null) {
      setPreviewUrl(latestPreview);
    }
  }, [latestPreview]);

  if (state.status === "idle") {
    return null;
  }

  if (state.status === "failed") {
    return <InlineError failure={state.failure} />;
  }

  const { progress, stopping } = state;
  const fraction =
    !stopping &&
    progress?.completed !== null &&
    progress?.completed !== undefined &&
    progress.total !== null &&
    progress.total > 0
      ? clamp(progress.completed / progress.total, 0, 1)
      : null;

  return (
    <div
      className="flex items-center gap-3 rounded-2xl border border-amber-200/70 bg-amber-50/70 px-3.5 py-3"
      role="status"
      aria-live="polite"
    >
      {previewUrl !== null && (
        <img
          src={previewUrl}
          alt="Live generation preview"
          className="size-12 shrink-0 rounded-xl border border-amber-200/80 bg-white object-cover shadow-xs"
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs font-medium text-amber-950">
            {stageLabel(progress, stopping)}
          </p>
          <span className="flex shrink-0 items-center gap-2 text-xs tabular-nums text-amber-800">
            {elapsedSeconds > 0 && <span>{formatElapsed(elapsedSeconds)}</span>}
            {fraction !== null && <span>{Math.round(fraction * 100)}%</span>}
          </span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-amber-900/10">
          {fraction !== null ? (
            <div
              className="h-full rounded-full bg-amber-600 transition-[width] duration-300"
              style={{ width: `${fraction * 100}%` }}
            />
          ) : (
            <div className="h-full w-1/3 animate-pulse rounded-full bg-amber-500/80 motion-reduce:animate-none" />
          )}
        </div>
      </div>
    </div>
  );
}
