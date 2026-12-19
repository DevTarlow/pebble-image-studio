import { convertFileSrc } from "@tauri-apps/api/core";

import type { CommandFailure } from "../lib/errors";
import { joinPath } from "../lib/studio";
import type { Generation } from "../lib/workspace";
import { InlineError } from "./InlineError";

function GalleryCard({
  generation,
  workspacePath,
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
  actionsDisabled: boolean;
  referenceLimitReached: boolean;
  onOpen: (generation: Generation) => void;
  onReusePrompt: (generation: Generation) => void;
  onUseReference: (generation: Generation) => void;
  onBrushEdit: (generation: Generation) => void;
  brushDisabled: boolean;
}) {
  const filePath = joinPath(workspacePath, generation.filename);
  const preview = generation.prompt.length > 72
    ? `${generation.prompt.slice(0, 72)}…`
    : generation.prompt;

  return (
    <article className="group relative mb-3 break-inside-avoid">
      <div className="relative overflow-hidden rounded-2xl border border-white/70 bg-white/60 shadow-[0_12px_35px_-24px_rgba(62,51,38,0.5)]">
        <button
          type="button"
          onClick={() => onOpen(generation)}
          aria-label={`Open image: ${preview}`}
          className="checkerboard block w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-600"
        >
          <img
            src={convertFileSrc(filePath)}
            alt={generation.prompt}
            width={generation.width}
            height={generation.height}
            loading="lazy"
            decoding="async"
            className="block h-auto w-full transition-transform duration-500 ease-out group-hover:scale-[1.025] motion-reduce:transition-none"
          />
        </button>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-wrap items-center gap-1.5 bg-gradient-to-t from-stone-950/80 via-stone-950/45 to-transparent px-2.5 pb-2.5 pt-10 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-within:opacity-100">
          <button
            type="button"
            disabled={actionsDisabled}
            onClick={() => onReusePrompt(generation)}
            className="pointer-events-auto rounded-full bg-white/90 px-2.5 py-1.5 text-[13px] font-medium text-stone-800 shadow-sm backdrop-blur transition-colors hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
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
            className="pointer-events-auto rounded-full bg-white/90 px-2.5 py-1.5 text-[13px] font-medium text-stone-800 shadow-sm backdrop-blur transition-colors hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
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
            className="pointer-events-auto rounded-full bg-white/90 px-2.5 py-1.5 text-[13px] font-medium text-stone-800 shadow-sm backdrop-blur transition-colors hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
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
  if (status === "failed") {
    return (
      <div className="mx-auto w-full max-w-xl">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-800">
          Gallery
        </p>
        <h2 className="mt-2 font-serif text-3xl text-stone-950">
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
            <p className="text-[13px] font-semibold uppercase tracking-[0.2em] text-amber-800">
              {activeBinName === null ? "All images" : "Project bin"}
            </p>
            <h2 className="mt-1 font-serif text-3xl font-medium tracking-tight text-stone-950">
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
        <div className="flex w-full max-w-2xl flex-col items-center rounded-[32px] border border-dashed border-stone-300/90 bg-[#fbf8f2]/70 px-6 py-14 text-center">
          <div className="flex size-14 items-center justify-center rounded-full border border-white/70 bg-white/85 shadow-sm">
            <span
              aria-hidden="true"
              className="checkerboard size-7 rounded-lg border border-stone-300"
            />
          </div>
          <p className="mt-5 text-[13px] font-semibold uppercase tracking-[0.2em] text-amber-800">
            {activeBinName === null ? "A fresh canvas" : activeBinName}
          </p>
          <h2 className="mt-2 font-serif text-3xl font-medium tracking-tight text-stone-950">
            {activeBinName === null
              ? "Nothing here yet."
              : "This bin is still empty."}
          </h2>
          <p className="mt-3 max-w-md text-sm leading-6 text-stone-600">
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
          <p className="text-[13px] font-semibold uppercase tracking-[0.2em] text-amber-800">
            {activeBinName === null ? "All images" : "Project bin"}
          </p>
          <h2 className="mt-1 font-serif text-3xl font-medium tracking-tight text-stone-950">
            {activeBinName ?? "All images"}
            <span className="ml-2 align-middle text-sm font-sans font-normal tracking-normal text-stone-400">
              {generations.length}
            </span>
          </h2>
        </div>
      </div>
      <div className="columns-2 md:columns-3 xl:columns-4">
        {generations.map((generation) => (
          <GalleryCard
            key={generation.id}
            generation={generation}
            workspacePath={workspacePath}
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
    </div>
  );
}
