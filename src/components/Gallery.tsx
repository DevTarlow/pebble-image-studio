import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";

import type { CommandFailure } from "../lib/errors";
import { joinPath } from "../lib/studio";
import { ensureGenerationThumbnail, type Generation } from "../lib/workspace";
import { InlineError } from "./InlineError";

const MASONRY_GAP = 12;
const MASONRY_ROW = 1;
const GALLERY_PAGE_SIZE = 60;

function columnCountForWidth(width: number): number {
  if (width >= 1024) {
    return 4;
  }
  if (width >= 640) {
    return 3;
  }
  return 2;
}

function rowSpanForHeight(height: number): number {
  return Math.max(
    1,
    Math.ceil((height + MASONRY_GAP) / (MASONRY_ROW + MASONRY_GAP)),
  );
}

function GalleryCard({
  generation,
  workspacePath,
  columnWidth,
  actionsDisabled,
  referenceLimitReached,
  onOpen,
  onReusePrompt,
  onUseReference,
  onBrushEdit,
  brushDisabled,
}: {
  generation: Generation;
  workspacePath: string;
  columnWidth: number;
  actionsDisabled: boolean;
  referenceLimitReached: boolean;
  onOpen: (generation: Generation) => void;
  onReusePrompt: (generation: Generation) => void;
  onUseReference: (generation: Generation) => void;
  onBrushEdit: (generation: Generation) => void;
  brushDisabled: boolean;
}) {
  const filePath = joinPath(workspacePath, generation.filename);
  const fullSrc = convertFileSrc(filePath);
  const [thumbnailSrc, setThumbnailSrc] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    ensureGenerationThumbnail(generation.filename)
      .then((relative) => {
        if (alive) {
          setThumbnailSrc(convertFileSrc(joinPath(workspacePath, relative)));
        }
      })
      .catch(() => {
        // Thumbnails are an optimization; the full PNG remains the fallback.
      });
    return () => {
      alive = false;
    };
  }, [generation.filename, workspacePath]);

  const imageHeight =
    columnWidth > 0 && generation.width > 0
      ? (columnWidth * generation.height) / generation.width
      : 0;
  const rowSpan = imageHeight > 0 ? rowSpanForHeight(imageHeight) : 1;
  const preview = generation.prompt.length > 72
    ? `${generation.prompt.slice(0, 72)}…`
    : generation.prompt;

  return (
    <article
      className="group relative gallery-card"
      style={{ gridRowEnd: `span ${rowSpan}` }}
    >
      <div className="relative overflow-hidden rounded-2xl border border-white/70 bg-white/60 shadow-[0_12px_35px_-24px_rgba(62,51,38,0.5)]">
        <button
          type="button"
          onClick={() => onOpen(generation)}
          aria-label={`Open image: ${preview}`}
          className="checkerboard block w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-600"
        >
          <img
            src={thumbnailSrc ?? fullSrc}
            alt={generation.prompt}
            width={generation.width}
            height={generation.height}
            loading="lazy"
            decoding="async"
            onError={() => setThumbnailSrc(null)}
            className="block h-auto w-full transition-transform duration-500 ease-out group-hover:scale-[1.025] motion-reduce:transition-none"
          />
        </button>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-wrap items-center gap-1.5 bg-gradient-to-t from-slate-950/80 via-slate-950/45 to-transparent px-2.5 pb-2.5 pt-10 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-within:opacity-100">
          <button
            type="button"
            disabled={actionsDisabled}
            onClick={() => onReusePrompt(generation)}
            className="pointer-events-auto rounded-full bg-white/90 px-2.5 py-1.5 text-[13px] font-medium text-slate-800 shadow-sm backdrop-blur transition-colors hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Reuse prompt
          </button>
          <button
            type="button"
            disabled={actionsDisabled || referenceLimitReached}
            onClick={() => onUseReference(generation)}
            title={
              referenceLimitReached
                ? "Reference limit reached for this GPU."
                : "Add this image as a reference"
            }
            className="pointer-events-auto rounded-full bg-white/90 px-2.5 py-1.5 text-[13px] font-medium text-slate-800 shadow-sm backdrop-blur transition-colors hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Use as reference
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
            className="pointer-events-auto rounded-full bg-white/90 px-2.5 py-1.5 text-[13px] font-medium text-slate-800 shadow-sm backdrop-blur transition-colors hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Brush edit
          </button>
        </div>
      </div>
    </article>
  );
}

