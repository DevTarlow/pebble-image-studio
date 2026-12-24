import {
  useEffect,
  useRef,
  useState,
} from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import type { ImageGenerationState } from "../hooks/useImageGeneration";
import { usePresence } from "../hooks/usePresence";
import {
  ASPECT_RATIOS,
  fileNameFromPath,
  isSupportedImagePath,
  type AspectRatioId,
  type LoraAttachment,
} from "../lib/studio";
import {
  deleteLora,
  listLoras,
  saveLora,
  savePastedReference,
  type SavedLora,
} from "../lib/workspace";
import type { RecentPromptEntry } from "../lib/promptHelpers";
import { GenerationStatus } from "./GenerationStatus";
import { PromptHelpersPopover } from "./PromptHelpersPopover";

const IMAGE_FILTER = {
  name: "Images",
  extensions: ["png", "jpg", "jpeg", "webp"],
};
const LORA_FILTER = { name: "LoRA", extensions: ["safetensors"] };

function ReferenceChip({
  path,
  disabled,
  onRemove,
  onMatchAspect,
}: {
  path: string;
  disabled: boolean;
  onRemove: (path: string) => void;
  onMatchAspect?: (width: number, height: number) => void;
}) {
  const [failed, setFailed] = useState(false);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const name = fileNameFromPath(path);

  return (
    <div
      className="surface-enter flex min-w-0 items-center gap-2 rounded-2xl border border-slate-200/80 bg-white/80 py-1.5 pl-1.5 pr-1.5 shadow-sm"
      title={path}
    >
      <span className="checkerboard flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200/80">
        {failed ? (
          <span className="text-[13px] font-semibold uppercase tracking-wide text-slate-400">
            IMG
          </span>
        ) : (
          <img
            src={convertFileSrc(path)}
            alt=""
            className="size-full object-cover"
            onLoad={(event) => {
              const img = event.currentTarget;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setDims({ w: img.naturalWidth, h: img.naturalHeight });
              }
            }}
            onError={() => setFailed(true)}
          />
        )}
      </span>
      <span className="max-w-28 truncate text-xs font-medium text-slate-700">
        {name}
      </span>
      {dims !== null && onMatchAspect !== undefined && !disabled && (
        <button
          type="button"
          onClick={() => onMatchAspect(dims.w, dims.h)}
          title={`Match closest aspect ratio to ${dims.w}×${dims.h}`}
          className="shrink-0 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600 transition-colors hover:border-amber-400 hover:bg-amber-50 hover:text-amber-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
        >
          Match ratio
        </button>
      )}
      <button
        type="button"
        disabled={disabled}
        onClick={() => onRemove(path)}
        aria-label={`Remove reference ${name}`}
        className="flex size-6 shrink-0 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:pointer-events-none disabled:opacity-40"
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

export function PromptBar({
  open,
  onOpenChange,
  focusTick,
  activeBinName,
  prompt,
  onPromptChange,
  recentPrompts,
  references,
  maxReferences,
  referenceNotice,
  onAddReferences,
  onRemoveReference,
  loras,
  onLorasChange,
  lorasDisabled,
  aspectRatio,
  onAspectRatioChange,
  isRgba,
  onTransparentChange,
  seedInput,
  onSeedInputChange,
  variationCount,
  onVariationCountChange,
  batchProgress,
  generationState,
  canGenerate,
  onGenerate,
  onStop,
}: {
  open: boolean;
  onOpenChange: (next: boolean, focusPrompt?: boolean) => void;
  focusTick: number;
  activeBinName: string | null;
  prompt: string;
  onPromptChange: (value: string) => void;
  recentPrompts: readonly RecentPromptEntry[];
  references: string[];
  maxReferences: number;
  referenceNotice: string | null;
  onAddReferences: (paths: string[]) => void;
  onRemoveReference: (path: string) => void;
  loras: LoraAttachment[];
  onLorasChange: (loras: LoraAttachment[]) => void;
  lorasDisabled: boolean;
  aspectRatio: AspectRatioId;
  onAspectRatioChange: (ratio: AspectRatioId) => void;
  isRgba: boolean;
  onTransparentChange: (value: boolean) => void;
  seedInput: string;
  onSeedInputChange: (value: string) => void;
  variationCount: 1 | 2 | 4;
  onVariationCountChange: (value: 1 | 2 | 4) => void;
  batchProgress: { current: number; total: number } | null;
  generationState: ImageGenerationState;
  canGenerate: boolean;
  onGenerate: () => void;
  onStop: () => void;
}) {
  const [loraOpen, setLoraOpen] = useState(false);
  const [loraError, setLoraError] = useState<string | null>(null);
  const [savedLoras, setSavedLoras] = useState<SavedLora[]>([]);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [footerOverflowVisible, setFooterOverflowVisible] = useState(open);
  const loraPresence = usePresence<HTMLDivElement>(loraOpen, 220);
  const loraContainer = useRef<HTMLDivElement>(null);
  const loraTrigger = useRef<HTMLButtonElement>(null);
  const promptInput = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) {
      setFooterOverflowVisible(false);
      setLoraOpen(false);
      return;
    }
    // Wait until the expand transition finishes before allowing upward popovers
    // to overflow outside the footer wrapper.
    const timer = window.setTimeout(() => {
      setFooterOverflowVisible(true);
    }, 260);
    return () => window.clearTimeout(timer);
  }, [open]);

  const generating = generationState.status === "generating";
  const stopping = generating && generationState.stopping;

  useEffect(() => {
    // Stay expanded while a generation runs (the Stop button lives here)
    // and when one fails, so the error is visible.
    if (generationState.status !== "idle") {
      onOpenChange(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generationState.status]);

  useEffect(() => {
    if (open && focusTick > 0) {
      window.requestAnimationFrame(() => {
        promptInput.current?.focus();
      });
    }
  }, [open, focusTick]);

  useEffect(() => {
    const element = promptInput.current;
    if (element === null) {
      return;
    }
    element.style.height = "auto";
    element.style.height = `${Math.min(160, Math.max(64, element.scrollHeight))}px`;
  }, [prompt, open]);

  const atCap = references.length >= maxReferences;

  const addReferencesRef = useRef(onAddReferences);
  addReferencesRef.current = onAddReferences;
  const blockedRef = useRef(generating);
  blockedRef.current = generating;
  const openChangeRef = useRef(onOpenChange);
  openChangeRef.current = onOpenChange;

  useEffect(() => {
    if (lorasDisabled) {
      setLoraOpen(false);
    }
  }, [lorasDisabled]);

  useEffect(() => {
    if (!loraOpen) {
      return;
    }

    let alive = true;
    void listLoras()
      .then((rows) => {
        if (alive) {
          setSavedLoras(rows);
        }
      })
      .catch(() => {
        // Library listing is optional; picking files still works.
      });

    function onPointerDown(event: PointerEvent) {
      if (
        loraContainer.current !== null &&
        !loraContainer.current.contains(event.target as Node)
      ) {
        setLoraOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setLoraOpen(false);
        loraTrigger.current?.focus();
      }
    }

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      alive = false;
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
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
            openChangeRef.current(true);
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
        try {
          const saved = await saveLora(fileNameFromPath(path), path, 1);
          setSavedLoras((current) => [
            ...current.filter((item) => item.id !== saved.id),
            saved,
          ]);
        } catch {
          // Saving to the library is best-effort; attachment still works.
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

  function attachSavedLora(saved: SavedLora) {
    if (loras.some((lora) => lora.path === saved.path)) {
      return;
    }
    onLorasChange([...loras, { path: saved.path, weight: saved.defaultWeight }]);
  }

  async function removeSavedLora(id: number) {
    try {
      await deleteLora(id);
      setSavedLoras((current) => current.filter((item) => item.id !== id));
    } catch {
      setLoraError("Could not remove that saved LoRA.");
    }
  }

  function matchReferenceAspect(width: number, height: number) {
    if (width <= 0 || height <= 0) {
      return;
    }
    const target = width / height;
    let best: (typeof ASPECT_RATIOS)[number] = ASPECT_RATIOS[0];
    let bestDiff = Infinity;
    for (const ratio of ASPECT_RATIOS) {
      const diff = Math.abs(Math.log(ratio.width / ratio.height / target));
      if (diff < bestDiff) {
        bestDiff = diff;
        best = ratio;
      }
    }
    onAspectRatioChange(best.id);
  }

  async function handlePaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    if (generating || atCap) {
      return;
    }
    const items = Array.from(event.clipboardData.items);
    const imageItem = items.find((item) => item.type.startsWith("image/"));
    if (imageItem === undefined) {
      return;
    }
    const file = imageItem.getAsFile();
    if (file === null) {
      return;
    }
    event.preventDefault();
    setPickerError(null);
    try {
      const buffer = new Uint8Array(await file.arrayBuffer());
      const path = await savePastedReference(Array.from(buffer));
      onAddReferences([path]);
    } catch {
      setPickerError("Could not paste that image as a reference.");
    }
  }

  const generateDisabled = generating || !canGenerate;
  const generateLabel =
    generating && batchProgress !== null
      ? `Generating ${batchProgress.current}/${batchProgress.total}…`
      : generating
        ? "Generating…"
        : variationCount > 1
          ? `Generate ${variationCount}`
          : "Generate";

  const attachmentCount = references.length + loras.length;

  return (
    <>
      {dragActive && !open && (
        <div className="surface-enter pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-canvas/85 p-6">
          <div className="rounded-[28px] border border-dashed border-amber-500 bg-amber-50/95 px-8 py-6 text-sm font-medium text-amber-950 shadow-lg">
            Drop image to add as reference
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => onOpenChange(true, true)}
        aria-expanded={open}
        aria-controls="prompt-bar-panel"
        aria-label="Open prompt bar"
        aria-hidden={open || undefined}
        tabIndex={open ? -1 : 0}
        data-visible={!open}
        title="Write a prompt (Ctrl+K or /)"
        className="prompt-fab btn-press fixed bottom-4 left-4 z-20 flex size-12 items-center justify-center rounded-full border border-slate-300/80 bg-white/95 text-slate-700 shadow-[0_10px_30px_-12px_rgba(62,51,38,0.5)] hover:border-amber-500 hover:text-slate-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 sm:bottom-5 sm:left-6"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="size-5"
        >
          <path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          <path d="M8 9h.01M12 9h.01M16 9h.01" />
        </svg>
        {attachmentCount > 0 && (
          <span className="surface-enter absolute -right-1 -top-1 flex size-5 items-center justify-center rounded-full bg-amber-600 text-[10px] font-semibold text-white">
            {attachmentCount}
          </span>
        )}
      </button>

      <footer
        data-open={open}
        data-slide="down"
        aria-hidden={!open || undefined}
        inert={!open || undefined}
        onTransitionEnd={(event) => {
          if (
            open &&
            event.target === event.currentTarget &&
            event.propertyName === "grid-template-rows"
          ) {
            setFooterOverflowVisible(true);
          }
        }}
        className={`collapsible-panel relative z-20 shrink-0 transition-[border-color] duration-200 ${
          open ? "border-t border-slate-200/70" : "border-t border-transparent"
        }`}
      >
        <div
          className={`collapsible-panel-inner ${
            open && footerOverflowVisible ? "!overflow-visible" : ""
          }`}
        >
          <div className="collapsible-panel-content bg-gradient-to-t from-prompt-from via-prompt-via to-canvas px-3 pb-4 pt-3 sm:px-5 sm:pb-5">
            <div className="mx-auto w-full max-w-6xl">
              <div
                id="prompt-bar-panel"
                className={`relative rounded-[28px] border bg-raised p-3 shadow-[0_18px_50px_-28px_rgba(74,58,38,0.55)] transition-[border-color,box-shadow] duration-150 sm:p-4 ${
                  dragActive
                    ? "border-amber-500 ring-2 ring-amber-400/40"
                    : "border-white/80"
                }`}
              >
                {dragActive && (
                  <div className="surface-enter pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-[28px] border border-amber-500/60 bg-amber-50/95 text-sm font-medium text-amber-900">
                    Drop images to add references
                  </div>
                )}

          <div className="flex flex-col gap-3">
            <GenerationStatus state={generationState} />

            {references.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {references.map((path) => (
                  <ReferenceChip
                    key={path}
                    path={path}
                    disabled={generating}
                    onRemove={onRemoveReference}
                    onMatchAspect={matchReferenceAspect}
                  />
                ))}
                {atCap && (
                  <span
                    id="reference-cap-help"
                    className="text-xs tabular-nums text-slate-500"
                  >
                    {references.length} / {maxReferences} — remove to swap
                  </span>
                )}
              </div>
            )}

            {referenceNotice !== null && (
              <p
                role="status"
                className="text-[13px] leading-4 text-amber-800"
              >
                {referenceNotice}
              </p>
            )}
            {pickerError !== null && (
              <p role="alert" className="text-[13px] leading-4 text-red-700">
                {pickerError}
              </p>
            )}

            <div className="group relative">
              <textarea
                ref={promptInput}
                value={prompt}
                onChange={(event) => onPromptChange(event.target.value)}
                onPaste={(event) => void handlePaste(event)}
                onKeyDown={(event) => {
                  // Enter generates; Shift+Enter inserts a newline.
                  // Ignore Enter while an IME composition is active.
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing &&
                    !generateDisabled
                  ) {
                    event.preventDefault();
                    onGenerate();
                  }
                }}
                rows={2}
                aria-label="Image prompt"
                placeholder={
                  generating
                    ? "Draft your next prompt while this image generates…"
                    : "Describe the image you want to make…"
                }
                className="min-h-[64px] max-h-40 w-full resize-none overflow-y-auto rounded-2xl border border-slate-200/80 bg-white/70 px-3.5 py-3 pr-16 text-sm leading-6 text-slate-900 placeholder:text-slate-400 focus:border-amber-500/70 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500/15"
              />
              {prompt.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onPromptChange("");
                    promptInput.current?.focus();
                  }}
                  className="absolute right-2.5 top-2.5 rounded-full bg-white/95 px-2 py-0.5 text-xs font-medium text-slate-500 shadow-xs opacity-0 transition-opacity hover:text-slate-900 focus:outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-amber-600 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
                >
                  Clear
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                disabled={generating}
                aria-expanded={open}
                aria-controls="prompt-bar-panel"
                aria-label="Collapse prompt bar"
                title="Collapse prompt bar"
                className="btn-press group flex size-9 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="size-4 transition-transform duration-150 motion-safe:group-hover:translate-y-0.5 motion-reduce:transition-none"
                >
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
              <select
                aria-label="Aspect ratio"
                value={aspectRatio}
                disabled={generating}
                onChange={(event) =>
                  onAspectRatioChange(event.target.value as AspectRatioId)
                }
                className="h-9 rounded-full border border-slate-300/80 bg-white/70 px-3 text-xs font-medium text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
              >
                {ASPECT_RATIOS.map((ratio) => (
                  <option key={ratio.id} value={ratio.id}>
                    {ratio.label} · {ratio.name} ({ratio.width}×{ratio.height})
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={generating}
                aria-pressed={isRgba}
                onClick={() => onTransparentChange(!isRgba)}
                title="Generate a PNG with a transparent background."
                className={`btn-press inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50 ${
                  isRgba
                    ? "border-amber-400/80 bg-amber-50 text-amber-950"
                    : "border-slate-300/80 bg-white/70 text-slate-600 hover:border-slate-400 hover:text-slate-900"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="checkerboard size-3.5 rounded-[4px] border border-slate-300/80"
                />
                Transparent
              </button>

              <label
                title="Optional fixed seed for reproducible results (blank = random)"
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-slate-300/80 bg-white/70 px-3 text-xs text-slate-600 focus-within:border-amber-500/70 focus-within:ring-2 focus-within:ring-amber-500/15"
              >
                <span className="font-medium text-slate-500">Seed</span>
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={seedInput}
                  disabled={generating}
                  onChange={(event) => {
                    const digitsOnly = event.target.value.replace(/\D/g, "");
                    onSeedInputChange(digitsOnly);
                  }}
                  placeholder="Random"
                  aria-label="Seed"
                  className="w-20 bg-transparent text-xs tabular-nums text-slate-900 placeholder:text-slate-400 focus:outline-none disabled:opacity-50"
                />
                {seedInput.length > 0 && !generating && (
                  <button
                    type="button"
                    onClick={() => onSeedInputChange("")}
                    aria-label="Clear seed (use random)"
                    title="Use random seed"
                    className="rounded-full p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                  >
                    <svg
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      aria-hidden="true"
                      className="size-3"
                    >
                      <path d="M4 4l8 8M12 4l-8 8" />
                    </svg>
                  </button>
                )}
              </label>

              <select
                aria-label="Number of variations"
                title="Generate sequential variations (1 at a time to keep VRAM steady)"
                value={variationCount}
                disabled={generating}
                onChange={(event) =>
                  onVariationCountChange(Number(event.target.value) as 1 | 2 | 4)
                }
                className="h-9 rounded-full border border-slate-300/80 bg-white/70 px-2.5 text-xs font-medium tabular-nums text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
              >
                <option value={1}>1×</option>
                <option value={2}>2×</option>
                <option value={4}>4×</option>
              </select>

              <PromptHelpersPopover
                prompt={prompt}
                onPromptChange={onPromptChange}
                hasReference={references.length > 0}
                isRgba={isRgba}
                recentPrompts={recentPrompts}
                disabled={generating}
              />

              <div className="relative" ref={loraContainer}>
                <button
                  ref={loraTrigger}
                  type="button"
                  disabled={generating || lorasDisabled}
                  aria-expanded={loraOpen}
                  onClick={() => setLoraOpen((current) => !current)}
                  title={
                    lorasDisabled
                      ? "LoRA attachments are available with the built-in engine."
                      : undefined
                  }
                  className="btn-press inline-flex h-9 items-center gap-1.5 rounded-full border border-slate-300/80 bg-white/70 px-3.5 text-xs font-medium text-slate-600 hover:border-slate-400 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  + LoRA
                  {loras.length > 0 && (
                    <span className="rounded-full bg-slate-900 px-1.5 py-0.5 text-[11px] leading-none text-white">
                      {loras.length}
                    </span>
                  )}
                </button>

                {loraPresence.mounted && (
                  <div
                    ref={loraPresence.ref}
                    data-closing={loraPresence.closing ? "" : undefined}
                    className="popover-surface absolute bottom-full left-0 z-40 mb-3 w-80 rounded-3xl border border-slate-200 bg-raised p-4 shadow-[0_20px_50px_-20px_rgba(65,50,30,0.4)]"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium text-slate-900">
                          LoRAs
                        </p>
                        <p className="mt-0.5 text-[13px] leading-4 text-slate-500">
                          Attach .safetensors files to this generation.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setLoraOpen(false)}
                        className="rounded-full px-2 py-1 text-[13px] font-medium text-slate-500 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                      >
                        Done
                      </button>
                    </div>

                    <div className="mt-3 max-h-64 space-y-2 overflow-y-auto">
                      {loras.length === 0 ? (
                        <p className="rounded-2xl border border-dashed border-slate-300 bg-white/50 px-3 py-4 text-center text-[13px] leading-4 text-slate-500">
                          No LoRAs attached yet.
                        </p>
                      ) : (
                        loras.map((lora) => (
                          <div
                            key={lora.path}
                            className="rounded-2xl border border-slate-200/80 bg-white/65 p-3"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className="min-w-0 truncate text-xs font-medium text-slate-700"
                                title={lora.path}
                              >
                                {fileNameFromPath(lora.path)}
                              </span>
                              <button
                                type="button"
                                onClick={() => removeLora(lora.path)}
                                aria-label={`Remove LoRA ${fileNameFromPath(lora.path)}`}
                                className="shrink-0 rounded-full px-2 py-0.5 text-[13px] text-slate-400 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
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
                              <span className="w-10 text-right text-[13px] tabular-nums text-slate-500">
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
                      className="mt-3 inline-flex w-full items-center justify-center rounded-full border border-slate-300 bg-white/70 px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                    >
                      Add LoRA file
                    </button>
                    {savedLoras.some(
                      (saved) => !loras.some((active) => active.path === saved.path),
                    ) && (
                      <div className="mt-3 border-t border-slate-200/80 pt-3">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          Saved in workspace
                        </p>
                        <ul className="mt-1.5 max-h-36 space-y-1 overflow-y-auto">
                          {savedLoras
                            .filter(
                              (saved) =>
                                !loras.some((active) => active.path === saved.path),
                            )
                            .map((saved) => (
                              <li
                                key={saved.id}
                                className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/70 bg-white/60 px-2.5 py-1.5 text-xs"
                              >
                                <button
                                  type="button"
                                  onClick={() => attachSavedLora(saved)}
                                  title={saved.path}
                                  className="min-w-0 flex-1 truncate text-left font-medium text-slate-700 hover:text-slate-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                                >
                                  + {saved.name}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void removeSavedLora(saved.id)}
                                  aria-label={`Forget saved LoRA ${saved.name}`}
                                  title="Remove from saved list"
                                  className="shrink-0 rounded-full px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-100 hover:text-red-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                                >
                                  ×
                                </button>
                              </li>
                            ))}
                        </ul>
                      </div>
                    )}
                    {loraError !== null && (
                      <p role="alert" className="mt-2 text-[13px] text-red-700">
                        {loraError}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {activeBinName !== null && (
                <span
                  title={`New images will be saved in "${activeBinName}".`}
                  className="surface-enter inline-flex h-9 max-w-44 items-center gap-1 rounded-full bg-amber-50/90 px-3 text-xs font-medium text-amber-900"
                >
                  <span aria-hidden="true" className="text-amber-600">→</span>
                  <span className="truncate">{activeBinName}</span>
                </span>
              )}

              {variationCount > 1 && seedInput.trim().length > 0 && (
                <span
                  title="Each variation increments the seed by 1"
                  className="surface-enter inline-flex h-9 items-center rounded-full bg-slate-100/80 px-2.5 text-[11px] font-medium tabular-nums text-slate-600"
                >
                  Seeds {seedInput}–{Number(seedInput) + variationCount - 1}
                </span>
              )}

              <div className="ml-auto flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={generating || atCap}
                  onClick={() => void pickReferences()}
                  aria-describedby={atCap ? "reference-cap-help" : undefined}
                  title={
                    atCap
                      ? "Reference limit reached. Remove one to add another."
                      : "Add reference images"
                  }
                  className="btn-press inline-flex h-9 items-center gap-1.5 rounded-full border border-dashed border-slate-300 bg-white/50 px-3.5 text-xs font-medium text-slate-600 hover:border-amber-600 hover:bg-white hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span aria-hidden="true" className="text-sm leading-none">
                    +
                  </span>
                  Ref
                </button>
                {generating && (
                  <button
                    type="button"
                    disabled={stopping}
                    onClick={onStop}
                    title="Stop the current generation"
                    className="surface-enter btn-press inline-flex h-10 items-center gap-1.5 rounded-full border border-red-300/80 bg-white/70 px-4 text-sm font-medium text-red-700 hover:border-red-400 hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                      className="size-3.5"
                    >
                      <rect x="6" y="6" width="12" height="12" rx="2" />
                    </svg>
                    {stopping ? "Stopping…" : "Stop"}
                  </button>
                )}
                <button
                  type="button"
                  disabled={generateDisabled}
                  onClick={onGenerate}
                  title="Generate an image (Enter)"
                  className="btn-press inline-flex h-10 min-w-32 items-center justify-center rounded-full bg-slate-900 px-5 text-sm font-medium text-slate-50 hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-2 focus-visible:ring-offset-raised disabled:cursor-not-allowed disabled:bg-slate-400"
                >
                  {generateLabel}
                </button>
              </div>
            </div>
          </div>
              </div>
            </div>
          </div>
        </div>
      </footer>
    </>
  );
}
