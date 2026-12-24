import { useEffect, useRef, useState, type DragEvent } from "react";

import { describeCommandFailure, type CommandFailure } from "../lib/errors";
import {
  GENERATION_DRAG_TYPE,
  parseDraggedGenerations,
} from "../lib/studio";
import { batchMoveGenerations, type Bin } from "../lib/workspace";
import { InlineError } from "./InlineError";

interface DropTarget {
  key: string;
  binId: number | null;
  name: string;
}

export function BucketBar({
  open,
  bins,
  activeBinId,
  onSelectBin,
  onChanged,
}: {
  open: boolean;
  bins: Bin[];
  activeBinId: number | null;
  onSelectBin: (binId: number | null) => void;
  onChanged: () => void;
}) {
  const [overKey, setOverKey] = useState<string | null>(null);
  const [movingKey, setMovingKey] = useState<string | null>(null);
  const [failure, setFailure] = useState<CommandFailure | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const toastTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) {
        window.clearTimeout(toastTimer.current);
      }
    };
  }, []);

  function announce(message: string) {
    setAnnouncement(message);
    if (toastTimer.current !== null) {
      window.clearTimeout(toastTimer.current);
    }
    toastTimer.current = window.setTimeout(() => {
      setAnnouncement("");
      toastTimer.current = null;
    }, 2800);
  }

  const targets: DropTarget[] = [
    { key: "all", binId: null, name: "All images" },
    ...bins.map((bin) => ({
      key: String(bin.id),
      binId: bin.id,
      name: bin.name,
    })),
  ];

  function acceptsDrag(event: DragEvent): boolean {
    return Array.from(event.dataTransfer.types).includes(GENERATION_DRAG_TYPE);
  }

  async function handleDrop(event: DragEvent, target: DropTarget) {
    event.preventDefault();
    setOverKey(null);
    const dragged = parseDraggedGenerations(event.dataTransfer);
    const pending = dragged.filter((entry) => entry.binId !== target.binId);
    if (pending.length === 0) {
      if (dragged.length > 0) {
        announce(
          target.binId === null
            ? dragged.length === 1
              ? "That image is not in a bucket."
              : "Those images are not in a bucket."
            : dragged.length === 1
              ? `That image is already in ${target.name}.`
              : `Those images are already in ${target.name}.`,
        );
      }
      return;
    }
    setMovingKey(target.key);
    setFailure(null);
    let moved = 0;
    try {
      moved = await batchMoveGenerations(
        pending.map((entry) => entry.id),
        target.binId,
      );
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    }
    setMovingKey(null);
    if (moved > 0) {
      onChanged();
      announce(
        target.binId === null
          ? `Removed ${moved} ${
              moved === 1 ? "image" : "images"
            } from their buckets.`
          : `Moved ${moved} ${
              moved === 1 ? "image" : "images"
            } to ${target.name}.`,
      );
    }
  }

  return (
    <section
      id="bucket-bar"
      aria-label="Buckets"
      aria-hidden={!open || undefined}
      inert={!open || undefined}
      data-open={open}
      data-slide="up"
      className={`collapsible-panel shrink-0 bg-canvas/90 transition-[border-color] duration-200 ${
        open ? "border-b border-slate-200/70" : "border-b border-transparent"
      }`}
    >
      <div className="collapsible-panel-inner">
        <div className="collapsible-panel-content">
          <div className="mx-auto flex w-full max-w-6xl items-center gap-3 overflow-x-auto px-4 py-3 sm:px-6">
            <p className="shrink-0 text-xs font-medium text-slate-500">
              Drag images onto a bucket
            </p>
            <div className="flex items-center gap-2">
              {targets.map((target) => {
                const isActive = target.binId === activeBinId;
                const isOver = target.key === overKey;
                const isMoving = target.key === movingKey;
                return (
                  <button
                    key={target.key}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => onSelectBin(target.binId)}
                    onDragOver={(event) => {
                      if (!acceptsDrag(event)) {
                        return;
                      }
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      setOverKey(target.key);
                    }}
                    onDragLeave={() => {
                      setOverKey((current) =>
                        current === target.key ? null : current,
                      );
                    }}
                    onDrop={(event) => void handleDrop(event, target)}
                    title={
                      target.binId === null
                        ? isActive
                          ? "All images (current view)"
                          : "Show all images, or drop images here to remove them from their buckets"
                        : isActive
                          ? `${target.name} (current bucket)`
                          : `Show ${target.name}, or drop images here to move them`
                    }
                    className={`btn-press inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
                      isOver
                        ? "border-amber-600 bg-amber-100 text-amber-950 ring-2 ring-amber-500/50 motion-safe:scale-[1.04]"
                        : isActive
                          ? "border-amber-500 bg-amber-50 text-amber-900"
                          : "border-slate-300/80 bg-white/70 text-slate-700 hover:border-slate-400 hover:bg-white"
                    } ${isMoving ? "opacity-60" : ""}`}
                  >
                    {target.binId === null ? (
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                        className="size-4 shrink-0"
                      >
                        <rect x="3" y="3" width="7" height="7" rx="1.5" />
                        <rect x="14" y="3" width="7" height="7" rx="1.5" />
                        <rect x="3" y="14" width="7" height="7" rx="1.5" />
                        <rect x="14" y="14" width="7" height="7" rx="1.5" />
                      </svg>
                    ) : (
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                        className="size-4 shrink-0"
                      >
                        <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                      </svg>
                    )}
                    <span className="max-w-40 truncate">{target.name}</span>
                  </button>
                );
              })}
            </div>
            {bins.length === 0 && (
              <p className="shrink-0 text-xs text-slate-400">
                No buckets yet. Use &ldquo;+ New Bucket&rdquo; in the header to
                create one.
              </p>
            )}
          </div>
          {failure !== null && (
            <div className="surface-enter mx-auto w-full max-w-6xl px-4 pb-3 sm:px-6">
              <InlineError failure={failure} />
            </div>
          )}
          {announcement.length > 0 && (
            <div className="surface-enter mx-auto w-full max-w-6xl px-4 pb-2.5 sm:px-6">
              <p
                role="status"
                aria-live="polite"
                className="text-xs font-medium text-amber-900"
              >
                {announcement}
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
