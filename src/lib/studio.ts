import type { GenerationMode } from "./workspace";

export const ASPECT_RATIOS = [
  { id: "1:1", label: "1:1", name: "Square", width: 1024, height: 1024 },
  { id: "16:9", label: "16:9", name: "Wide", width: 1344, height: 768 },
  { id: "9:16", label: "9:16", name: "Tall", width: 768, height: 1344 },
  { id: "4:3", label: "4:3", name: "Classic", width: 1152, height: 864 },
  { id: "3:4", label: "3:4", name: "Portrait", width: 864, height: 1152 },
] as const;

export type AspectRatio = (typeof ASPECT_RATIOS)[number];
export type AspectRatioId = AspectRatio["id"];

export interface LoraAttachment {
  path: string;
  weight: number;
}

export function aspectRatioById(id: AspectRatioId): AspectRatio {
  return ASPECT_RATIOS.find((ratio) => ratio.id === id) ?? ASPECT_RATIOS[0];
}

export function aspectRatioForSize(
  width: number,
  height: number,
): AspectRatioId | null {
  return (
    ASPECT_RATIOS.find(
      (ratio) => ratio.width === width && ratio.height === height,
    )?.id ?? null
  );
}

export function joinPath(root: string, name: string): string {
  const separator = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  return /[\\/]$/.test(root) ? `${root}${name}` : `${root}${separator}${name}`;
}

export function fileNameFromPath(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function isSupportedImagePath(path: string): boolean {
  return /\.(png|jpe?g|webp)$/i.test(path);
}

export function generationModeLabel(mode: GenerationMode): string {
  return mode === "turbo" ? "Turbo" : "Legacy · High Quality";
}

export function formatCreatedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

/** Custom drag-and-drop payload type for moving gallery images into buckets. */
export const GENERATION_DRAG_TYPE = "application/x-pebble-generations";

export interface DraggedGenerationRef {
  id: number;
  binId: number | null;
}

export function parseDraggedGenerations(
  data: DataTransfer,
): DraggedGenerationRef[] {
  const raw = data.getData(GENERATION_DRAG_TYPE);
  if (raw.length === 0) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (entry): entry is DraggedGenerationRef =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as DraggedGenerationRef).id === "number" &&
        ((entry as DraggedGenerationRef).binId === null ||
          typeof (entry as DraggedGenerationRef).binId === "number"),
    );
  } catch {
    return [];
  }
}
