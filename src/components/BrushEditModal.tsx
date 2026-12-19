import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { convertFileSrc } from "@tauri-apps/api/core";

import type { ImageGenerationState } from "../hooks/useImageGeneration";
import type { GenerateImageInput } from "../lib/generation";
import {
  generationModeLabel,
  joinPath,
} from "../lib/studio";
import type { Generation, GenerationMode } from "../lib/workspace";
import { GenerationStatus } from "./GenerationStatus";
import { Modal } from "./Modal";

type Point = { x: number; y: number };

function paintSegment(
  context: CanvasRenderingContext2D,
  from: Point,
  to: Point,
  size: number,
  style: string,
  operation: GlobalCompositeOperation,
) {
  context.save();
  context.globalCompositeOperation = operation;
  context.strokeStyle = style;
  context.fillStyle = style;
  context.lineWidth = size;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.beginPath();
  context.moveTo(from.x, from.y);
  context.lineTo(to.x, to.y);
  context.stroke();
  if (from.x === to.x && from.y === to.y) {
    context.beginPath();
    context.arc(from.x, from.y, size / 2, 0, Math.PI * 2);
    context.fill();
  }
  context.restore();
}

export function BrushEditModal({
  source,
  workspacePath,
  mode,
  generationState,
  generate,
  onClose,
  onGenerated,
}: {
  source: Generation;
  workspacePath: string;
  mode: GenerationMode;
  generationState: ImageGenerationState;
  generate: (input: GenerateImageInput) => Promise<Generation | null>;
  onClose: () => void;
  onGenerated: (generation: Generation) => void;
}) {
  const [ready, setReady] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [tool, setTool] = useState<"brush" | "eraser">("brush");
  const [brushSize, setBrushSize] = useState(48);
  const [hasMask, setHasMask] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [canvasFailure, setCanvasFailure] = useState<string | null>(null);
  const image = useRef<HTMLImageElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const mask = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  const lastPoint = useRef<Point | null>(null);

  const generating = generationState.status === "generating";
  const sourcePath = joinPath(workspacePath, source.filename);
  const canGenerate =
    ready &&
    canvasFailure === null &&
    hasMask &&
    instruction.trim().length > 0 &&
    !generating;

  function prepareCanvas() {
    const element = image.current;
    const top = overlay.current;
    if (!element || !top || element.naturalWidth === 0) {
      return;
    }

    const width = element.naturalWidth;
    const height = element.naturalHeight;
    top.width = width;
    top.height = height;
    top.getContext("2d")?.clearRect(0, 0, width, height);

    const nextMask = mask.current ?? document.createElement("canvas");
    nextMask.width = width;
    nextMask.height = height;
    const maskContext = nextMask.getContext("2d");
    if (maskContext !== null) {
      maskContext.globalCompositeOperation = "source-over";
      maskContext.fillStyle = "#000000";
      maskContext.fillRect(0, 0, width, height);
    }
    mask.current = nextMask;
    drawing.current = false;
    lastPoint.current = null;
    setHasMask(false);
    setCanvasFailure(
      maskContext === null || top.getContext("2d") === null
        ? "This device couldn't create the painting canvas."
        : null,
    );
    setReady(true);
  }

  useEffect(() => {
    const element = image.current;
    if (element?.complete && element.naturalWidth > 0) {
      prepareCanvas();
    }
  }, [source.filename]);

  function location(event: ReactPointerEvent<HTMLCanvasElement>): Point {
    const element = event.currentTarget;
    const bounds = element.getBoundingClientRect();
    return {
      x: ((event.clientX - bounds.left) / bounds.width) * element.width,
      y: ((event.clientY - bounds.top) / bounds.height) * element.height,
    };
  }

  function draw(from: Point, to: Point) {
    const top = overlay.current;
    const maskCanvas = mask.current;
    const topContext = top?.getContext("2d") ?? null;
    const maskContext = maskCanvas?.getContext("2d") ?? null;
    if (topContext === null || maskContext === null) {
      return;
    }

    if (tool === "eraser") {
      paintSegment(
        topContext,
        from,
        to,
        brushSize,
        "rgba(0,0,0,1)",
        "destination-out",
      );
      paintSegment(
        maskContext,
        from,
        to,
        brushSize,
        "#000000",
        "source-over",
      );
    } else {
      paintSegment(
        topContext,
        from,
        to,
        brushSize,
        "rgba(245, 158, 11, 0.62)",
        "source-over",
      );
      paintSegment(
        maskContext,
        from,
        to,
        brushSize,
        "#ffffff",
        "source-over",
      );
    }
  }

  function onPointerDown(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (!ready || generating) {
      return;
    }
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = location(event);
    drawing.current = true;
    lastPoint.current = point;
    draw(point, point);
    if (tool === "brush") {
      setHasMask(true);
    }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) {
      return;
    }
    event.preventDefault();
    const point = location(event);
    draw(lastPoint.current ?? point, point);
    lastPoint.current = point;
  }

  function finishStroke() {
    drawing.current = false;
    lastPoint.current = null;
  }

  function clearMask() {
    if (drawing.current) {
      return;
    }
    const top = overlay.current;
    if (top !== null) {
      top.getContext("2d")?.clearRect(0, 0, top.width, top.height);
    }
    const maskCanvas = mask.current;
    if (maskCanvas !== null) {
      const context = maskCanvas.getContext("2d");
      if (context !== null) {
        context.globalCompositeOperation = "source-over";
        context.fillStyle = "#000000";
        context.fillRect(0, 0, maskCanvas.width, maskCanvas.height);
      }
    }
    setHasMask(false);
    setCanvasFailure(null);
  }

  async function submit() {
    if (!canGenerate) {
      return;
    }
    const maskCanvas = mask.current;
    if (maskCanvas === null) {
      setCanvasFailure("The mask could not be captured. Clear and paint again.");
      return;
    }

    let maskImage: string;
    try {
      maskImage = maskCanvas.toDataURL("image/png");
    } catch {
      setCanvasFailure("The mask could not be captured. Try painting it again.");
      return;
    }

    const result = await generate({
      prompt: instruction.trim(),
      mode,
      width: source.width,
      height: source.height,
      isRgba: source.isRgba,
      binId: source.binId,
      parentId: source.id,
      initImagePath: sourcePath,
      maskImage,
      referencePaths: [],
      loras: [],
    });
    if (result !== null) {
      onGenerated(result);
    }
  }

  return (
    <Modal
      title="Brush Edit"
      subtitle="Paint the area you want to change, then describe the edit."
      onClose={onClose}
      width="max-w-5xl"
    >
      <div className="grid md:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="flex flex-col gap-3 p-4 sm:p-5">
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="flex h-9 items-center rounded-full border border-stone-300/80 bg-stone-100/70 p-0.5"
              role="group"
              aria-label="Brush tool"
            >
              <button
                type="button"
                disabled={generating || !ready}
                aria-pressed={tool === "brush"}
                onClick={() => setTool("brush")}
                className={`h-8 rounded-full px-3.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50 ${
                  tool === "brush"
                    ? "bg-white text-stone-900 shadow-sm"
                    : "text-stone-500 hover:text-stone-800"
                }`}
              >
                Brush
              </button>
              <button
                type="button"
                disabled={generating || !ready}
                aria-pressed={tool === "eraser"}
                onClick={() => setTool("eraser")}
                className={`h-8 rounded-full px-3.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50 ${
                  tool === "eraser"
                    ? "bg-white text-stone-900 shadow-sm"
                    : "text-stone-500 hover:text-stone-800"
                }`}
              >
                Eraser
              </button>
            </div>

            <label className="flex h-9 items-center gap-2 rounded-full border border-stone-300/80 bg-white/60 px-3 text-[11px] text-stone-500">
              Size
              <input
                type="range"
                min={8}
                max={200}
                step={2}
                value={brushSize}
                disabled={generating || !ready}
                onChange={(event) => setBrushSize(Number(event.target.value))}
                className="w-24 accent-amber-700"
              />
              <span className="w-9 text-right tabular-nums">
                {brushSize}px
              </span>
            </label>

            <button
              type="button"
              disabled={generating || !hasMask}
              onClick={clearMask}
              className="h-9 rounded-full border border-stone-300/80 bg-white/60 px-3.5 text-xs font-medium text-stone-600 transition-colors hover:border-stone-400 hover:text-stone-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-40"
            >
              Clear
            </button>
          </div>

          <div className="flex flex-1 items-center justify-center rounded-3xl border border-stone-200/80 bg-[#eee7da] p-3">
            {imageFailed ? (
              <div className="flex min-h-64 items-center justify-center px-6 text-center text-sm text-stone-500">
                The source PNG is missing from the workspace folder.
              </div>
            ) : (
              <div className="checkerboard relative inline-block max-w-full overflow-hidden rounded-2xl border border-white/80 shadow-[0_18px_45px_-24px_rgba(45,34,20,0.55)]">
                <img
                  ref={image}
                  src={convertFileSrc(sourcePath)}
                  alt={source.prompt}
                  draggable={false}
                  onLoad={prepareCanvas}
                  onError={() => setImageFailed(true)}
                  className="block h-auto max-h-[56vh] w-auto max-w-full select-none"
                />
                {ready && !imageFailed && (
                  <canvas
                    ref={overlay}
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={finishStroke}
                    onPointerCancel={finishStroke}
                    onLostPointerCapture={finishStroke}
                    aria-label="Mask painting canvas"
                    className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
                  />
                )}
              </div>
            )}
          </div>
          {canvasFailure !== null && (
            <p role="alert" className="text-[11px] text-red-700">
              {canvasFailure}
            </p>
          )}
        </div>

        <aside className="flex min-w-0 flex-col gap-4 border-t border-stone-200/70 p-5 md:border-l md:border-t-0">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-amber-800">
              Edit instruction
            </p>
            <textarea
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
              disabled={generating}
              rows={5}
              aria-label="Edit instruction"
              placeholder="e.g. Replace the painted area with tiny wildflowers."
              className="mt-2 w-full resize-none rounded-2xl border border-stone-300/80 bg-white px-3.5 py-3 text-sm leading-6 text-stone-900 placeholder:text-stone-400 focus:border-amber-500/70 focus:outline-none focus:ring-2 focus:ring-amber-500/15 disabled:opacity-60"
            />
          </div>

          <div className="rounded-2xl border border-stone-200/80 bg-white/55 px-3.5 py-3 text-[11px] leading-5 text-stone-500">
            <p>Only the painted area is offered for change.</p>
            <p className="mt-1">
              {hasMask
                ? "Mask ready. The rest of the image is preserved."
                : "Paint with the brush to create the mask."}
            </p>
            <p className="mt-1">Quality: {generationModeLabel(mode)}</p>
          </div>

          <GenerationStatus state={generationState} />

          <div className="mt-auto">
            <button
              type="button"
              disabled={!canGenerate}
              onClick={() => void submit()}
              className="inline-flex h-11 w-full items-center justify-center rounded-full bg-stone-900 px-5 text-sm font-medium text-stone-50 transition-colors hover:bg-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-2 focus-visible:ring-offset-[#fbf8f2] disabled:cursor-not-allowed disabled:bg-stone-400"
            >
              {generating ? "Generating…" : "Generate edit"}
            </button>
            {!generating && !canGenerate && (
              <p className="mt-2 text-center text-[11px] leading-4 text-stone-400">
                {!hasMask
                  ? "Paint an area first."
                  : instruction.trim().length === 0
                    ? "Add an edit instruction."
                    : "The canvas is still loading."}
              </p>
            )}
          </div>
        </aside>
      </div>
    </Modal>
  );
}
