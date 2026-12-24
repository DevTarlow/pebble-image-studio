import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";

import { copyImageFileToClipboard } from "../lib/clipboard";
import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import {
  fileNameFromPath,
  formatCreatedAt,
  generationModeLabel,
  joinPath,
} from "../lib/studio";
import {
  deleteGeneration,
  getGeneration,
  revealWorkspaceFile,
  saveGenerationAs,
  updateGeneration,
  type Bin,
  type Generation,
} from "../lib/workspace";
import { InlineError } from "./InlineError";
import { Modal } from "./Modal";

const SMALL_SECONDARY =
  "btn-press inline-flex items-center justify-center rounded-full border border-slate-300/80 bg-white/70 px-3.5 py-2 text-xs font-medium text-slate-700 hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50";

export function Lightbox({
  generation,
  workspacePath,
  bins,
  positionLabel,
  onPrev,
  onNext,
  onOpenParent,
  actionsDisabled,
  brushDisabled,
  referenceLimitReached,
  onClose,
  onReusePrompt,
  onReusePromptAndSeed,
  onGenerateAgain,
  onUseReference,
  onBrushEdit,
  onChanged,
  onUpdated,
}: {
  generation: Generation;
  workspacePath: string;
  bins: Bin[];
  positionLabel?: string | null;
  onPrev?: () => void;
  onNext?: () => void;
  onOpenParent?: (parentId: number) => void;
  actionsDisabled: boolean;
  brushDisabled: boolean;
  referenceLimitReached: boolean;
  onClose: () => void;
  onReusePrompt: (generation: Generation) => void;
  onReusePromptAndSeed?: (generation: Generation) => void;
  onGenerateAgain?: (generation: Generation) => void;
  onUseReference: (generation: Generation) => void;
  onBrushEdit: (generation: Generation) => void;
  onChanged: () => void;
  onUpdated: (updated: Generation) => void;
}) {
  const [moveTarget, setMoveTarget] = useState(
    generation.binId === null ? "unfiled" : String(generation.binId),
  );
  const [moveNotice, setMoveNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<"move" | "delete" | "folder" | "save" | "fav" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [failure, setFailure] = useState<CommandFailure | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const [backdrop, setBackdrop] = useState<"checker" | "light" | "dark">("checker");
  const [parentGen, setParentGen] = useState<Generation | null>(null);
  const [compareActive, setCompareActive] = useState(false);
  const [comparePos, setComparePos] = useState(50);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const [copiedField, setCopiedField] = useState<"prompt" | "seed" | null>(
    null,
  );
  const [navDir, setNavDir] = useState<-1 | 0 | 1>(0);
  const copyTimer = useRef<number | null>(null);
  const fieldTimer = useRef<number | null>(null);
  const moveTimer = useRef<number | null>(null);
  const compareDragging = useRef(false);

  function updateCompareFromPointer(event: React.PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) {
      return;
    }
    const pct = ((event.clientX - rect.left) / rect.width) * 100;
    setComparePos(Math.round(Math.min(100, Math.max(0, pct))));
  }

  useEffect(() => {
    setMoveTarget(
      generation.binId === null ? "unfiled" : String(generation.binId),
    );
    setMoveNotice(null);
    setBusy(null);
    setConfirmDelete(false);
    setFailure(null);
    setImageFailed(false);
    setCopyStatus("idle");
    setCopiedField(null);
    setCompareActive(false);
    setComparePos(50);
    setParentGen(null);
    if (generation.parentId !== null) {
      let alive = true;
      void getGeneration(generation.parentId)
        .then((parent) => {
          if (alive) {
            setParentGen(parent);
          }
        })
        .catch(() => {
          // Parent may have been deleted; ignore quietly.
        });
      return () => {
        alive = false;
      };
    }
  }, [generation.id, generation.parentId]);

  useEffect(() => {
    setMoveTarget(
      generation.binId === null ? "unfiled" : String(generation.binId),
    );
  }, [generation.binId]);

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current);
      }
      if (fieldTimer.current !== null) {
        window.clearTimeout(fieldTimer.current);
      }
      if (moveTimer.current !== null) {
        window.clearTimeout(moveTimer.current);
      }
    };
  }, []);

  useEffect(() => {
    if (onPrev === undefined && onNext === undefined) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "ArrowLeft" && onPrev !== undefined) {
        event.preventDefault();
        setNavDir(-1);
        onPrev();
      } else if (event.key === "ArrowRight" && onNext !== undefined) {
        event.preventDefault();
        setNavDir(1);
        onNext();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onPrev, onNext]);

  const binName =
    bins.find((bin) => bin.id === generation.binId)?.name ?? "Unfiled";

  async function moveImage(nextValue: string) {
    const targetBinId = nextValue === "unfiled" ? null : Number(nextValue);
    if (targetBinId === generation.binId || busy !== null) {
      return;
    }
    const previousValue = moveTarget;
    setMoveTarget(nextValue);
    setMoveNotice(null);
    setBusy("move");
    setFailure(null);
    try {
      const updated = await updateGeneration(generation.id, {
        binId: targetBinId,
      });
      onUpdated(updated);
      onChanged();
      const destination =
        targetBinId === null
          ? "Removed from bucket."
          : `Moved to ${
              bins.find((bin) => bin.id === targetBinId)?.name ?? "bucket"
            }.`;
      setMoveNotice(destination);
      if (moveTimer.current !== null) {
        window.clearTimeout(moveTimer.current);
      }
      moveTimer.current = window.setTimeout(() => {
        setMoveNotice(null);
        moveTimer.current = null;
      }, 2800);
    } catch (error: unknown) {
      setMoveTarget(previousValue);
      setFailure(describeCommandFailure(error));
    } finally {
      setBusy(null);
    }
  }

  async function removeImage() {
    setBusy("delete");
    setFailure(null);
    try {
      await deleteGeneration({ id: generation.id, deleteFile: true });
      onChanged();
      onClose();
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
      setBusy(null);
      setConfirmDelete(true);
    }
  }

  async function openFolder() {
    setBusy("folder");
    setFailure(null);
    try {
      await revealWorkspaceFile(generation.filename);
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    } finally {
      setBusy(null);
    }
  }

  async function handleSaveAs() {
    setBusy("save");
    setFailure(null);
    try {
      const destination = await saveDialog({
        title: "Save copy of image",
        defaultPath: generation.filename,
        filters: [{ name: "PNG Image", extensions: ["png"] }],
      });
      if (destination !== null) {
        await saveGenerationAs(generation.filename, destination);
      }
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    } finally {
      setBusy(null);
    }
  }

  async function toggleFavorite() {
    if (busy !== null) {
      return;
    }
    setBusy("fav");
    setFailure(null);
    try {
      const updated = await updateGeneration(generation.id, {
        isFavorite: !generation.isFavorite,
      });
      onUpdated(updated);
      onChanged();
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    } finally {
      setBusy(null);
    }
  }

  async function copyImage() {
    if (copyTimer.current !== null) {
      window.clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
    try {
      await copyImageFileToClipboard(workspacePath, generation.filename);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
    copyTimer.current = window.setTimeout(() => {
      setCopyStatus("idle");
      copyTimer.current = null;
    }, 2000);
  }

  async function copyTextField(field: "prompt" | "seed", value: string) {
    if (fieldTimer.current !== null) {
      window.clearTimeout(fieldTimer.current);
      fieldTimer.current = null;
    }
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      fieldTimer.current = window.setTimeout(() => {
        setCopiedField(null);
        fieldTimer.current = null;
      }, 1800);
    } catch {
      // Clipboard write denied; keep quiet without disrupting the dialog.
    }
  }

  const subtitleParts = [
    generationModeLabel(generation.mode),
    `${generation.width} × ${generation.height}`,
  ];
  if (positionLabel !== null && positionLabel !== undefined) {
    subtitleParts.push(positionLabel);
  }

  return (
    <Modal
      title="Image details"
      subtitle={subtitleParts.join(" · ")}
      onClose={onClose}
      width="max-w-6xl"
    >
      <div className="grid md:grid-cols-[minmax(0,1fr)_20rem]">
        <div
          className={`${
            generation.isRgba
              ? backdrop === "dark"
                ? "bg-slate-900"
                : backdrop === "light"
                  ? "bg-white"
                  : "checkerboard"
              : "bg-slate-100/90"
          } relative flex min-h-[22rem] items-center justify-center p-4 transition-colors duration-200 md:min-h-[34rem]`}
        >
          {(generation.isRgba || parentGen !== null) && !imageFailed && (
            <div className="absolute left-3 top-3 z-20 flex flex-wrap items-center gap-1.5">
              {generation.isRgba && (
                <div
                  role="group"
                  aria-label="Transparency backdrop"
                  className="flex items-center rounded-full border border-slate-300/80 bg-white/95 p-0.5 text-[11px] font-medium shadow-sm"
                >
                  {(["checker", "light", "dark"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={backdrop === mode}
                      onClick={() => setBackdrop(mode)}
                      className={`rounded-full px-2 py-0.5 capitalize transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
                        backdrop === mode
                          ? "bg-slate-900 text-white"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              )}
              {parentGen !== null && (
                <button
                  type="button"
                  aria-pressed={compareActive}
                  onClick={() => setCompareActive((v) => !v)}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-medium shadow-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
                    compareActive
                      ? "border-amber-500 bg-amber-50 text-amber-950"
                      : "border-slate-300/80 bg-white/95 text-slate-700 hover:bg-white"
                  }`}
                >
                  {compareActive ? "Exit compare" : "Compare original"}
                </button>
              )}
            </div>
          )}
          {onPrev !== undefined && (
            <button
              type="button"
              onClick={() => {
                setNavDir(-1);
                onPrev();
              }}
              aria-label="Previous image"
              title="Previous image (←)"
              className="btn-press absolute left-3 top-1/2 z-10 flex size-9 -translate-y-1/2 items-center justify-center rounded-full border border-slate-300/70 bg-white/95 text-slate-700 shadow-sm hover:bg-white hover:text-slate-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="size-4"
              >
                <path d="M15 6l-6 6 6 6" />
              </svg>
            </button>
          )}
          {imageFailed ? (
            <p className="max-w-xs text-center text-sm text-slate-600">
              This PNG is missing from the workspace folder.
            </p>
          ) : compareActive && parentGen !== null ? (
            <div className="relative flex flex-col items-center gap-3">
              <div
                onPointerDown={(event) => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                  compareDragging.current = true;
                  updateCompareFromPointer(event);
                }}
                onPointerMove={(event) => {
                  if (!compareDragging.current) {
                    return;
                  }
                  updateCompareFromPointer(event);
                }}
                onPointerUp={() => {
                  compareDragging.current = false;
                }}
                onPointerCancel={() => {
                  compareDragging.current = false;
                }}
                title="Drag left or right to compare before and after"
                className="relative cursor-ew-resize select-none overflow-hidden rounded-xl shadow-[0_18px_45px_-20px_rgba(30,22,12,0.55)] touch-none"
              >
                <img
                  src={convertFileSrc(joinPath(workspacePath, generation.filename))}
                  alt={generation.prompt}
                  width={generation.width}
                  height={generation.height}
                  draggable={false}
                  className="block max-h-[62vh] w-auto max-w-full object-contain"
                />
                <div
                  className="pointer-events-none absolute inset-0 overflow-hidden"
                  style={{ clipPath: `inset(0 ${100 - comparePos}% 0 0)` }}
                >
                  <img
                    src={convertFileSrc(joinPath(workspacePath, parentGen.filename))}
                    alt="Original before edit"
                    width={parentGen.width}
                    height={parentGen.height}
                    draggable={false}
                    className="block h-full w-full object-contain"
                  />
                </div>
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-[0_0_6px_rgba(0,0,0,0.6)]"
                  style={{ left: `${comparePos}%` }}
                >
                  <span className="absolute left-1/2 top-1/2 flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-slate-300 bg-white text-[10px] font-bold text-slate-700 shadow-sm">
                    ↔
                  </span>
                </div>
              </div>
              <label className="flex items-center gap-2 rounded-full border border-slate-300/80 bg-white/95 px-3 py-1.5 text-[11px] font-medium text-slate-700 shadow-sm">
                <span>Before</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={comparePos}
                  onChange={(event) => setComparePos(Number(event.target.value))}
                  aria-label="Before and after split position"
                  className="w-40 accent-amber-700"
                />
                <span>After</span>
              </label>
            </div>
          ) : (
            <img
              key={generation.id}
              data-dir={navDir}
              src={convertFileSrc(joinPath(workspacePath, generation.filename))}
              alt={generation.prompt}
              width={generation.width}
              height={generation.height}
              onError={() => setImageFailed(true)}
              className="lightbox-image-enter max-h-[68vh] w-auto max-w-full rounded-xl object-contain shadow-[0_18px_45px_-20px_rgba(30,22,12,0.55)]"
            />
          )}
          {onNext !== undefined && (
            <button
              type="button"
              onClick={() => {
                setNavDir(1);
                onNext();
              }}
              aria-label="Next image"
              title="Next image (→)"
              className="btn-press absolute right-3 top-1/2 z-10 flex size-9 -translate-y-1/2 items-center justify-center rounded-full border border-slate-300/70 bg-white/95 text-slate-700 shadow-sm hover:bg-white hover:text-slate-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="size-4"
              >
                <path d="M9 6l6 6-6 6" />
              </svg>
            </button>
          )}
        </div>

        <aside className="flex min-w-0 flex-col gap-5 border-t border-slate-200/70 p-5 md:border-l md:border-t-0">
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-400">Prompt</span>
              <button
                type="button"
                onClick={() => void copyTextField("prompt", generation.prompt)}
                className="rounded-full px-2 py-0.5 text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
              >
                {copiedField === "prompt" ? "Copied" : "Copy"}
              </button>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm leading-6 text-slate-800">
              {generation.prompt}
            </p>
          </div>

          <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 text-xs">
            <div>
              <dt className="text-slate-400">Mode</dt>
              <dd className="mt-0.5 font-medium text-slate-700">
                {generationModeLabel(generation.mode)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-400">Seed</dt>
              <dd className="mt-0.5 font-medium tabular-nums text-slate-700">
                <button
                  type="button"
                  onClick={() =>
                    void copyTextField("seed", String(generation.seed))
                  }
                  title="Click to copy seed"
                  className="-mx-1 max-w-full truncate rounded px-1 text-left transition-colors hover:bg-slate-100 hover:text-slate-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                >
                  {copiedField === "seed" ? "Copied!" : generation.seed}
                </button>
              </dd>
            </div>
            <div>
              <dt className="text-slate-400">Background</dt>
              <dd className="mt-0.5 font-medium text-slate-700">
                {generation.isRgba ? "Transparent" : "Opaque"}
              </dd>
            </div>
            <div>
              <dt className="text-slate-400">References</dt>
              <dd className="mt-0.5 font-medium tabular-nums text-slate-700">
                {generation.references.length === 0 ? (
                  "None"
                ) : (
                  <span
                    className="block truncate"
                    title={generation.references.join("\n")}
                  >
                    {generation.references.map(fileNameFromPath).join(", ")}
                  </span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-slate-400">Bucket</dt>
              <dd className="mt-0.5 truncate font-medium text-slate-700">
                {binName}
              </dd>
            </div>
            <div>
              <dt className="text-slate-400">Created</dt>
              <dd className="mt-0.5 font-medium text-slate-700">
                {formatCreatedAt(generation.createdAt)}
              </dd>
            </div>
            {generation.loras.length > 0 && (
              <div className="col-span-2">
                <dt className="text-slate-400">LoRAs</dt>
                <dd className="mt-0.5 font-medium text-slate-700">
                  {generation.loras
                    .map(
                      (lora) =>
                        `${fileNameFromPath(lora.path)} (${lora.weight.toFixed(2)})`,
                    )
                    .join(", ")}
                </dd>
              </div>
            )}
            {generation.parentId !== null && (
              <div className="col-span-2">
                <dt className="text-slate-400">Source</dt>
                <dd className="mt-0.5 font-medium text-slate-700">
                  {onOpenParent !== undefined ? (
                    <button
                      type="button"
                      onClick={() => onOpenParent(generation.parentId!)}
                      className="text-left text-amber-800 underline decoration-amber-300 underline-offset-4 transition-colors hover:text-amber-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                    >
                      Brush edit of image #{generation.parentId}
                    </button>
                  ) : (
                    `Brush edit of image #${generation.parentId}`
                  )}
                </dd>
              </div>
            )}
          </dl>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              autoFocus
              disabled={actionsDisabled}
              onClick={() => onReusePrompt(generation)}
              title={
                actionsDisabled
                  ? "Wait for the current generation to finish."
                  : "Copy this prompt into the prompt bar"
              }
              className={`${
                onReusePromptAndSeed !== undefined ? "col-span-1" : "col-span-2"
              } inline-flex items-center justify-center rounded-full bg-slate-900 px-3 py-2.5 text-xs font-medium text-slate-50 transition-colors hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:bg-slate-400`}
            >
              Reuse Prompt
            </button>
            {onReusePromptAndSeed !== undefined && (
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={() => onReusePromptAndSeed(generation)}
                title={
                  actionsDisabled
                    ? "Wait for the current generation to finish."
                    : "Copy this prompt and lock its seed"
                }
                className={SMALL_SECONDARY}
              >
                + Seed
              </button>
            )}
            <button
              type="button"
              disabled={actionsDisabled || referenceLimitReached}
              onClick={() => onUseReference(generation)}
              title={
                referenceLimitReached
                  ? "Reference limit reached for this GPU."
                  : "Add this image to the prompt bar references"
              }
              className={SMALL_SECONDARY}
            >
              Use as Reference
            </button>
            <button
              type="button"
              disabled={actionsDisabled || brushDisabled}
              onClick={() => onBrushEdit(generation)}
              title={
                brushDisabled
                  ? "Wait for the current generation to finish."
                  : "Paint an area and describe a change"
              }
              className={SMALL_SECONDARY}
            >
              Brush Edit
            </button>
            {onGenerateAgain !== undefined && (
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={() => onGenerateAgain(generation)}
                title={
                  actionsDisabled
                    ? "Wait for the current generation to finish."
                    : "Run this prompt again with a new random seed"
                }
                className={`col-span-2 ${SMALL_SECONDARY}`}
              >
                Generate again
              </button>
            )}
            <button
              type="button"
              onClick={() => void copyImage()}
              disabled={imageFailed}
              title={
                imageFailed
                  ? "The PNG is missing from the workspace folder."
                  : "Copy the PNG image to your clipboard"
              }
              className={`col-span-2 ${SMALL_SECONDARY}`}
            >
              {copyStatus === "copied"
                ? "Copied"
                : copyStatus === "failed"
                  ? "Copy failed"
                  : "Copy Image"}
            </button>
          </div>

          <span role="status" className="sr-only">
            {copyStatus === "copied"
              ? "Image copied to clipboard"
              : copyStatus === "failed"
                ? "Copying the image to the clipboard failed"
                : ""}
          </span>

          {failure !== null && <InlineError failure={failure} />}

          <div className="border-t border-slate-200/70 pt-4">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void toggleFavorite()}
                aria-pressed={generation.isFavorite}
                className={`${SMALL_SECONDARY} col-span-2 ${
                  generation.isFavorite ? "border-amber-400/80 bg-amber-50 text-amber-950" : ""
                }`}
              >
                {generation.isFavorite ? "★ Starred" : "☆ Star image"}
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void openFolder()}
                className={SMALL_SECONDARY}
              >
                {busy === "folder" ? "Opening…" : "Reveal"}
              </button>
              <button
                type="button"
                disabled={busy !== null || imageFailed}
                onClick={() => void handleSaveAs()}
                className={SMALL_SECONDARY}
              >
                {busy === "save" ? "Saving…" : "Save As…"}
              </button>
            </div>

            <label className="mt-4 block text-xs font-medium text-slate-500">
              Bucket
              <select
                value={moveTarget}
                disabled={busy !== null}
                onChange={(event) => void moveImage(event.target.value)}
                className="mt-1.5 h-9 w-full rounded-full border border-slate-300/80 bg-white/70 px-3 text-xs font-medium text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
              >
                <option value="unfiled">Unfiled</option>
                {bins.map((bin) => (
                  <option key={bin.id} value={String(bin.id)}>
                    {bin.name}
                  </option>
                ))}
              </select>
            </label>
            {moveNotice !== null && (
              <p
                role="status"
                aria-live="polite"
                className="surface-enter mt-1.5 text-xs font-medium text-emerald-700"
              >
                {moveNotice}
              </p>
            )}

            <div className="mt-4 border-t border-slate-200/70 pt-4">
              {confirmDelete ? (
                <div className="surface-enter rounded-2xl border border-red-200/80 bg-red-50/70 p-3">
                  <p className="text-xs font-medium text-red-900">
                    Move this image to Trash?
                  </p>
                  <p className="mt-1 text-xs leading-4 text-red-800/80">
                    It will be removed from Pebble and its PNG moved to your
                    Trash / Recycle Bin.
                  </p>
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      autoFocus
                      disabled={busy !== null}
                      onClick={() => setConfirmDelete(false)}
                      className="inline-flex flex-1 items-center justify-center rounded-full border border-slate-300/80 bg-white/70 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
                    >
                      Keep
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void removeImage()}
                      className="inline-flex flex-1 items-center justify-center rounded-full bg-red-700 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2 disabled:opacity-60"
                    >
                      {busy === "delete" ? "Removing…" : "Move to Trash"}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => setConfirmDelete(true)}
                  className="text-xs font-medium text-red-700 underline decoration-red-200 underline-offset-4 transition-colors hover:text-red-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-50"
                >
                  Delete image
                </button>
              )}
            </div>
          </div>
        </aside>
      </div>
    </Modal>
  );
}
