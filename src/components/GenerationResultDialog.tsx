import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";

import { describeCommandFailure, type CommandFailure } from "../lib/errors";
import { joinPath } from "../lib/studio";
import {
  batchMoveGenerations,
  updateGeneration,
  type Bin,
  type Generation,
} from "../lib/workspace";
import { InlineError } from "./InlineError";
import { Modal } from "./Modal";

export type GenerationResultNotice =
  | {
      kind: "success";
      generation: Generation;
      count: number;
      ids: number[];
      generations?: Generation[];
      stoppedEarly?: boolean;
      totalRequested?: number;
    }
  | {
      kind: "failure";
      failure: CommandFailure;
      created?: Generation[];
      totalRequested?: number;
    };

export function GenerationResultDialog({
  result,
  workspacePath,
  bins,
  onViewImage,
  onGenerateAgain,
  onUpdated,
  onChanged,
  onClose,
}: {
  result: GenerationResultNotice;
  workspacePath: string;
  bins: Bin[];
  onViewImage: (generation: Generation) => void;
  onGenerateAgain?: (generation: Generation) => void;
  onUpdated: (updated: Generation) => void;
  onChanged: () => void;
  onClose: () => void;
}) {
  const initialBin =
    result.kind === "success" && result.generation.binId !== null
      ? String(result.generation.binId)
      : "unfiled";
  const resultId = result.kind === "success" ? result.generation.id : null;
  const [selectedVarId, setSelectedVarId] = useState<number | null>(resultId);
  const [bucketValue, setBucketValue] = useState(initialBin);
  const [moving, setMoving] = useState(false);
  const [moveNotice, setMoveNotice] = useState<string | null>(null);
  const [moveFailure, setMoveFailure] = useState<CommandFailure | null>(null);
  const [imageLoaded, setImageLoaded] = useState(false);
  const noticeTimer = useRef<number | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    setBucketValue(initialBin);
  }, [initialBin, resultId]);

  useEffect(() => {
    setSelectedVarId(resultId);
  }, [resultId]);

  const activeResultGen =
    result.kind === "success"
      ? (result.generations?.find((entry) => entry.id === selectedVarId) ??
          result.generation)
      : null;

  useEffect(() => {
    setMoveNotice(null);
    setMoveFailure(null);
    const img = imgRef.current;
    setImageLoaded(Boolean(img?.complete && img.naturalWidth > 0));
  }, [activeResultGen?.id]);

  useEffect(() => {
    return () => {
      if (noticeTimer.current !== null) {
        window.clearTimeout(noticeTimer.current);
      }
    };
  }, []);

  if (result.kind === "failure") {
    const partial = result.created ?? [];
    const lastPartial = partial.length > 0 ? partial[partial.length - 1]! : null;
    return (
      <Modal
        title="Image generation failed"
        subtitle={
          lastPartial !== null && result.totalRequested !== undefined
            ? `Stopped after ${partial.length} of ${result.totalRequested} images.`
            : "Something stopped this image from finishing."
        }
        onClose={onClose}
        width="max-w-md"
      >
        <div className="p-5 sm:p-6">
          <div
            role="alert"
            className="flex items-start gap-3 rounded-2xl border border-red-200/80 bg-red-50/80 p-3.5 text-sm text-red-950"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="mt-0.5 size-5 shrink-0 text-red-600"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M12 8v4.5M12 16h.01" />
            </svg>
            <div className="min-w-0">
              <p className="font-medium leading-5">{result.failure.message}</p>
              {result.failure.hint !== null && (
                <p className="mt-1.5 text-xs leading-5 text-red-900/80">
                  {result.failure.hint}
                </p>
              )}
            </div>
          </div>
          {lastPartial !== null && result.totalRequested !== undefined && (
            <div className="surface-enter mt-3 rounded-2xl border border-amber-200/80 bg-amber-50/80 p-3 text-xs leading-5 text-amber-950">
              {partial.length} of {result.totalRequested}{" "}
              {partial.length === 1 ? "image was" : "images were"} saved to your
              gallery before the run stopped.
            </div>
          )}
          <div className="mt-5 flex justify-end gap-2">
            {lastPartial !== null && (
              <button
                type="button"
                onClick={() => onViewImage(lastPartial)}
                className="btn-press rounded-full border border-slate-300/80 bg-white/70 px-4 py-2 text-xs font-medium text-slate-700 hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
              >
                View saved image
              </button>
            )}
            <button
              type="button"
              autoFocus
              onClick={onClose}
              className="btn-press rounded-full bg-slate-900 px-5 py-2 text-xs font-medium text-slate-50 hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              Close
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  const { count, ids } = result;
  const generation = activeResultGen ?? result.generation;
  const variations = result.generations ?? [];
  const imageSrc = convertFileSrc(joinPath(workspacePath, generation.filename));
  const title = result.stoppedEarly && result.totalRequested !== undefined
    ? `Stopped · ${count} of ${result.totalRequested} saved`
    : count > 1
      ? `${count} images created!`
      : "Image created!";
  const subtitleParts = [
    `${generation.width} × ${generation.height}`,
    `Seed ${generation.seed}`,
  ];
  if (generation.isRgba) {
    subtitleParts.push("Transparent PNG");
  }

  async function moveToBucket(nextValue: string) {
    const targetBinId = nextValue === "unfiled" ? null : Number(nextValue);
    if (moving || targetBinId === generation.binId) {
      return;
    }
    const previousValue = bucketValue;
    setBucketValue(nextValue);
    setMoving(true);
    setMoveNotice(null);
    setMoveFailure(null);

    try {
      let updated: Generation;
      if (ids.length > 1) {
        await batchMoveGenerations(ids, targetBinId);
        updated = { ...generation, binId: targetBinId };
      } else {
        updated = await updateGeneration(generation.id, { binId: targetBinId });
      }
      onUpdated(updated);
      onChanged();
      const targetName =
        targetBinId === null
          ? null
          : (bins.find((bin) => bin.id === targetBinId)?.name ?? "bucket");
      setMoveNotice(
        targetName === null
          ? ids.length > 1
            ? "Removed from buckets."
            : "Removed from bucket."
          : `Added to ${targetName}.`,
      );
      if (noticeTimer.current !== null) {
        window.clearTimeout(noticeTimer.current);
      }
      noticeTimer.current = window.setTimeout(() => {
        setMoveNotice(null);
        noticeTimer.current = null;
      }, 2800);
    } catch (error: unknown) {
      setBucketValue(previousValue);
      setMoveFailure(describeCommandFailure(error));
    } finally {
      setMoving(false);
    }
  }

  return (
    <Modal
      title={title}
      subtitle={subtitleParts.join(" · ")}
      onClose={onClose}
      width="max-w-md"
    >
      <div className="p-5 sm:p-6">
        <div
          className={`${
            generation.isRgba ? "checkerboard" : "bg-slate-100/80"
          } flex items-center justify-center overflow-hidden rounded-2xl border border-slate-200/80 p-2`}
        >
          <img
            ref={imgRef}
            src={imageSrc}
            alt={generation.prompt}
            width={generation.width}
            height={generation.height}
            data-loaded={imageLoaded}
            onLoad={() => setImageLoaded(true)}
            className="img-fade max-h-56 w-auto rounded-xl object-contain shadow-sm"
          />
        </div>
        {variations.length > 1 && (
          <div
            role="group"
            aria-label="Generated variations"
            className="mt-3 flex items-center justify-center gap-2 overflow-x-auto pb-0.5"
          >
            {variations.map((item, idx) => {
              const selected = item.id === generation.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setSelectedVarId(item.id)}
                  title={`Variation ${idx + 1} · Seed ${item.seed}`}
                  className={`btn-press overflow-hidden rounded-xl border-2 p-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
                    selected
                      ? "border-amber-500 bg-amber-50"
                      : "border-transparent opacity-70 hover:opacity-100"
                  }`}
                >
                  <img
                    src={convertFileSrc(joinPath(workspacePath, item.filename))}
                    alt={`Variation ${idx + 1}`}
                    className="size-12 rounded-lg object-cover"
                  />
                </button>
              );
            })}
          </div>
        )}
        <p className="mt-3 line-clamp-2 text-xs leading-5 text-slate-600">
          {generation.prompt}
        </p>

        <div className="mt-4">
          <label className="block text-xs font-medium text-slate-500">
            {count > 1 ? "Add these images to a bucket" : "Add to bucket"}
            <select
              value={bucketValue}
              disabled={moving || bins.length === 0}
              onChange={(event) => void moveToBucket(event.target.value)}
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
          {bins.length === 0 && (
            <p className="mt-1 text-[11px] leading-4 text-slate-400">
              Create a bucket with &ldquo;+ New Bucket&rdquo; in the header to organize images.
            </p>
          )}
          {moveNotice !== null && (
            <p
              role="status"
              aria-live="polite"
              className="surface-enter mt-1.5 text-xs font-medium text-emerald-700"
            >
              {moveNotice}
            </p>
          )}
          {moveFailure !== null && (
            <div className="mt-2">
              <InlineError failure={moveFailure} />
            </div>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          {onGenerateAgain !== undefined && (
            <button
              type="button"
              onClick={() => onGenerateAgain(generation)}
              title="Run this prompt again with a new random seed"
              className="btn-press mr-auto rounded-full border border-slate-300/80 bg-white/70 px-3.5 py-2 text-xs font-medium text-slate-700 hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              Generate again
            </button>
          )}
          <button
            type="button"
            onClick={() => onViewImage(generation)}
            className="btn-press rounded-full border border-slate-300/80 bg-white/70 px-4 py-2 text-xs font-medium text-slate-700 hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
          >
            View image
          </button>
          <button
            type="button"
            autoFocus
            onClick={onClose}
            className="btn-press rounded-full bg-slate-900 px-5 py-2 text-xs font-medium text-slate-50 hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
          >
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}
