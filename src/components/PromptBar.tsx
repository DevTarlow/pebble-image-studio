import {
  useEffect,
  useRef,
  useState,
} from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import type { ImageGenerationState } from "../hooks/useImageGeneration";
import type { QualityModelState } from "../hooks/useQualityModel";
import { formatBytes } from "../lib/format";
import {
  ASPECT_RATIOS,
  fileNameFromPath,
  isSupportedImagePath,
  type AspectRatioId,
  type LoraAttachment,
} from "../lib/studio";
import type { GenerationMode } from "../lib/workspace";
import { GenerationStatus } from "./GenerationStatus";
import { InlineError } from "./InlineError";

const IMAGE_FILTER = {
  name: "Images",
  extensions: ["png", "jpg", "jpeg", "webp"],
};
const LORA_FILTER = { name: "LoRA", extensions: ["safetensors"] };

function ReferenceChip({
  path,
  disabled,
  onRemove,
}: {
  path: string;
  disabled: boolean;
  onRemove: (path: string) => void;
}) {
  const [failed, setFailed] = useState(false);
  const name = fileNameFromPath(path);

  return (
    <div
      className="flex min-w-0 items-center gap-2 rounded-2xl border border-stone-200/80 bg-white/80 py-1.5 pl-1.5 pr-1.5 shadow-sm"
      title={path}
    >
      <span className="checkerboard flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-stone-200/80">
        {failed ? (
          <span className="text-[9px] font-semibold uppercase tracking-wide text-stone-400">
            IMG
          </span>
        ) : (
          <img
            src={convertFileSrc(path)}
            alt=""
            className="size-full object-cover"
            onError={() => setFailed(true)}
          />
        )}
      </span>
      <span className="max-w-28 truncate text-xs font-medium text-stone-700">
        {name}
      </span>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onRemove(path)}
        aria-label={`Remove reference ${name}`}
        className="flex size-6 shrink-0 items-center justify-center rounded-full text-stone-400 transition-colors hover:bg-stone-100 hover:text-stone-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:pointer-events-none disabled:opacity-40"
      >
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          aria-hidden="true"
          className="size-3"
        >
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </div>
  );
}

function QualityStrip({
  state,
  onRetry,
}: {
  state: QualityModelState;
  onRetry: () => void;
}) {
  if (state.status === "failed") {
    if (state.failure === null) {
      return null;
    }
    return <InlineError failure={state.failure} onRetry={onRetry} />;
  }

  if (state.status === "checking") {
    return (
      <div
        role="status"
        className="rounded-2xl border border-stone-200/80 bg-stone-50/80 px-3.5 py-3 text-xs text-stone-600"
      >
        Checking the High Quality model…
      </div>
    );
  }

  if (state.status !== "downloading") {
    return null;
  }

  const base = state.plan?.files.find((file) => file.role === "base") ?? null;
  const pending = state.plan?.files.find((file) => file.status !== "ready") ?? null;
  const deliverable =
    base !== null && base.status !== "ready" ? base : (pending ?? base);
  const activity = deliverable ? state.activity[deliverable.id] : undefined;
  const total = deliverable?.sizeBytes ?? 0;
  const done = activity?.downloadedBytes ?? deliverable?.availableBytes ?? 0;
  const percent = total > 0 ? Math.min(100, Math.max(0, (done / total) * 100)) : 0;

  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-2xl border border-stone-200/80 bg-stone-50/80 px-3.5 py-3"
    >
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-medium text-stone-700">
          Downloading the High Quality model
        </p>
        <span className="shrink-0 text-[11px] tabular-nums text-stone-500">
          {formatBytes(done)} / {formatBytes(total)}
        </span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-stone-200/80">
        <div
          className="h-full rounded-full bg-stone-700 transition-[width] duration-300"
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="mt-2 text-[11px] leading-4 text-stone-500">
        One-time download. You can use the app while it finishes.
      </p>
    </div>
  );
}

