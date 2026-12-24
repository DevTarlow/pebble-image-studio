import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { convertFileSrc } from "@tauri-apps/api/core";

import type { ImageGenerationState } from "../hooks/useImageGeneration";
import type { GenerateImageInput } from "../lib/generation";
import { joinPath } from "../lib/studio";
import type { Generation } from "../lib/workspace";
import { GenerationStatus } from "./GenerationStatus";
import { Modal } from "./Modal";

type Point = { x: number; y: number };
type HistorySnapshot = { overlay: ImageData; mask: ImageData };

const MAX_UNDO_STEPS = 15;
const MIN_BRUSH_SIZE = 8;
const MAX_BRUSH_SIZE = 200;
const MASK_PREVIEW_COLOR = "#ef4444";

function getCanvas2D(
  canvas: HTMLCanvasElement | null,
): CanvasRenderingContext2D | null {
  return canvas?.getContext("2d", { willReadFrequently: true }) ?? null;
}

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

function maskHasPaintedPixels(canvas: HTMLCanvasElement | null): boolean {
  if (canvas === null || canvas.width === 0 || canvas.height === 0) {
    return false;
  }
  const context = getCanvas2D(canvas);
  if (context === null) {
    return false;
  }
  const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index]! > 16) {
      return true;
    }
  }
  return false;
}

