import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";

import { copyImageFileToClipboard } from "../lib/clipboard";
import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import {
  formatCreatedAt,
  generationModeLabel,
  joinPath,
} from "../lib/studio";
import {
  deleteGeneration,
  openWorkspaceFolder,
  updateGeneration,
  type Bin,
  type Generation,
} from "../lib/workspace";
import { InlineError } from "./InlineError";
import { Modal } from "./Modal";

const SMALL_SECONDARY =
  "inline-flex items-center justify-center rounded-full border border-slate-300/80 bg-white/70 px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50";

export function Lightbox({
  generation,
  workspacePath,
  bins,
  actionsDisabled,
  brushDisabled,
  referenceLimitReached,
  onClose,
  onReusePrompt,
  onUseReference,
  onBrushEdit,
  onChanged,
}: {
  generation: Generation;
  workspacePath: string;
  bins: Bin[];
  actionsDisabled: boolean;
  brushDisabled: boolean;
  referenceLimitReached: boolean;
  onClose: () => void;
  onReusePrompt: (generation: Generation) => void;
  onUseReference: (generation: Generation) => void;
  onBrushEdit: (generation: Generation) => void;
  onChanged: () => void;
}) {
  const [moveTarget, setMoveTarget] = useState(
    generation.binId === null ? "unfiled" : String(generation.binId),
  );
  const [busy, setBusy] = useState<"move" | "delete" | "folder" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [failure, setFailure] = useState<CommandFailure | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const copyTimer = useRef<number | null>(null);

  useEffect(() => {
    setMoveTarget(
      generation.binId === null ? "unfiled" : String(generation.binId),
    );
    setBusy(null);
    setConfirmDelete(false);
    setFailure(null);
    setImageFailed(false);
    setCopyStatus("idle");
    if (copyTimer.current !== null) {
      window.clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
  }, [generation.id]);

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current);
      }
    };
  }, []);

  const targetBinId =
    moveTarget === "unfiled" ? null : Number(moveTarget);
  const moveDisabled = busy !== null || targetBinId === generation.binId;
  const binName =
    bins.find((bin) => bin.id === generation.binId)?.name ?? "Unfiled";

  async function moveImage() {
    if (targetBinId === generation.binId) {
      return;
    }
    setBusy("move");
    setFailure(null);
    try {
      await updateGeneration(generation.id, { binId: targetBinId });
      onChanged();
      onClose();
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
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
      await openWorkspaceFolder();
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

  return (
    <Modal
      title="Image details"
      subtitle={`${generationModeLabel(generation.mode)} · ${generation.width} × ${generation.height}`}
      onClose={onClose}
      width="max-w-6xl"
    >
      <div className="grid md:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="checkerboard flex min-h-[22rem] items-center justify-center p-4 md:min-h-[34rem]">
          {imageFailed ? (
            <p className="max-w-xs text-center text-sm text-slate-600">
              This PNG is missing from the workspace folder.
            </p>
          ) : (
            <img
              src={convertFileSrc(joinPath(workspacePath, generation.filename))}
              alt={generation.prompt}
              width={generation.width}
              height={generation.height}
              onError={() => setImageFailed(true)}
              className="max-h-[68vh] w-auto max-w-full rounded-xl object-contain shadow-[0_18px_45px_-20px_rgba(30,22,12,0.55)]"
            />
          )}
        </div>

        <aside className="flex min-w-0 flex-col gap-5 border-t border-slate-200/70 p-5 md:border-l md:border-t-0">
          <div>
            <p className="whitespace-pre-wrap break-words text-sm leading-6 text-slate-800">
              {generation.prompt}
            </p>
          </div>

          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
            <div>
              <dt className="text-slate-400">Mode</dt>
              <dd className="mt-0.5 font-medium text-slate-700">
                {generationModeLabel(generation.mode)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-400">Seed</dt>
              <dd className="mt-0.5 font-medium tabular-nums text-slate-700">
                {generation.seed}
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
                {generation.references.length}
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
            {generation.parentId !== null && (
              <div className="col-span-2">
                <dt className="text-slate-400">Source</dt>
                <dd className="mt-0.5 font-medium text-slate-700">
                  Brush edit of image #{generation.parentId}
                </dd>
              </div>
            )}
          </dl>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={() => onReusePrompt(generation)}
              title={
                actionsDisabled
                  ? "Wait for the current generation to finish."
                  : "Copy this prompt into the prompt bar"
              }
              className="col-span-2 inline-flex items-center justify-center rounded-full bg-slate-900 px-4 py-2.5 text-xs font-medium text-slate-50 transition-colors hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:bg-slate-400"
            >
              Reuse Prompt
            </button>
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
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void openFolder()}
              className={`${SMALL_SECONDARY} w-full`}
            >
              {busy === "folder" ? "Opening folder…" : "Open in Folder"}
            </button>

            <label className="mt-4 block text-xs font-semibold text-slate-400">
              Move to bucket
              <div className="mt-1.5 flex gap-2">
                <select
                  value={moveTarget}
                  disabled={busy !== null}
                  onChange={(event) => setMoveTarget(event.target.value)}
                  className="h-9 min-w-0 flex-1 rounded-full border border-slate-300/80 bg-white/70 px-3 text-xs font-medium text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
                >
                  <option value="unfiled">Unfiled</option>
                  {bins.map((bin) => (
                    <option key={bin.id} value={String(bin.id)}>
                      {bin.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={moveDisabled}
                  onClick={() => void moveImage()}
                  className="inline-flex h-9 shrink-0 items-center justify-center rounded-full bg-slate-900 px-3.5 text-xs font-medium text-slate-50 transition-colors hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:bg-slate-400"
                >
                  {busy === "move" ? "Moving…" : "Move"}
                </button>
              </div>
            </label>

            <div className="mt-4 border-t border-slate-200/70 pt-4">
              {confirmDelete ? (
                <div className="rounded-2xl border border-red-200/80 bg-red-50/70 p-3">
                  <p className="text-xs font-medium text-red-900">
                    Delete this image permanently?
                  </p>
                  <p className="mt-1 text-xs leading-4 text-red-800/80">
                    The record and its PNG file will be removed from the
                    workspace. This can&rsquo;t be undone.
                  </p>
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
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
                      {busy === "delete" ? "Deleting…" : "Delete forever"}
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