export function PromptBar({
  prompt,
  onPromptChange,
  references,
  maxReferences,
  referenceNotice,
  onAddReferences,
  onRemoveReference,
  loras,
  onLorasChange,
  lorasDisabled,
  mode,
  onModeChange,
  qualityState,
  qualityManaged,
  onRetryQuality,
  aspectRatio,
  onAspectRatioChange,
  isRgba,
  onTransparentChange,
  generationState,
  canGenerate,
  onGenerate,
}: {
  prompt: string;
  onPromptChange: (value: string) => void;
  references: string[];
  maxReferences: number;
  referenceNotice: string | null;
  onAddReferences: (paths: string[]) => void;
  onRemoveReference: (path: string) => void;
  loras: LoraAttachment[];
  onLorasChange: (loras: LoraAttachment[]) => void;
  lorasDisabled: boolean;
  mode: GenerationMode;
  onModeChange: (mode: GenerationMode) => void;
  qualityState: QualityModelState;
  qualityManaged: boolean;
  onRetryQuality: () => void;
  aspectRatio: AspectRatioId;
  onAspectRatioChange: (ratio: AspectRatioId) => void;
  isRgba: boolean;
  onTransparentChange: (value: boolean) => void;
  generationState: ImageGenerationState;
  canGenerate: boolean;
  onGenerate: () => void;
}) {
  const [loraOpen, setLoraOpen] = useState(false);
  const [loraError, setLoraError] = useState<string | null>(null);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const loraContainer = useRef<HTMLDivElement>(null);

  const generating = generationState.status === "generating";
  const atCap = references.length >= maxReferences;
  const qualityPending =
    qualityManaged && mode === "quality" && qualityState.status !== "ready";
  const qualityWorking =
    qualityManaged &&
    (qualityState.status === "checking" ||
      qualityState.status === "downloading");

  const addReferencesRef = useRef(onAddReferences);
  addReferencesRef.current = onAddReferences;
  const blockedRef = useRef(generating);
  blockedRef.current = generating;

  useEffect(() => {
    if (lorasDisabled) {
      setLoraOpen(false);
    }
  }, [lorasDisabled]);

  useEffect(() => {
    if (!loraOpen) {
      return;
    }

    function onPointerDown(event: PointerEvent) {
      if (
        loraContainer.current !== null &&
        !loraContainer.current.contains(event.target as Node)
      ) {
        setLoraOpen(false);
      }
    }

    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [loraOpen]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter") {
          setDragActive(
            !blockedRef.current &&
              payload.paths.some((path) => isSupportedImagePath(path)),
          );
          return;
        }
        if (payload.type === "leave") {
          setDragActive(false);
          return;
        }
        if (payload.type === "drop") {
          setDragActive(false);
          if (blockedRef.current) {
            return;
          }
          const images = payload.paths.filter((path) =>
            isSupportedImagePath(path),
          );
          if (images.length > 0) {
            addReferencesRef.current(images);
          }
        }
      })
      .then((dispose) => {
        if (cancelled) {
          dispose();
        } else {
          unlisten = dispose;
        }
      })
      .catch(() => {
        // Drag and drop is a convenience; clicking + Ref still works.
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  async function pickReferences() {
    setPickerError(null);
    try {
      const selection = await openDialog({
        multiple: true,
        filters: [IMAGE_FILTER],
      });
      if (selection === null) {
        return;
      }
      onAddReferences(Array.isArray(selection) ? selection : [selection]);
    } catch {
      setPickerError("The image picker couldn't be opened. Try again.");
    }
  }

  async function pickLoras() {
    setLoraError(null);
    try {
      const selection = await openDialog({
        multiple: true,
        filters: [LORA_FILTER],
      });
      if (selection === null) {
        return;
      }
      const paths = Array.isArray(selection) ? selection : [selection];
      const byPath = new Map(loras.map((lora) => [lora.path, lora]));
      for (const path of paths) {
        if (!byPath.has(path)) {
          byPath.set(path, { path, weight: 1 });
        }
      }
      onLorasChange([...byPath.values()]);
    } catch {
      setLoraError("The LoRA picker couldn't be opened. Try again.");
    }
  }

  function setLoraWeight(path: string, weight: number) {
    onLorasChange(
      loras.map((lora) =>
        lora.path === path ? { ...lora, weight } : lora,
      ),
    );
  }

  function removeLora(path: string) {
    onLorasChange(loras.filter((lora) => lora.path !== path));
  }

  const generateDisabled =
    generating || !canGenerate || qualityPending;
  const generateLabel = generating
    ? "Generating…"
    : qualityPending
      ? qualityState.status === "failed"
        ? "High Quality unavailable"
        : "Preparing High Quality…"
      : "Generate";

  return (
    <footer className="relative z-20 shrink-0 border-t border-stone-200/70 bg-gradient-to-t from-[#ede5d6] via-[#f4eee2] to-[#f6f1e7] px-3 pb-4 pt-3 sm:px-5 sm:pb-5">
      <div className="mx-auto w-full max-w-6xl">
        <div
          className={`relative rounded-[28px] border bg-[#fffdf9]/95 p-3 shadow-[0_18px_50px_-28px_rgba(74,58,38,0.55)] backdrop-blur sm:p-4 ${
            dragActive
              ? "border-amber-500 ring-2 ring-amber-400/40"
              : "border-white/80"
          }`}
        >
          {dragActive && (
            <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-[28px] border border-amber-500/60 bg-amber-50/95 text-sm font-medium text-amber-900">
              Drop images to add references
            </div>
          )}

          <div className="flex flex-col gap-3">
            {qualityManaged &&
              mode === "quality" &&
              qualityState.status !== "ready" &&
              qualityState.status !== "idle" && (
                <QualityStrip
                  state={qualityState}
                  onRetry={onRetryQuality}
                />
              )}
            <GenerationStatus state={generationState} />

            <div className="flex flex-wrap items-center gap-2">
              {references.map((path) => (
                <ReferenceChip
                  key={path}
                  path={path}
                  disabled={generating}
                  onRemove={onRemoveReference}
                />
              ))}
              <div className="group relative">
                <button
                  type="button"
                  disabled={generating || atCap}
                  onClick={() => void pickReferences()}
                  aria-describedby={atCap ? "reference-cap-help" : undefined}
                  className="inline-flex h-10 items-center gap-1.5 rounded-2xl border border-dashed border-stone-300 bg-white/50 px-3.5 text-xs font-medium text-stone-600 transition-colors hover:border-amber-600 hover:bg-white hover:text-stone-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span aria-hidden="true" className="text-sm leading-none">
                    +
                  </span>
                  Ref
                </button>
                {atCap && (
                  <span
                    id="reference-cap-help"
                    role="tooltip"
                    className="pointer-events-none absolute bottom-full left-0 z-40 mb-2 w-64 rounded-2xl bg-stone-900 px-3 py-2 text-[11px] leading-4 text-stone-100 opacity-0 shadow-xl transition-opacity group-hover:opacity-100"
                  >
                    This setup supports up to {maxReferences} reference images.
                    Remove one before adding another.
                  </span>
                )}
              </div>
              {references.length > 0 && (
                <span className="text-[11px] tabular-nums text-stone-400">
                  {references.length} / {maxReferences} references
                </span>
              )}
            </div>

            {referenceNotice !== null && (
              <p
                role="status"
                className="text-[11px] leading-4 text-amber-800"
              >
                {referenceNotice}
              </p>
            )}
            {pickerError !== null && (
              <p role="alert" className="text-[11px] leading-4 text-red-700">
                {pickerError}
              </p>
            )}

            <textarea
              value={prompt}
              onChange={(event) => onPromptChange(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  (event.metaKey || event.ctrlKey) &&
                  !generateDisabled
                ) {
                  event.preventDefault();
                  onGenerate();
                }
              }}
              disabled={generating}
              rows={2}
              aria-label="Image prompt"
              placeholder="Describe the image you want to make…"
              className="min-h-[64px] w-full resize-none rounded-2xl border border-stone-200/80 bg-white/70 px-3.5 py-3 text-sm leading-6 text-stone-900 placeholder:text-stone-400 focus:border-amber-500/70 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500/15 disabled:opacity-60"
            />

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Aspect ratio"
                value={aspectRatio}
                disabled={generating}
                onChange={(event) =>
                  onAspectRatioChange(event.target.value as AspectRatioId)
                }
                className="h-9 rounded-full border border-stone-300/80 bg-white/70 px-3 text-xs font-medium text-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
              >
                {ASPECT_RATIOS.map((ratio) => (
                  <option key={ratio.id} value={ratio.id}>
                    {ratio.label} · {ratio.name}
                  </option>
                ))}
              </select>

              <div
                className="flex h-9 items-center rounded-full border border-stone-300/80 bg-stone-100/70 p-0.5"
                role="group"
                aria-label="Generation quality"
              >
                <button
                  type="button"
                  disabled={generating}
                  aria-pressed={mode === "turbo"}
                  onClick={() => onModeChange("turbo")}
                  className={`h-8 rounded-full px-3.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50 ${
                    mode === "turbo"
                      ? "bg-white text-stone-900 shadow-sm"
                      : "text-stone-500 hover:text-stone-800"
                  }`}
                >
                  Fast
                </button>
                <button
                  type="button"
                  disabled={generating}
                  aria-pressed={mode === "quality"}
                  onClick={() => onModeChange("quality")}
                  title={
                    qualityManaged
                      ? "Uses the base model for finer detail. It downloads once on first use."
                      : "Uses the longer sampling schedule for extra detail."
                  }
                  className={`relative h-8 rounded-full px-3.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50 ${
                    mode === "quality"
                      ? "bg-white text-stone-900 shadow-sm"
                      : "text-stone-500 hover:text-stone-800"
                  }`}
                >
                  High Quality
                  {qualityManaged && qualityWorking && (
                    <span
                      aria-label="High Quality model preparing"
                      className="absolute -right-0.5 -top-0.5 size-2 animate-pulse rounded-full bg-amber-500 motion-reduce:animate-none"
                    />
                  )}
                  {qualityManaged && qualityState.status === "failed" && (
                    <span
                      aria-label="High Quality model download failed"
                      className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-red-500"
                    />
                  )}
                </button>
              </div>

              <button
                type="button"
                disabled={generating}
                aria-pressed={isRgba}
                onClick={() => onTransparentChange(!isRgba)}
                title="Generate a PNG with a transparent background."
                className={`inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50 ${
                  isRgba
                    ? "border-amber-400/80 bg-amber-50 text-amber-950"
                    : "border-stone-300/80 bg-white/70 text-stone-600 hover:border-stone-400 hover:text-stone-900"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="checkerboard size-3.5 rounded-[4px] border border-stone-300/80"
                />
                Transparent
              </button>

              <div className="relative" ref={loraContainer}>
                <button
                  type="button"
                  disabled={generating || lorasDisabled}
                  aria-expanded={loraOpen}
                  onClick={() => setLoraOpen((current) => !current)}
                  title={
                    lorasDisabled
                      ? "LoRA attachments are available with the built-in engine."
                      : undefined
                  }
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-stone-300/80 bg-white/70 px-3.5 text-xs font-medium text-stone-600 transition-colors hover:border-stone-400 hover:text-stone-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  + LoRA
                  {loras.length > 0 && (
                    <span className="rounded-full bg-stone-900 px-1.5 py-0.5 text-[10px] leading-none text-white">
                      {loras.length}
                    </span>
                  )}
                </button>

                {loraOpen && (
                  <div className="absolute bottom-full left-0 z-40 mb-3 w-80 rounded-3xl border border-stone-200 bg-[#fffdf9] p-4 shadow-[0_20px_50px_-20px_rgba(65,50,30,0.4)]">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium text-stone-900">
                          LoRAs
                        </p>
                        <p className="mt-0.5 text-[11px] leading-4 text-stone-500">
                          Attach .safetensors files to this generation.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setLoraOpen(false)}
                        className="rounded-full px-2 py-1 text-[11px] font-medium text-stone-500 hover:text-stone-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                      >
                        Done
                      </button>
                    </div>

                    <div className="mt-3 max-h-64 space-y-2 overflow-y-auto">
                      {loras.length === 0 ? (
                        <p className="rounded-2xl border border-dashed border-stone-300 bg-white/50 px-3 py-4 text-center text-[11px] leading-4 text-stone-500">
                          No LoRAs attached yet.
                        </p>
                      ) : (
                        loras.map((lora) => (
                          <div
                            key={lora.path}
                            className="rounded-2xl border border-stone-200/80 bg-white/65 p-3"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className="min-w-0 truncate text-xs font-medium text-stone-700"
                                title={lora.path}
                              >
                                {fileNameFromPath(lora.path)}
                              </span>
                              <button
                                type="button"
                                onClick={() => removeLora(lora.path)}
                                aria-label={`Remove LoRA ${fileNameFromPath(lora.path)}`}
                                className="shrink-0 rounded-full px-2 py-0.5 text-[11px] text-stone-400 hover:bg-stone-100 hover:text-stone-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                              >
                                Remove
                              </button>
                            </div>
                            <div className="mt-2 flex items-center gap-2">
                              <input
                                type="range"
                                min={-2}
                                max={2}
                                step={0.05}
                                value={lora.weight}
                                aria-label={`${fileNameFromPath(lora.path)} weight`}
                                onChange={(event) =>
                                  setLoraWeight(
                                    lora.path,
                                    Number(event.target.value),
                                  )
                                }
                                className="min-w-0 flex-1 accent-amber-700"
                              />
                              <span className="w-10 text-right text-[11px] tabular-nums text-stone-500">
                                {lora.weight.toFixed(2)}
                              </span>
                            </div>
                          </div>
                        ))
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => void pickLoras()}
                      className="mt-3 inline-flex w-full items-center justify-center rounded-full border border-stone-300 bg-white/70 px-3 py-2 text-xs font-medium text-stone-700 transition-colors hover:border-stone-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                    >
                      Add LoRA file
                    </button>
                    {loraError !== null && (
                      <p role="alert" className="mt-2 text-[11px] text-red-700">
                        {loraError}
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div className="ml-auto flex items-center gap-3">
                <button
                  type="button"
                  disabled={generateDisabled}
                  onClick={onGenerate}
                  title={
                    qualityPending
                      ? "The High Quality model is still being prepared."
                      : "Generate an image (Ctrl or Cmd + Enter)"
                  }
                  className="inline-flex h-10 min-w-32 items-center justify-center rounded-full bg-stone-900 px-5 text-sm font-medium text-stone-50 transition-colors hover:bg-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-2 focus-visible:ring-offset-[#fffdf9] disabled:cursor-not-allowed disabled:bg-stone-400"
                >
                  {generateLabel}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
