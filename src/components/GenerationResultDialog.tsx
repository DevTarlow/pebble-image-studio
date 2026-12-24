import { convertFileSrc } from "@tauri-apps/api/core";

import type { CommandFailure } from "../lib/errors";
import { joinPath } from "../lib/studio";
import type { Generation } from "../lib/workspace";
import { Modal } from "./Modal";

export type GenerationResultNotice =
  | { kind: "success"; generation: Generation; count: number }
  | { kind: "failure"; failure: CommandFailure };

export function GenerationResultDialog({
  result,
  workspacePath,
  onViewImage,
  onClose,
}: {
  result: GenerationResultNotice;
  workspacePath: string;
  onViewImage: (generation: Generation) => void;
  onClose: () => void;
}) {
  if (result.kind === "failure") {
    return (
      <Modal
        title="Image generation failed"
        subtitle="Something stopped this image from finishing."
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
          <div className="mt-5 flex justify-end">
            <button
              type="button"
              autoFocus
              onClick={onClose}
              className="rounded-full bg-slate-900 px-5 py-2 text-xs font-medium text-slate-50 transition-colors hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              Close
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  const { generation, count } = result;
  const imageSrc = convertFileSrc(joinPath(workspacePath, generation.filename));
  const title =
    count > 1 ? `${count} images created!` : "Image created!";
  const subtitleParts = [
    `${generation.width} × ${generation.height}`,
    `Seed ${generation.seed}`,
  ];
  if (generation.isRgba) {
    subtitleParts.push("Transparent PNG");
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
            src={imageSrc}
            alt={generation.prompt}
            width={generation.width}
            height={generation.height}
            className="max-h-56 w-auto rounded-xl object-contain shadow-sm"
          />
        </div>
        <p className="mt-3 line-clamp-2 text-xs leading-5 text-slate-600">
          {generation.prompt}
        </p>
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => onViewImage(generation)}
            className="rounded-full border border-slate-300/80 bg-white/70 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
          >
            View image
          </button>
          <button
            type="button"
            autoFocus
            onClick={onClose}
            className="rounded-full bg-slate-900 px-5 py-2 text-xs font-medium text-slate-50 transition-colors hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
          >
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}
