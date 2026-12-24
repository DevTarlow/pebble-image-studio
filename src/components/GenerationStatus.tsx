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

interface StagePresentation {
  themeClass: string;
  stepTag: string;
  title: string;
  description: string;
}

function describeStage(
  progress: Extract<ImageGenerationState, { status: "generating" }>["progress"],
  stopping: boolean,
): StagePresentation {
  if (stopping) {
    return {
      themeClass: "gen-step-stopping",
      stepTag: "Cancelling",
      title: "Stopping generation…",
      description: "Asking the engine to stop cleanly and free up for your next prompt.",
    };
  }
  if (progress === null || progress.stage === "starting") {
    return {
      themeClass: "gen-step-starting",
      stepTag: "Step 1 of 4",
      title: "Waking up the engine…",
      description: "Loading the image model into memory. The first run takes a little longer.",
    };
  }

  const detail = progress.detail?.toLowerCase() ?? "";
  switch (progress.stage) {
    case "queued":
      return {
        themeClass: "gen-step-queued",
        stepTag: "Waiting",
        title: "Getting ready…",
        description: "Your request is in line and will start in just a moment.",
      };
    case "conditioning":
      if (detail.includes("image") || detail.includes("ref")) {
        return {
          themeClass: "gen-step-conditioning",
          stepTag: "Step 2 of 4",
          title: "Studying your reference image…",
          description: "Looking at the colors, layout, and subject so the result fits naturally.",
        };
      }
      return {
        themeClass: "gen-step-conditioning",
        stepTag: "Step 2 of 4",
        title: "Understanding your prompt…",
        description: "Translating your description into visual instructions for the model.",
      };
    case "sampling": {
      const completed = progress.completed;
      const total = progress.total;
      let description = "Refining rough shapes and colors into your finished picture.";
      if (completed !== null && total !== null && total > 0) {
        const ratio = completed / total;
        if (ratio <= 0.25) {
          description = "Sketching out the main layout, subjects, and overall colors.";
        } else if (ratio <= 0.7) {
          description = "Shaping faces, textures, lighting, and background depth.";
        } else {
          description = "Sharpening fine details and adding finishing touches.";
        }
      }
      return {
        themeClass: "gen-step-sampling",
        stepTag: "Step 3 of 4",
        title:
          completed !== null && total !== null
            ? `Painting your image · step ${completed} of ${total}`
            : "Painting your image…",
        description,
      };
    }
    case "vae_decode":
      return {
        themeClass: "gen-step-decoding",
        stepTag: "Step 4 of 4",
        title: "Developing the full-resolution picture…",
        description: "Turning the model's draft into crisp, detailed pixels.",
      };
    case "encoding":
      return {
        themeClass: "gen-step-encoding",
        stepTag: "Finishing",
        title: "Saving your PNG…",
        description: "Writing the finished image and its details to your workspace folder.",
      };
    default: {
      const friendly = progress.stage.replaceAll("_", " ");
      return {
        themeClass: "gen-step-sampling",
        stepTag: "Working",
        title:
          detail.length > 0 ? `${friendly} · ${progress.detail}` : friendly,
        description: "Working on your image in the background.",
      };
    }
  }
}

export function GenerationStatus({ state }: { state: ImageGenerationState }) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoaded, setPreviewLoaded] = useState(false);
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

  useEffect(() => {
    if (previewUrl === null) {
      setPreviewLoaded(false);
    }
  }, [previewUrl]);

  if (state.status === "idle") {
    return null;
  }

  if (state.status === "failed") {
    return <InlineError failure={state.failure} />;
  }

  const { progress, stopping } = state;
  const stage = describeStage(progress, stopping);
  const hasDeterminate =
    !stopping &&
    progress?.completed !== null &&
    progress?.completed !== undefined &&
    progress.total !== null &&
    progress.total > 0;
  const completedValue = hasDeterminate
    ? clamp(progress.completed!, 0, progress.total!)
    : undefined;
  const totalMax = hasDeterminate ? progress.total! : undefined;
  const percent =
    hasDeterminate && completedValue !== undefined && totalMax !== undefined
      ? Math.round((completedValue / totalMax) * 100)
      : null;

  return (
    <div
      className={`${stage.themeClass} surface-enter flex items-center gap-3.5 rounded-2xl border px-3.5 py-3 transition-colors duration-300`}
      style={{
        backgroundColor: "var(--step-bg)",
        borderColor: "var(--step-border)",
      }}
      role="status"
      aria-live="polite"
    >
      {previewUrl !== null && (
        <img
          src={previewUrl}
          alt="Live generation preview"
          data-loaded={previewLoaded}
          onLoad={() => setPreviewLoaded(true)}
          className="img-fade size-14 shrink-0 rounded-xl border bg-white object-cover shadow-xs"
          style={{ borderColor: "var(--step-border)" }}
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold tracking-wide"
              style={{
                backgroundColor: "var(--step-badge-bg)",
                color: "var(--step-title)",
              }}
            >
              {stage.stepTag}
            </span>
            <p
              className="truncate text-xs font-semibold"
              style={{ color: "var(--step-title)" }}
            >
              {stage.title}
            </p>
          </div>
          <span
            className="flex shrink-0 items-center gap-2 text-xs tabular-nums"
            style={{ color: "var(--step-text)" }}
          >
            {elapsedSeconds > 0 && <span>{formatElapsed(elapsedSeconds)}</span>}
            {percent !== null && <span className="font-medium">{percent}%</span>}
          </span>
        </div>
        <p
          className="mt-1 text-xs leading-4"
          style={{ color: "var(--step-text)" }}
        >
          {stage.description}
        </p>
        <div className="mt-2">
          <progress
            className="generation-progress"
            aria-label={stage.title}
            value={completedValue}
            max={totalMax}
          />
        </div>
      </div>
    </div>
  );
}