export function Gallery({
  generations,
  status,
  failure,
  workspacePath,
  onRetry,
  onOpen,
  onReusePrompt,
  onUseReference,
  onBrushEdit,
  actionsDisabled,
  brushDisabled,
  referenceLimitReached,
  activeBinName,
}: {
  generations: Generation[];
  status: "loading" | "ready" | "failed";
  failure: CommandFailure | null;
  workspacePath: string;
  onRetry: () => void;
  onOpen: (generation: Generation) => void;
  onReusePrompt: (generation: Generation) => void;
  onUseReference: (generation: Generation) => void;
  onBrushEdit: (generation: Generation) => void;
  actionsDisabled: boolean;
  brushDisabled: boolean;
  referenceLimitReached: boolean;
  activeBinName: string | null;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [columnCount, setColumnCount] = useState(2);
  const [columnWidth, setColumnWidth] = useState(0);
  const [visibleCount, setVisibleCount] = useState(GALLERY_PAGE_SIZE);

  useEffect(() => {
    setVisibleCount(GALLERY_PAGE_SIZE);
  }, [activeBinName]);

  useLayoutEffect(() => {
    const element = gridRef.current;
    if (element === null) {
      return;
    }
    const measure = (width: number) => {
      const cols = columnCountForWidth(width);
      setColumnCount(cols);
      setColumnWidth((width - MASONRY_GAP * (cols - 1)) / cols);
    };
    measure(element.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width > 0) {
        measure(width);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [generations.length]);

  if (status === "failed") {
    return (
      <div className="mx-auto w-full max-w-xl">
        <h2 className="font-serif text-3xl text-slate-950">
          We couldn&rsquo;t load your images.
        </h2>
        {failure !== null && <InlineError failure={failure} onRetry={onRetry} />}
      </div>
    );
  }

  if (status === "loading" && generations.length === 0) {
    return (
      <div aria-busy="true" aria-label="Loading gallery">
        <div className="mb-4 flex items-end justify-between">
          <div>
            <h2 className="mt-1 font-serif text-3xl font-medium tracking-tight text-slate-950">
              {activeBinName ?? "All images"}
            </h2>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
          {["h-56", "h-40", "h-64", "h-48", "h-36", "h-60", "h-48", "h-44"].map(
            (height, index) => (
              <div
                key={index}
                className={`${height} animate-pulse rounded-2xl border border-white/60 bg-white/55 motion-reduce:animate-none`}
              />
            ),
          )}
        </div>
      </div>
    );
  }

  if (generations.length === 0) {
    return (
      <div className="flex min-h-[55vh] items-center justify-center">
        <div className="flex w-full max-w-2xl flex-col items-center rounded-[32px] border border-dashed border-slate-300/90 bg-surface/70 px-6 py-14 text-center">
          <div className="flex size-14 items-center justify-center rounded-full border border-white/70 bg-white/85 shadow-sm">
            <span
              aria-hidden="true"
              className="checkerboard size-7 rounded-lg border border-slate-300"
            />
          </div>
          <h2 className="mt-5 font-serif text-3xl font-medium tracking-tight text-slate-950">
            {activeBinName === null
              ? "Nothing here yet."
              : "This bin is still empty."}
          </h2>
          <p className="mt-3 max-w-md text-sm leading-6 text-slate-600">
            Write a prompt below and press Generate. Your PNGs will land here,
            ready to reuse, reference, or brush-edit.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 flex items-end justify-between gap-4">
        <div>
          <h2 className="mt-1 font-serif text-3xl font-medium tracking-tight text-slate-950">
            {activeBinName ?? "All images"}
            <span className="ml-2 align-middle text-sm font-sans font-normal tracking-normal text-slate-400">
              {generations.length}
            </span>
          </h2>
        </div>
      </div>
      <div
        ref={gridRef}
        className="grid gap-3"
        style={{
          gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`,
          gridAutoRows: `${MASONRY_ROW}px`,
        }}
      >
        {generations.slice(0, visibleCount).map((generation) => (
          <GalleryCard
            key={generation.id}
            generation={generation}
            workspacePath={workspacePath}
            columnWidth={columnWidth}
            actionsDisabled={actionsDisabled}
            referenceLimitReached={referenceLimitReached}
            onOpen={onOpen}
            onReusePrompt={onReusePrompt}
            onUseReference={onUseReference}
            onBrushEdit={onBrushEdit}
            brushDisabled={brushDisabled}
          />
        ))}
      </div>
      {visibleCount < generations.length && (
        <div className="mt-5 flex justify-center">
          <button
            type="button"
            onClick={() =>
              setVisibleCount((current) => current + GALLERY_PAGE_SIZE)
            }
            className="rounded-full border border-slate-300 bg-white/70 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
          >
            Show {Math.min(GALLERY_PAGE_SIZE, generations.length - visibleCount)}{" "}
            more of {generations.length}
          </button>
        </div>
      )}
    </div>
  );
}