export function BrushEditModal({
  source,
  workspacePath,
  generationState,
  generate,
  onStop,
  onClose,
}: {
  source: Generation;
  workspacePath: string;
  generationState: ImageGenerationState;
  generate: (input: GenerateImageInput) => Promise<Generation | null>;
  onStop: () => void;
  onClose: () => void;
}) {
  const [ready, setReady] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [tool, setTool] = useState<"brush" | "eraser">("brush");
  const [brushSize, setBrushSize] = useState(48);
  const [hasMask, setHasMask] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [instruction, setInstruction] = useState("");
  const [canvasFailure, setCanvasFailure] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [cursor, setCursor] = useState<{
    x: number;
    y: number;
    scale: number;
  } | null>(null);
  const image = useRef<HTMLImageElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const mask = useRef<HTMLCanvasElement | null>(null);
  const history = useRef<HistorySnapshot[]>([]);
  const redoStack = useRef<HistorySnapshot[]>([]);
  const panning = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const spaceHeld = useRef(false);
  const preparedKey = useRef<string | null>(null);
  const drawing = useRef(false);
  const lastPoint = useRef<Point | null>(null);
  const mounted = useRef(true);

  const generating = generationState.status === "generating";
  const stopping = generating && generationState.stopping;
  const sourcePath = joinPath(workspacePath, source.filename);
  const hasUnsavedWork = hasMask || instruction.trim().length > 0;
  const canGenerate =
    ready &&
    canvasFailure === null &&
    hasMask &&
    instruction.trim().length > 0 &&
    !generating;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const prepareCanvas = useCallback(() => {
    const element = image.current;
    const top = overlay.current;
    if (!element || !top || element.naturalWidth === 0) {
      return;
    }

    const width = element.naturalWidth;
    const height = element.naturalHeight;
    const nextKey = `${source.id}:${source.filename}:${width}x${height}`;
    if (
      preparedKey.current === nextKey &&
      top.width === width &&
      top.height === height &&
      mask.current !== null
    ) {
      return;
    }
    preparedKey.current = nextKey;

    top.width = width;
    top.height = height;
    const topContext = getCanvas2D(top);
    topContext?.clearRect(0, 0, width, height);

    const nextMask = mask.current ?? document.createElement("canvas");
    nextMask.width = width;
    nextMask.height = height;
    const maskContext = getCanvas2D(nextMask);
    if (maskContext !== null) {
      maskContext.globalCompositeOperation = "source-over";
      maskContext.fillStyle = "#000000";
      maskContext.fillRect(0, 0, width, height);
    }
    mask.current = nextMask;
    history.current = [];
    redoStack.current = [];
    drawing.current = false;
    lastPoint.current = null;
    setHasMask(false);
    setCanUndo(false);
    setCanRedo(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setCanvasFailure(
      maskContext === null || topContext === null
        ? "This device couldn't create the painting canvas."
        : null,
    );
    setReady(true);
  }, [source.id, source.filename]);

  useLayoutEffect(() => {
    const element = image.current;
    if (element?.complete && element.naturalWidth > 0) {
      prepareCanvas();
    }
  }, [prepareCanvas]);

  const undo = useCallback(() => {
    if (generating || drawing.current) {
      return;
    }
    const previous = history.current.pop();
    if (previous === undefined) {
      return;
    }
    const top = overlay.current;
    const maskCanvas = mask.current;
    const topContext = getCanvas2D(top);
    const maskContext = getCanvas2D(maskCanvas);
    if (top && maskCanvas && topContext && maskContext) {
      redoStack.current.push({
        overlay: topContext.getImageData(0, 0, top.width, top.height),
        mask: maskContext.getImageData(0, 0, maskCanvas.width, maskCanvas.height),
      });
      if (redoStack.current.length > MAX_UNDO_STEPS) {
        redoStack.current.shift();
      }
    }
    topContext?.putImageData(previous.overlay, 0, 0);
    maskContext?.putImageData(previous.mask, 0, 0);
    setCanUndo(history.current.length > 0);
    setCanRedo(redoStack.current.length > 0);
    setHasMask(maskHasPaintedPixels(maskCanvas));
  }, [generating]);

  const redo = useCallback(() => {
    if (generating || drawing.current) {
      return;
    }
    const next = redoStack.current.pop();
    if (next === undefined) {
      return;
    }
    const top = overlay.current;
    const maskCanvas = mask.current;
    const topContext = getCanvas2D(top);
    const maskContext = getCanvas2D(maskCanvas);
    if (top && maskCanvas && topContext && maskContext) {
      history.current.push({
        overlay: topContext.getImageData(0, 0, top.width, top.height),
        mask: maskContext.getImageData(0, 0, maskCanvas.width, maskCanvas.height),
      });
    }
    topContext?.putImageData(next.overlay, 0, 0);
    maskContext?.putImageData(next.mask, 0, 0);
    setCanUndo(history.current.length > 0);
    setCanRedo(redoStack.current.length > 0);
    setHasMask(maskHasPaintedPixels(maskCanvas));
  }, [generating]);

  const submit = useCallback(async () => {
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

    await generate({
      prompt: instruction.trim(),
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
  }, [canGenerate, generate, instruction, source, sourcePath]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const inTextInput =
        target !== null &&
        (target.tagName === "TEXTAREA" ||
          target.tagName === "INPUT" ||
          target.isContentEditable);

      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        if (canGenerate) {
          event.preventDefault();
          void submit();
        }
        return;
      }
      if (inTextInput || generating) {
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "z" &&
        !event.shiftKey
      ) {
        if (history.current.length > 0) {
          event.preventDefault();
          undo();
        }
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        ((event.key.toLowerCase() === "z" && event.shiftKey) ||
          event.key.toLowerCase() === "y")
      ) {
        if (redoStack.current.length > 0) {
          event.preventDefault();
          redo();
        }
        return;
      }
      if (event.code === "Space") {
        event.preventDefault();
        spaceHeld.current = true;
        return;
      }
      if (event.key === "b" || event.key === "B") {
        setTool("brush");
      } else if (event.key === "e" || event.key === "E") {
        setTool("eraser");
      } else if (event.key === "[") {
        setBrushSize((current) => Math.max(MIN_BRUSH_SIZE, current - 8));
      } else if (event.key === "]") {
        setBrushSize((current) => Math.min(MAX_BRUSH_SIZE, current + 8));
      }
    }
    function onKeyUp(event: KeyboardEvent) {
      if (event.code === "Space") {
        spaceHeld.current = false;
        panning.current = null;
      }
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [canGenerate, generating, submit, undo, redo]);

  function pushSnapshot() {
    const top = overlay.current;
    const maskCanvas = mask.current;
    const topContext = getCanvas2D(top);
    const maskContext = getCanvas2D(maskCanvas);
    if (
      top === null ||
      maskCanvas === null ||
      topContext === null ||
      maskContext === null
    ) {
      return;
    }
    history.current.push({
      overlay: topContext.getImageData(0, 0, top.width, top.height),
      mask: maskContext.getImageData(0, 0, maskCanvas.width, maskCanvas.height),
    });
    if (history.current.length > MAX_UNDO_STEPS) {
      history.current.shift();
    }
    redoStack.current = [];
    setCanUndo(true);
    setCanRedo(false);
  }

  function location(event: ReactPointerEvent<HTMLCanvasElement>): Point {
    const element = event.currentTarget;
    const bounds = element.getBoundingClientRect();
    return {
      x: ((event.clientX - bounds.left) / bounds.width) * element.width,
      y: ((event.clientY - bounds.top) / bounds.height) * element.height,
    };
  }

  function updateCursor(event: ReactPointerEvent<HTMLCanvasElement>) {
    const element = event.currentTarget;
    const bounds = element.getBoundingClientRect();
    if (bounds.width === 0 || element.width === 0) {
      setCursor(null);
      return;
    }
    // The cursor element lives inside the CSS-scaled wrapper, so convert
    // getBoundingClientRect() screen coordinates back to unscaled wrapper space.
    const unscaledWidth = bounds.width / zoom;
    setCursor({
      x: (event.clientX - bounds.left) / zoom,
      y: (event.clientY - bounds.top) / zoom,
      scale: unscaledWidth / element.width,
    });
  }

  function draw(from: Point, to: Point) {
    const topContext = getCanvas2D(overlay.current);
    const maskContext = getCanvas2D(mask.current);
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
      // Paint opaque red on the canvas and apply uniform translucency via
      // CSS opacity so overlapping strokes never stack into blotches.
      paintSegment(
        topContext,
        from,
        to,
        brushSize,
        MASK_PREVIEW_COLOR,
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
    if (
      (event.pointerType === "mouse" && event.button === 1) ||
      spaceHeld.current
    ) {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      panning.current = {
        startX: event.clientX,
        startY: event.clientY,
        origX: pan.x,
        origY: pan.y,
      };
      return;
    }
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    pushSnapshot();
    const point = location(event);
    drawing.current = true;
    lastPoint.current = point;
    updateCursor(event);
    draw(point, point);
    if (tool === "brush") {
      setHasMask(true);
    }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (panning.current !== null) {
      event.preventDefault();
      const dx = event.clientX - panning.current.startX;
      const dy = event.clientY - panning.current.startY;
      setPan({ x: panning.current.origX + dx, y: panning.current.origY + dy });
      return;
    }
    updateCursor(event);
    if (!drawing.current) {
      return;
    }
    event.preventDefault();
    const point = location(event);
    draw(lastPoint.current ?? point, point);
    lastPoint.current = point;
  }

  function finishStroke() {
    if (panning.current !== null) {
      panning.current = null;
      return;
    }
    if (!drawing.current) {
      return;
    }
    drawing.current = false;
    lastPoint.current = null;
    if (mounted.current) {
      setHasMask(maskHasPaintedPixels(mask.current));
    }
  }

  function clearMask() {
    if (drawing.current || generating || !hasMask) {
      return;
    }
    pushSnapshot();
    const top = overlay.current;
    if (top !== null) {
      getCanvas2D(top)?.clearRect(0, 0, top.width, top.height);
    }
    const maskCanvas = mask.current;
    if (maskCanvas !== null) {
      const context = getCanvas2D(maskCanvas);
      if (context !== null) {
        context.globalCompositeOperation = "source-over";
        context.fillStyle = "#000000";
        context.fillRect(0, 0, maskCanvas.width, maskCanvas.height);
      }
    }
    setHasMask(false);
    setCanvasFailure(null);
  }

  function handleRequestClose(): boolean {
    if (generating) {
      return false;
    }
    if (hasUnsavedWork && !confirmDiscard) {
      setConfirmDiscard(true);
      return false;
    }
    return true;
  }

  const cursorDiameter =
    cursor !== null ? Math.max(4, brushSize * cursor.scale) : 0;

  return (
    <Modal
      title="Brush Edit"
      subtitle="Paint the area you want to change, then describe the edit."
      onClose={onClose}
      onRequestClose={handleRequestClose}
      closedBy={generating || hasUnsavedWork ? "none" : "any"}
      width="max-w-5xl"
    >
      {confirmDiscard && !generating && (
        <div
          role="alert"
          className="surface-enter flex flex-wrap items-center justify-between gap-3 border-b border-amber-200/80 bg-amber-50/90 px-5 py-3 text-xs text-amber-950 sm:px-6"
        >
          <p className="font-medium">
            Discard your painted mask and edit instruction?
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="btn-press rounded-full border border-red-300 bg-white px-3 py-1.5 font-medium text-red-700 hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
            >
              Discard
            </button>
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmDiscard(false)}
              className="btn-press rounded-full bg-slate-900 px-3 py-1.5 font-medium text-slate-50 hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              Keep editing
            </button>
          </div>
        </div>
      )}

      <div className="grid md:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="flex flex-col gap-3 p-4 sm:p-5">
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="flex h-9 items-center rounded-full border border-slate-300/80 bg-slate-100/70 p-0.5"
              role="group"
              aria-label="Brush tool"
            >
              <button
                type="button"
                disabled={generating}
                aria-pressed={tool === "brush"}
                title="Brush (B)"
                onClick={() => setTool("brush")}
                className={`btn-press h-8 rounded-full px-3.5 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50 ${
                  tool === "brush"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                Brush
              </button>
              <button
                type="button"
                disabled={generating}
                aria-pressed={tool === "eraser"}
                title="Eraser (E)"
                onClick={() => setTool("eraser")}
                className={`btn-press h-8 rounded-full px-3.5 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50 ${
                  tool === "eraser"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                Eraser
              </button>
            </div>

            <label
              title="Brush size ([ and ] keys)"
              className="flex h-9 items-center gap-2 rounded-full border border-slate-300/80 bg-white/60 px-3 text-xs text-slate-500"
            >
              Size
              <input
                type="range"
                min={MIN_BRUSH_SIZE}
                max={MAX_BRUSH_SIZE}
                step={2}
                value={brushSize}
                disabled={generating}
                onChange={(event) => setBrushSize(Number(event.target.value))}
                className="w-24 accent-amber-700"
              />
              <span className="w-9 text-right tabular-nums">
                {brushSize}px
              </span>
            </label>

            <button
              type="button"
              disabled={generating || !canUndo}
              onClick={undo}
              title="Undo last stroke (Ctrl/Cmd+Z)"
              className="btn-press h-9 rounded-full border border-slate-300/80 bg-white/60 px-3.5 text-xs font-medium text-slate-600 hover:border-slate-400 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-40"
            >
              Undo
            </button>

            <button
              type="button"
              disabled={generating || !canRedo}
              onClick={redo}
              title="Redo (Ctrl/Cmd+Shift+Z)"
              className="btn-press h-9 rounded-full border border-slate-300/80 bg-white/60 px-3.5 text-xs font-medium text-slate-600 hover:border-slate-400 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-40"
            >
              Redo
            </button>

            {zoom > 1 && (
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
                title="Reset zoom and pan"
                className="surface-enter btn-press h-9 rounded-full border border-slate-300/80 bg-white/60 px-3 text-xs font-medium tabular-nums text-slate-600 hover:border-slate-400 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
              >
                {Math.round(zoom * 100)}% ↺
              </button>
            )}

            <button
              type="button"
              disabled={generating || !hasMask}
              onClick={clearMask}
              className="btn-press h-9 rounded-full border border-slate-300/80 bg-white/60 px-3.5 text-xs font-medium text-slate-600 hover:border-slate-400 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-40"
            >
              Clear
            </button>
          </div>

          <div
            onWheel={(event) => {
              event.preventDefault();
              const delta = event.deltaY < 0 ? 0.25 : -0.25;
              setZoom((current) => {
                const next = Math.min(4, Math.max(1, Number((current + delta).toFixed(2))));
                if (next === 1) {
                  setPan({ x: 0, y: 0 });
                }
                return next;
              });
            }}
            className="flex flex-1 items-center justify-center overflow-hidden rounded-3xl border border-slate-200/80 bg-brush-deck p-3"
          >
            {imageFailed ? (
              <div className="flex min-h-64 items-center justify-center px-6 text-center text-sm text-slate-500">
                The source PNG is missing from the workspace folder.
              </div>
            ) : (
              <div
                className="relative inline-block max-w-full origin-center"
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                }}
              >
                <div
                  className={`${
                    source.isRgba ? "checkerboard" : "bg-slate-200/70"
                  } relative overflow-hidden rounded-2xl border border-white/80 shadow-[0_18px_45px_-24px_rgba(45,34,20,0.55)]`}
                >
                  <img
                    ref={image}
                    src={convertFileSrc(sourcePath)}
                    alt={source.prompt}
                    width={source.width}
                    height={source.height}
                    draggable={false}
                    onLoad={prepareCanvas}
                    onError={() => setImageFailed(true)}
                    className="block h-auto max-h-[56vh] w-auto max-w-full select-none"
                  />
                  {/* Keep the overlay canvas mounted so prepareCanvas can
                      size it immediately when the image loads. */}
                  <canvas
                    ref={overlay}
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={finishStroke}
                    onPointerCancel={finishStroke}
                    onLostPointerCapture={finishStroke}
                    onPointerLeave={() => {
                      if (!drawing.current) {
                        setCursor(null);
                      }
                    }}
                    aria-label="Mask painting canvas"
                    className={`absolute inset-0 h-full w-full touch-none ${
                      !ready
                        ? "pointer-events-none opacity-0"
                        : generating
                          ? "cursor-wait opacity-55"
                          : "cursor-none opacity-55"
                    }`}
                  />
                  {!ready && (
                    <div
                      role="status"
                      className="absolute inset-0 flex items-center justify-center bg-slate-100/70 text-xs font-medium text-slate-600"
                    >
                      Loading image…
                    </div>
                  )}
                </div>
                {cursor !== null && ready && !generating && (
                  <span
                    aria-hidden="true"
                    style={{
                      width: `${cursorDiameter}px`,
                      height: `${cursorDiameter}px`,
                      left: `${cursor.x}px`,
                      top: `${cursor.y}px`,
                    }}
                    className={`pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-[0_0_0_1px_rgba(15,23,42,0.45)] ${
                      tool === "eraser"
                        ? "border-white bg-white/25"
                        : "border-red-400 bg-red-400/20"
                    }`}
                  />
                )}
              </div>
            )}
          </div>
          {canvasFailure !== null && (
            <p role="alert" className="text-xs text-red-700">
              {canvasFailure}
            </p>
          )}
        </div>

        <aside className="flex min-w-0 flex-col gap-4 border-t border-slate-200/70 p-5 md:border-l md:border-t-0">
          <div>
            <label
              htmlFor="brush-edit-instruction"
              className="text-xs font-medium text-slate-500"
            >
              Edit instruction
            </label>
            <textarea
              id="brush-edit-instruction"
              autoFocus
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
              disabled={generating}
              rows={5}
              placeholder="e.g. Replace the painted area with tiny wildflowers."
              className="mt-1.5 w-full resize-none rounded-2xl border border-slate-300/80 bg-white px-3.5 py-3 text-sm leading-6 text-slate-900 placeholder:text-slate-400 focus:border-amber-500/70 focus:outline-none focus:ring-2 focus:ring-amber-500/15 disabled:opacity-60"
            />
          </div>

          <div className="rounded-2xl border border-slate-200/80 bg-white/55 px-3.5 py-3 text-xs leading-5 text-slate-500">
            <p>Only the painted area is changed. Brush edits use your image as a reference, so they need 10 GB of free GPU memory.</p>
            <p className="mt-1">
              {hasMask
                ? "Mask ready. The rest of the image is preserved."
                : "Paint with the brush to create the mask."}
            </p>
            <p className="mt-1.5 text-[11px] text-slate-400">
              Shortcuts: B brush · E eraser · [ ] size · Ctrl+Z/Y undo/redo · Scroll zoom · Space+drag pan · Ctrl+Enter generate
            </p>
          </div>

          <GenerationStatus state={generationState} />

          <div className="mt-auto flex flex-col gap-2">
            {generating && (
              <button
                type="button"
                disabled={stopping}
                onClick={onStop}
                className="surface-enter btn-press inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-full border border-red-300/80 bg-white/80 px-4 text-xs font-medium text-red-700 hover:border-red-400 hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden="true"
                  className="size-3"
                >
                  <rect x="6" y="6" width="12" height="12" rx="2" />
                </svg>
                {stopping ? "Stopping…" : "Stop"}
              </button>
            )}
            <button
              type="button"
              disabled={!canGenerate}
              onClick={() => void submit()}
              className="btn-press inline-flex h-11 w-full items-center justify-center rounded-full bg-slate-900 px-5 text-sm font-medium text-slate-50 hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:bg-slate-400"
            >
              {generating ? "Generating…" : "Generate edit"}
            </button>
            {!generating && !canGenerate && (
              <p className="mt-1 text-center text-xs leading-4 text-slate-400">
                {!ready
                  ? "The canvas is still loading."
                  : !hasMask
                    ? "Paint an area first."
                    : "Add an edit instruction."}
              </p>
            )}
          </div>
        </aside>
      </div>
    </Modal>
  );
}
