import type { ImageGenerationState } from "../hooks/useImageGeneration";
import { InlineError } from "./InlineError";

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function stageLabel(
  progress: Extract<ImageGenerationState, { status: "generating" }>["progress"],
): string {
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
  if (state.status === "idle") {
    return null;
  }

  if (state.status === "failed") {
    return <InlineError failure={state.failure} />;
  }

  const { progress } = state;
  const fraction =
    progress?.completed !== null &&
    progress?.completed !== undefined &&
    progress.total !== null &&
    progress.total > 0
      ? clamp(progress.completed / progress.total, 0, 1)
      : null;

  return (
    <div
      className="rounded-2xl border border-amber-200/70 bg-amber-50/70 px-3.5 py-3"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-medium text-amber-950">
          {stageLabel(progress)}
        </p>
        {fraction !== null && (
          <span className="shrink-0 text-[13px] tabular-nums text-amber-800">
            {Math.round(fraction * 100)}%
          </span>
        )}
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
  );
}
