import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { convertFileSrc } from "@tauri-apps/api/core";

import { copyImageFileToClipboard } from "../lib/clipboard";
import { describeCommandFailure, type CommandFailure } from "../lib/errors";
import { GENERATION_DRAG_TYPE, joinPath } from "../lib/studio";
import {
  batchDeleteGenerations,
  batchMoveGenerations,
  deleteGeneration,
  ensureGenerationThumbnail,
  openWorkspaceFolder,
  reorderGenerations,
  revealWorkspaceFile,
  updateGeneration,
  type Bin,
  type Generation,
} from "../lib/workspace";
import { InlineError } from "./InlineError";
import { Modal } from "./Modal";

const MASONRY_GAP = 12;
const MASONRY_ROW = 1;
const GALLERY_PAGE_SIZE = 36; // 6 x 6 images per page

const CARD_ACTION_BUTTON =
  "btn-press pointer-events-auto flex items-center justify-center rounded-full bg-white/95 text-slate-800 shadow-sm hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-50";

type GallerySize = "small" | "medium" | "large";
type GallerySort = "newest" | "oldest" | "custom";

const GALLERY_SIZES: readonly GallerySize[] = ["small", "medium", "large"];
const GALLERY_SORTS: readonly GallerySort[] = ["newest", "oldest", "custom"];
const SIZE_STORAGE_KEY = "pebble:gallery-size";
const SORT_STORAGE_KEY = "pebble:gallery-sort";

function loadPreference<T extends string>(
  key: string,
  fallback: T,
  allowed: readonly T[],
): T {
  try {
    const stored = window.localStorage.getItem(key);
    if (stored !== null && (allowed as readonly string[]).includes(stored)) {
      return stored as T;
    }
  } catch {
    // Storage can be unavailable; fall back to the default.
  }
  return fallback;
}

function savePreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable; the in-memory state still applies.
  }
}

function columnCountForWidth(width: number, size: GallerySize): number {
  if (size === "small") {
    if (width >= 1024) {
      return 6;
    }
    if (width >= 640) {
      return 4;
    }
    return 3;
  }
  if (size === "large") {
    if (width >= 1024) {
      return 3;
    }
    if (width >= 640) {
      return 2;
    }
    return 1;
  }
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
  binName,
  workspacePath,
  columnWidth,
  actionsDisabled,
  referenceLimitReached,
  selectionActive,
  selected,
  onToggleSelect,
  onToggleFavorite,
  onOpen,
  onReusePrompt,
  onUseReference,
  onBrushEdit,
  onDragStart,
  onDragEndCard,
  onContextMenuCard,
  dropEdge,
  onDragOverCard,
  onDragLeaveCard,
  onDropOnCard,
  onKeyboardMove,
  brushDisabled,
}: {
  generation: Generation;
  binName: string | null;
  workspacePath: string;
  columnWidth: number;
  actionsDisabled: boolean;
  referenceLimitReached: boolean;
  selectionActive: boolean;
  selected: boolean;
  onToggleSelect: (id: number) => void;
  onToggleFavorite: (generation: Generation) => void;
  onOpen: (generation: Generation) => void;
  onReusePrompt: (generation: Generation) => void;
  onUseReference: (generation: Generation) => void;
  onBrushEdit: (generation: Generation) => void;
  onDragStart: (event: DragEvent, generation: Generation) => void;
  onDragEndCard: () => void;
  onContextMenuCard: (event: React.MouseEvent, generation: Generation) => void;
  dropEdge: "before" | "after" | null;
  onDragOverCard: (event: DragEvent, generation: Generation) => void;
  onDragLeaveCard: (generation: Generation) => void;
  onDropOnCard: (event: DragEvent, generation: Generation) => void;
  onKeyboardMove: (generation: Generation, direction: -1 | 1) => void;
  brushDisabled: boolean;
}) {
  const filePath = joinPath(workspacePath, generation.filename);
  const fullSrc = convertFileSrc(filePath);
  const [thumbnailSrc, setThumbnailSrc] = useState<string | null>(null);
  const [thumbFailed, setThumbFailed] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const copyTimer = useRef<number | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current);
      }
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setThumbnailSrc(null);
    setThumbFailed(false);
    ensureGenerationThumbnail(generation.filename)
      .then((relative) => {
        if (alive) {
          setThumbnailSrc(convertFileSrc(joinPath(workspacePath, relative)));
        }
      })
      .catch(() => {
        // Thumbnails are an optimization; fall back to the full PNG if unavailable.
        if (alive) {
          setThumbFailed(true);
        }
      });
    return () => {
      alive = false;
    };
  }, [generation.filename, workspacePath]);

  const displaySrc = thumbnailSrc ?? (thumbFailed ? fullSrc : null);

  useEffect(() => {
    const img = imgRef.current;
    setImageLoaded(Boolean(displaySrc && img?.complete && img.naturalWidth > 0));
  }, [displaySrc]);

  const imageHeight =
    columnWidth > 0 && generation.width > 0
      ? (columnWidth * generation.height) / generation.width
      : 0;
  const rowSpan = imageHeight > 0 ? rowSpanForHeight(imageHeight) : 1;
  const preview = generation.prompt.length > 72
    ? `${generation.prompt.slice(0, 72)}…`
    : generation.prompt;
  // Narrow cards (small thumbnails) get slightly smaller action buttons so
  // the hover row stays on one even line instead of wrapping.
  const compactActions = columnWidth > 0 && columnWidth < 175;
  const actionButtonSize = compactActions ? "size-7" : "size-8";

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
    <article
      className={`group relative gallery-card ${
        dragging ? "opacity-40" : ""
      } ${!actionsDisabled ? "cursor-grab active:cursor-grabbing" : ""}`}
      style={{ gridRowEnd: `span ${rowSpan}` }}
      draggable={!actionsDisabled}
      onDragStart={(event) => {
        setDragging(true);
        onDragStart(event, generation);
      }}
      onDragEnd={() => {
        setDragging(false);
        onDragEndCard();
      }}
      onDragOver={(event) => onDragOverCard(event, generation)}
      onDragLeave={() => onDragLeaveCard(generation)}
      onDrop={(event) => onDropOnCard(event, generation)}
      onContextMenu={(event) => onContextMenuCard(event, generation)}
      onKeyDown={(event) => {
        if (actionsDisabled || !event.altKey) {
          return;
        }
        if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
          event.preventDefault();
          onKeyboardMove(generation, -1);
        } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
          event.preventDefault();
          onKeyboardMove(generation, 1);
        }
      }}
    >
      {dropEdge !== null && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-y-1 z-30 w-1 rounded-full bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.75)] ${
            dropEdge === "before" ? "-left-2" : "-right-2"
          }`}
        />
      )}
      <div
        className={`relative overflow-hidden rounded-2xl border bg-white/60 shadow-[0_12px_35px_-24px_rgba(62,51,38,0.5)] ${
          selected
            ? "border-amber-500 ring-2 ring-amber-500/50"
            : "border-white/70"
        }`}
      >
        <button
          type="button"
          onClick={() => {
            if (selectionActive) {
              onToggleSelect(generation.id);
            } else {
              onOpen(generation);
            }
          }}
          aria-label={
            selectionActive
              ? `${selected ? "Deselect" : "Select"} image: ${preview}`
              : `Open image: ${preview}`
          }
          style={{ aspectRatio: `${generation.width} / ${generation.height}` }}
          className={`${
            generation.isRgba ? "checkerboard" : "bg-slate-100/80"
          } block w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-600`}
        >
          {displaySrc !== null && (
            <img
              ref={imgRef}
              src={displaySrc}
              alt={generation.prompt}
              width={generation.width}
              height={generation.height}
              loading="lazy"
              decoding="async"
              draggable={false}
              data-loaded={imageLoaded}
              onLoad={() => setImageLoaded(true)}
              onError={() => {
                if (thumbnailSrc !== null) {
                  setThumbnailSrc(null);
                  setThumbFailed(true);
                }
              }}
              className="img-fade block h-full w-full object-cover transition-[opacity,transform] duration-300 ease-out group-hover:scale-[1.025] motion-reduce:transition-opacity"
            />
          )}
        </button>

        <label
          className={`absolute left-2 top-2 z-10 flex size-7 items-center justify-center rounded-full bg-white/90 shadow-sm transition-opacity ${
            selectionActive
              ? "opacity-100"
              : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"
          }`}
        >
          <input
            type="checkbox"
            checked={selected}
            onChange={() => onToggleSelect(generation.id)}
            aria-label={`Select image: ${preview}`}
            className="size-4 accent-amber-700"
          />
        </label>

        <button
          type="button"
          onClick={() => onToggleFavorite(generation)}
          aria-pressed={generation.isFavorite}
          aria-label={
            generation.isFavorite
              ? `Unstar image: ${preview}`
              : `Star image: ${preview}`
          }
          title={generation.isFavorite ? "Remove from starred" : "Star image"}
          className={`absolute left-10 top-2 z-10 flex size-7 items-center justify-center rounded-full bg-white/90 shadow-sm transition-opacity focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
            generation.isFavorite
              ? "text-amber-500 opacity-100"
              : "pointer-events-none text-slate-400 opacity-0 hover:text-amber-500 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"
          }`}
        >
          <svg
            viewBox="0 0 24 24"
            fill={generation.isFavorite ? "currentColor" : "none"}
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="size-3.5"
          >
            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
          </svg>
        </button>

        {binName !== null && (
          <span className="pointer-events-none absolute right-2 top-2 z-10 inline-flex max-w-[65%] items-center gap-1 rounded-full bg-white/95 py-1 pl-2 pr-2.5 text-[11px] font-medium text-slate-700 shadow-sm transition-opacity duration-200 group-hover:opacity-0 group-focus-within:opacity-0">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="size-3 shrink-0"
            >
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            </svg>
            <span className="truncate">{binName}</span>
          </span>
        )}
        <span role="status" className="sr-only">
          {copyStatus === "copied"
            ? "Image copied to clipboard"
            : copyStatus === "failed"
              ? "Copying the image to the clipboard failed"
              : ""}
        </span>

        <div
          className={`pointer-events-none absolute inset-x-0 bottom-0 flex flex-nowrap items-center justify-center bg-gradient-to-t from-slate-950/80 via-slate-950/45 to-transparent pb-2.5 pt-10 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-opacity ${
            compactActions ? "gap-1 px-1.5" : "gap-1.5 px-2.5"
          } ${
            copyStatus !== "idle"
              ? "opacity-100 motion-safe:translate-y-0"
              : "opacity-0 motion-safe:translate-y-1.5 group-hover:opacity-100 group-focus-within:opacity-100 motion-safe:group-hover:translate-y-0 motion-safe:group-focus-within:translate-y-0"
          }`}
        >
          <button
            type="button"
            onClick={() => void copyImage()}
            aria-label={`Copy image to clipboard: ${preview}`}
            title="Copy image to clipboard"
            className={`${CARD_ACTION_BUTTON} ${actionButtonSize} ${
              copyStatus === "copied"
                ? "text-emerald-600"
                : copyStatus === "failed"
                  ? "text-red-600"
                  : ""
            }`}
          >
            {copyStatus === "copied" ? (
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="size-4"
              >
                <path d="M20 6L9 17l-5-5" />
              </svg>
            ) : copyStatus === "failed" ? (
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
                className="size-4"
              >
                <path d="M18 6L6 18M6 6l12 12" />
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
                className="size-4"
              >
                <rect x="9" y="9" width="12" height="12" rx="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            )}
          </button>
          <button
            type="button"
            disabled={actionsDisabled}
            onClick={() => onReusePrompt(generation)}
            title={
              actionsDisabled
                ? "Wait for the current generation to finish."
                : "Reuse prompt"
            }
            aria-label={`Reuse prompt: ${preview}`}
            className={`${CARD_ACTION_BUTTON} ${actionButtonSize}`}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="size-4"
            >
              <path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              <path d="M8 8h8M8 12h5" />
            </svg>
          </button>
          <button
            type="button"
            disabled={actionsDisabled || referenceLimitReached}
            onClick={() => onUseReference(generation)}
            title={
              referenceLimitReached
                ? "Reference limit reached for this GPU."
                : "Use as reference"
            }
            aria-label={`Use as reference: ${preview}`}
            className={`${CARD_ACTION_BUTTON} ${actionButtonSize}`}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="size-4"
            >
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <circle cx="9" cy="9" r="2" />
              <path d="M21 15l-5-5L5 21" />
            </svg>
          </button>
          <button
            type="button"
            disabled={actionsDisabled || brushDisabled}
            onClick={() => onBrushEdit(generation)}
            title={
              brushDisabled
                ? "Wait for the current generation to finish."
                : "Brush edit"
            }
            aria-label={`Brush edit: ${preview}`}
            className={`${CARD_ACTION_BUTTON} ${actionButtonSize}`}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="size-4"
            >
              <path d="m9.06 11.9 8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08" />
              <path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z" />
            </svg>
          </button>
        </div>
      </div>
    </article>
  );
}

export function Gallery({
  generations,
  bins,
  status,
  failure,
  workspacePath,
  onRetry,
  onChanged,
  onOpen,
  onReusePrompt,
  onUseReference,
  onBrushEdit,
  onShowAllImages,
  onOrderedChange,
  actionsDisabled,
  brushDisabled,
  referenceLimitReached,
  activeBinId,
  activeBinName,
  lastGeneratedTick,
}: {
  generations: Generation[];
  bins: Bin[];
  status: "loading" | "ready" | "failed";
  failure: CommandFailure | null;
  workspacePath: string;
  onRetry: () => void;
  onChanged: () => void;
  onOpen: (generation: Generation) => void;
  onReusePrompt: (generation: Generation) => void;
  onUseReference: (generation: Generation) => void;
  onBrushEdit: (generation: Generation) => void;
  onShowAllImages: () => void;
  onOrderedChange?: (ordered: Generation[]) => void;
  actionsDisabled: boolean;
  brushDisabled: boolean;
  referenceLimitReached: boolean;
  activeBinId: number | null;
  activeBinName: string | null;
  lastGeneratedTick: number;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const [columnCount, setColumnCount] = useState(2);
  const [columnWidth, setColumnWidth] = useState(0);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState<GallerySize>(() =>
    loadPreference(SIZE_STORAGE_KEY, "medium", GALLERY_SIZES),
  );
  const [sort, setSort] = useState<GallerySort>(() =>
    loadPreference(SORT_STORAGE_KEY, "newest", GALLERY_SORTS),
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [filterFavorites, setFilterFavorites] = useState(false);
  const [filterTransparent, setFilterTransparent] = useState(false);
  const [filterEdits, setFilterEdits] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(
    new Set<number>(),
  );
  const [movingSelected, setMovingSelected] = useState(false);
  const [moveTarget, setMoveTarget] = useState("");
  const [moveFailure, setMoveFailure] = useState<CommandFailure | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [deleteFailure, setDeleteFailure] = useState<CommandFailure | null>(
    null,
  );
  const [dropTarget, setDropTarget] = useState<{
    id: number;
    edge: "before" | "after";
  } | null>(null);
  const [localOrder, setLocalOrder] = useState<number[] | null>(null);
  const [reorderAnnouncement, setReorderAnnouncement] = useState("");
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    generation: Generation;
  } | null>(null);
  const draggedIdsRef = useRef<number[]>([]);
  const announceTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (contextMenu === null) {
      return;
    }
    const close = () => setContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setContextMenu(null);
      }
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("blur", close);
    };
  }, [contextMenu]);

  function openContextMenu(event: React.MouseEvent, target: Generation) {
    event.preventDefault();
    const menuWidth = 196;
    const menuHeight = 290;
    const x = Math.min(event.clientX, window.innerWidth - menuWidth - 8);
    const y = Math.min(event.clientY, window.innerHeight - menuHeight - 8);
    setContextMenu({
      x: Math.max(8, x),
      y: Math.max(8, y),
      generation: target,
    });
  }

  useEffect(() => {
    setLocalOrder(null);
  }, [generations]);

  useEffect(() => {
    return () => {
      if (announceTimerRef.current !== null) {
        window.clearTimeout(announceTimerRef.current);
      }
    };
  }, []);

  function announceReorder(message: string) {
    setReorderAnnouncement("");
    if (announceTimerRef.current !== null) {
      window.clearTimeout(announceTimerRef.current);
    }
    announceTimerRef.current = window.setTimeout(() => {
      setReorderAnnouncement(message);
      announceTimerRef.current = null;
    }, 30);
  }

  useEffect(() => {
    setPage(1);
  }, [activeBinId, sort, searchQuery, filterFavorites, filterTransparent, filterEdits]);

  useEffect(() => {
    setSelectedIds(new Set<number>());
    setConfirmOpen(false);
    setMoveFailure(null);
  }, [activeBinId]);

  useEffect(() => {
    setSelectedIds((current) => {
      if (current.size === 0) {
        return current;
      }
      const present = new Set(generations.map((generation) => generation.id));
      const next = new Set([...current].filter((id) => present.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [generations]);

  const selectionActive = selectedIds.size > 0;

  useEffect(() => {
    if (!selectionActive) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") {
        return;
      }
      if (
        document.querySelector("dialog[open]") !== null ||
        document.querySelector(".popover-surface") !== null
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setSelectedIds(new Set<number>());
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [selectionActive]);
  const binNames = new Map(bins.map((bin) => [bin.id, bin.name]));
  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    filterFavorites ||
    filterTransparent ||
    filterEdits;
  const ordered = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const filtered = generations.filter((entry) => {
      if (filterFavorites && !entry.isFavorite) {
        return false;
      }
      if (filterTransparent && !entry.isRgba) {
        return false;
      }
      if (filterEdits && entry.parentId === null) {
        return false;
      }
      if (
        query.length > 0 &&
        !entry.prompt.toLowerCase().includes(query) &&
        !String(entry.seed).includes(query)
      ) {
        return false;
      }
      return true;
    });
    const sorted = [...filtered];
    if (sort === "newest") {
      sorted.sort((a, b) => {
        if (a.createdAt !== b.createdAt) {
          return a.createdAt < b.createdAt ? 1 : -1;
        }
        return b.id - a.id;
      });
    } else if (sort === "oldest") {
      sorted.sort((a, b) => {
        if (a.createdAt !== b.createdAt) {
          return a.createdAt > b.createdAt ? 1 : -1;
        }
        return a.id - b.id;
      });
    } else if (localOrder !== null) {
      const rank = new Map(localOrder.map((id, index) => [id, index]));
      sorted.sort((a, b) => {
        const ra = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
        const rb = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
        if (ra !== rb) {
          return ra - rb;
        }
        return b.id - a.id;
      });
    } else {
      sorted.sort((a, b) => {
        const aNull = a.sortOrder === null ? 0 : 1;
        const bNull = b.sortOrder === null ? 0 : 1;
        if (aNull !== bNull) {
          return aNull - bNull;
        }
        if (a.sortOrder !== null && b.sortOrder !== null && a.sortOrder !== b.sortOrder) {
          return a.sortOrder - b.sortOrder;
        }
        if (a.createdAt !== b.createdAt) {
          return a.createdAt < b.createdAt ? 1 : -1;
        }
        return b.id - a.id;
      });
    }
    const favorites: Generation[] = [];
    const others: Generation[] = [];
    for (const entry of sorted) {
      if (entry.isFavorite) {
        favorites.push(entry);
      } else {
        others.push(entry);
      }
    }
    return [...favorites, ...others];
  }, [
    generations,
    sort,
    localOrder,
    searchQuery,
    filterFavorites,
    filterTransparent,
    filterEdits,
  ]);
  const totalPages = Math.max(
    1,
    Math.ceil(ordered.length / GALLERY_PAGE_SIZE),
  );
  const pageStart = (page - 1) * GALLERY_PAGE_SIZE;
  const pageItems = ordered.slice(pageStart, pageStart + GALLERY_PAGE_SIZE);
  const allPageSelected =
    pageItems.length > 0 && pageItems.every((item) => selectedIds.has(item.id));

  useEffect(() => {
    onOrderedChange?.(ordered);
  }, [ordered, onOrderedChange]);

  useEffect(() => {
    if (lastGeneratedTick === 0) {
      return;
    }
    const targetPage = sort === "oldest" ? totalPages : 1;
    setPage(targetPage);
    window.requestAnimationFrame(() => {
      const reduceMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      const anchor = sort === "oldest" ? bottomRef.current : topRef.current;
      anchor?.scrollIntoView({
        block: sort === "oldest" ? "end" : "start",
        behavior: reduceMotion ? "auto" : "smooth",
      });
    });
    // Only jump when a new generation completes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastGeneratedTick]);

  useEffect(() => {
    // Deletions or a new sort can shrink the page count below the current page.
    if (page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalPages]);

  function goToPage(next: number) {
    const clamped = Math.min(Math.max(1, next), totalPages);
    if (clamped === page) {
      return;
    }
    setPage(clamped);
    topRef.current?.scrollIntoView({ block: "start" });
  }

  function changeSize(next: GallerySize) {
    setSize(next);
    savePreference(SIZE_STORAGE_KEY, next);
  }

  function changeSort(next: GallerySort) {
    setSort(next);
    savePreference(SORT_STORAGE_KEY, next);
  }

  function toggleSelect(id: number) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function handleDragStart(event: DragEvent, generation: Generation) {
    if (actionsDisabled) {
      event.preventDefault();
      return;
    }
    // Dragging a selected card moves the whole selection; any other card
    // drags alone.
    const ids =
      selectionActive && selectedIds.has(generation.id)
        ? [...selectedIds]
        : [generation.id];
    draggedIdsRef.current = ids;
    const payload = ids.map((id) => ({
      id,
      binId: generations.find((entry) => entry.id === id)?.binId ?? null,
    }));
    event.dataTransfer.setData(GENERATION_DRAG_TYPE, JSON.stringify(payload));
    event.dataTransfer.effectAllowed = "move";
  }

  function handleDragEndCard() {
    draggedIdsRef.current = [];
    setDropTarget(null);
  }

  function acceptsCardDrag(event: DragEvent): boolean {
    return (
      !actionsDisabled &&
      Array.from(event.dataTransfer.types).includes(GENERATION_DRAG_TYPE)
    );
  }

  function handleDragOverCard(event: DragEvent, target: Generation) {
    if (!acceptsCardDrag(event)) {
      return;
    }
    const draggedIds = draggedIdsRef.current;
    if (draggedIds.length === 0 || draggedIds.includes(target.id)) {
      setDropTarget(null);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const edge: "before" | "after" =
      event.clientX < rect.left + rect.width / 2 ? "before" : "after";
    setDropTarget((current) =>
      current !== null && current.id === target.id && current.edge === edge
        ? current
        : { id: target.id, edge },
    );
  }

  function handleDragLeaveCard(target: Generation) {
    setDropTarget((current) => (current?.id === target.id ? null : current));
  }

  async function persistNewOrder(nextIds: number[], announcement: string) {
    setLocalOrder(nextIds);
    changeSort("custom");
    setMoveFailure(null);
    announceReorder(announcement);
    try {
      await reorderGenerations(nextIds);
      onChanged();
    } catch (error: unknown) {
      setLocalOrder(null);
      setMoveFailure(describeCommandFailure(error));
    }
  }

  async function handleDropOnCard(event: DragEvent, target: Generation) {
    event.preventDefault();
    const edge =
      dropTarget?.id === target.id ? dropTarget.edge : "before";
    setDropTarget(null);
    const draggedIds =
      draggedIdsRef.current.length > 0
        ? draggedIdsRef.current
        : [];
    draggedIdsRef.current = [];
    if (actionsDisabled || draggedIds.length === 0 || draggedIds.includes(target.id)) {
      return;
    }

    const byId = new Map(generations.map((entry) => [entry.id, entry]));
    const draggedSet = new Set(draggedIds);
    const orderedIds = ordered.map((entry) => entry.id);
    const movingIds = orderedIds.filter((id) => draggedSet.has(id));
    if (movingIds.length === 0) {
      return;
    }

    // Keep starred items grouped at the top when dragging across the boundary.
    const remaining = orderedIds.filter((id) => !draggedSet.has(id));
    let insertIndex = remaining.indexOf(target.id);
    if (insertIndex === -1) {
      return;
    }
    if (edge === "after") {
      insertIndex += 1;
    }

    const firstMoving = byId.get(movingIds[0]!);
    if (firstMoving !== undefined) {
      const targetEntry = byId.get(target.id);
      if (targetEntry !== undefined && firstMoving.isFavorite !== targetEntry.isFavorite) {
        const favCount = remaining.filter((id) => byId.get(id)?.isFavorite === true).length;
        insertIndex = favCount;
      }
    }

    const nextVisible = [...remaining];
    nextVisible.splice(insertIndex, 0, ...movingIds);

    // If filters are active, merge the reordered visible items back with hidden items.
    const visibleSet = new Set(nextVisible);
    const fullIds = hasActiveFilters
      ? [
          ...nextVisible,
          ...generations
            .map((entry) => entry.id)
            .filter((id) => !visibleSet.has(id)),
        ]
      : nextVisible;

    const currentIds = ordered.map((entry) => entry.id);
    if (
      nextVisible.length === currentIds.length &&
      nextVisible.every((id, index) => id === currentIds[index])
    ) {
      return;
    }

    await persistNewOrder(
      fullIds,
      movingIds.length === 1
        ? `Moved image to position ${insertIndex + 1} of ${nextVisible.length}.`
        : `Moved ${movingIds.length} images.`,
    );
  }

  async function handleKeyboardMove(target: Generation, direction: -1 | 1) {
    const orderedIds = ordered.map((entry) => entry.id);
    const index = orderedIds.indexOf(target.id);
    const swapIndex = index + direction;
    if (index === -1 || swapIndex < 0 || swapIndex >= orderedIds.length) {
      return;
    }
    const neighbor = ordered[swapIndex];
    if (neighbor === undefined || neighbor.isFavorite !== target.isFavorite) {
      announceReorder(
        target.isFavorite
          ? "Starred images stay at the top."
          : "Unstar an image to move it below starred ones, or star this image to move it up.",
      );
      return;
    }
    const nextVisible = [...orderedIds];
    nextVisible[index] = neighbor.id;
    nextVisible[swapIndex] = target.id;
    const visibleSet = new Set(nextVisible);
    const fullIds = hasActiveFilters
      ? [
          ...nextVisible,
          ...generations
            .map((entry) => entry.id)
            .filter((id) => !visibleSet.has(id)),
        ]
      : nextVisible;
    await persistNewOrder(
      fullIds,
      `Moved image to position ${swapIndex + 1} of ${nextVisible.length}.`,
    );
  }

  function toggleSelectPage() {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (allPageSelected) {
        for (const item of pageItems) {
          next.delete(item.id);
        }
      } else {
        for (const item of pageItems) {
          next.add(item.id);
        }
      }
      return next;
    });
  }

  async function toggleFavorite(target: Generation) {
    try {
      await updateGeneration(target.id, { isFavorite: !target.isFavorite });
      onChanged();
    } catch (error: unknown) {
      setMoveFailure(describeCommandFailure(error));
    }
  }

  async function moveSelectedToBucket(value: string) {
    if (value === "" || selectedIds.size === 0 || movingSelected) {
      return;
    }
    const targetBinId = value === "unfiled" ? null : Number(value);
    setMovingSelected(true);
    setMoveTarget("");
    setMoveFailure(null);
    let moved = 0;
    try {
      moved = await batchMoveGenerations([...selectedIds], targetBinId);
    } catch (error: unknown) {
      setMoveFailure(describeCommandFailure(error));
    }
    setMovingSelected(false);
    if (moved > 0) {
      setSelectedIds(new Set<number>());
      onChanged();
    }
  }

  async function deleteSelected() {
    setDeleting(true);
    setDeleteFailure(null);
    let failed = false;
    try {
      await batchDeleteGenerations([...selectedIds], true);
    } catch (error: unknown) {
      failed = true;
      setDeleteFailure(describeCommandFailure(error));
    }
    setDeleting(false);
    setSelectedIds(new Set<number>());
    onChanged();
    if (!failed) {
      setConfirmOpen(false);
    }
  }

  useLayoutEffect(() => {
    const element = gridRef.current;
    if (element === null) {
      return;
    }
    const measure = (width: number) => {
      const cols = columnCountForWidth(width, size);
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
  }, [generations.length, size, activeBinId, page]);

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
      <div className="surface-enter flex min-h-[55vh] items-center justify-center">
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
              : "This bucket is still empty."}
          </h2>
          <p className="mt-3 max-w-md text-sm leading-6 text-slate-600">
            {activeBinId === null
              ? "Write a prompt below, then press Generate. Your PNGs will land here, ready to reuse, reference, or brush-edit."
              : "Generate an image while this bucket is open, or move existing images here from All images."}
          </p>
          {activeBinId !== null && (
            <button
              type="button"
              onClick={onShowAllImages}
              className="mt-5 inline-flex items-center justify-center rounded-full border border-slate-300/80 bg-white/80 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              Show all images
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div ref={topRef}>
      <div className="mb-4 flex items-end justify-between gap-4">
        <div>
          <h2 className="mt-1 font-serif text-3xl font-medium tracking-tight text-slate-950">
            {activeBinName ?? "All images"}
            <span className="ml-2 align-middle text-sm font-sans font-normal tracking-normal tabular-nums text-slate-400">
              {hasActiveFilters
                ? `${ordered.length} of ${generations.length}`
                : generations.length}
            </span>
          </h2>
        </div>
        {selectionActive ? (
          <div key="selection" className="surface-enter flex flex-wrap items-center justify-end gap-2">
            <span className="text-[13px] tabular-nums text-slate-500">
              {selectedIds.size} selected
            </span>
            <button
              type="button"
              onClick={toggleSelectPage}
              className="rounded-full px-2.5 py-1 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              {allPageSelected ? "Deselect page" : "Select page"}
            </button>
            <select
              aria-label="Move selected images to bucket"
              value={moveTarget}
              disabled={actionsDisabled || movingSelected}
              onChange={(event) => void moveSelectedToBucket(event.target.value)}
              className="h-8 rounded-full border border-slate-300/80 bg-white/80 px-3 text-xs font-medium text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
            >
              <option value="">
                {movingSelected ? "Moving…" : "Move to…"}
              </option>
              <option value="unfiled">Remove from bucket</option>
              {bins.map((bin) => (
                <option key={bin.id} value={String(bin.id)}>
                  {bin.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set<number>())}
              className="rounded-full px-2.5 py-1 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={() => {
                setPendingCount(selectedIds.size);
                setDeleteFailure(null);
                setConfirmOpen(true);
              }}
              title={
                actionsDisabled
                  ? "Wait for the current generation to finish."
                  : `Delete ${selectedIds.size} selected ${
                      selectedIds.size === 1 ? "image" : "images"
                    }`
              }
              aria-label={`Delete ${selectedIds.size} selected ${
                selectedIds.size === 1 ? "image" : "images"
              }`}
              className="flex size-9 items-center justify-center rounded-full text-red-600 transition-colors hover:bg-red-50 hover:text-red-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="size-4"
              >
                <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" />
              </svg>
            </button>
          </div>
        ) : (
          <div key="controls" className="surface-enter flex items-center gap-2">
            <div
              role="group"
              aria-label="Thumbnail size"
              className="flex items-center rounded-full border border-slate-300/80 bg-white/70 p-0.5"
            >
              {GALLERY_SIZES.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={size === option}
                  onClick={() => changeSize(option)}
                  title={
                    option === "small"
                      ? "Small thumbnails"
                      : option === "medium"
                        ? "Medium thumbnails"
                        : "Large thumbnails"
                  }
                  className={`btn-press h-7 rounded-full px-2 text-[11px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
                    size === option
                      ? "bg-slate-900 text-slate-50"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {option === "small" ? "S" : option === "medium" ? "M" : "L"}
                </button>
              ))}
            </div>
            <div
              role="group"
              aria-label="Sort order"
              className="flex items-center rounded-full border border-slate-300/80 bg-white/70 p-0.5"
            >
              {GALLERY_SORTS.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={sort === option}
                  onClick={() => changeSort(option)}
                  title={
                    option === "custom"
                      ? "Custom order — drag images or press Alt+Arrow keys to reorder"
                      : undefined
                  }
                  className={`btn-press h-7 rounded-full px-2.5 text-[11px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
                    sort === option
                      ? "bg-slate-900 text-slate-50"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {option === "newest"
                    ? "Newest"
                    : option === "oldest"
                      ? "Oldest"
                      : "Custom"}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void openWorkspaceFolder()}
              aria-label="Open workspace folder"
              title="Open workspace folder"
              className="btn-press flex size-8 items-center justify-center rounded-full border border-slate-300/80 bg-white/70 text-slate-500 hover:border-slate-400 hover:bg-white hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="size-4"
              >
                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
              </svg>
            </button>
          </div>
        )}
      </div>
      <span role="status" aria-live="polite" className="sr-only">
        {reorderAnnouncement}
      </span>
      {moveFailure !== null && (
        <div className="mb-3">
          <InlineError failure={moveFailure} />
        </div>
      )}
      {!selectionActive && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Search prompts or seeds…"
            aria-label="Search gallery prompts or seeds"
            className="h-8 w-full min-w-44 max-w-xs rounded-full border border-slate-300/80 bg-white/75 px-3.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-amber-500/70 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500/15"
          />
          <button
            type="button"
            aria-pressed={filterFavorites}
            onClick={() => setFilterFavorites((v) => !v)}
            className={`btn-press h-8 rounded-full border px-3 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
              filterFavorites
                ? "border-amber-400/80 bg-amber-50 text-amber-950"
                : "border-slate-300/80 bg-white/70 text-slate-600 hover:border-slate-400 hover:text-slate-900"
            }`}
          >
            ★ Starred
          </button>
          <button
            type="button"
            aria-pressed={filterTransparent}
            onClick={() => setFilterTransparent((v) => !v)}
            className={`btn-press h-8 rounded-full border px-3 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
              filterTransparent
                ? "border-amber-400/80 bg-amber-50 text-amber-950"
                : "border-slate-300/80 bg-white/70 text-slate-600 hover:border-slate-400 hover:text-slate-900"
            }`}
          >
            Transparent
          </button>
          <button
            type="button"
            aria-pressed={filterEdits}
            onClick={() => setFilterEdits((v) => !v)}
            className={`btn-press h-8 rounded-full border px-3 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
              filterEdits
                ? "border-amber-400/80 bg-amber-50 text-amber-950"
                : "border-slate-300/80 bg-white/70 text-slate-600 hover:border-slate-400 hover:text-slate-900"
            }`}
          >
            Brush edits
          </button>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setFilterFavorites(false);
                setFilterTransparent(false);
                setFilterEdits(false);
              }}
              className="surface-enter rounded-full px-2.5 py-1 text-xs font-medium text-slate-500 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              Clear filters
            </button>
          )}
        </div>
      )}
      {hasActiveFilters && ordered.length === 0 ? (
        <div className="surface-enter rounded-3xl border border-dashed border-slate-300/90 bg-surface/60 px-6 py-12 text-center">
          <p className="text-sm font-medium text-slate-700">
            No images match your current search or filters.
          </p>
        </div>
      ) : (
      <div
        key={`${activeBinId ?? "all"}-${page}`}
        ref={gridRef}
        className={`surface-enter grid gap-3 transition-opacity duration-150 ${
          status === "loading" ? "opacity-60 pointer-events-none" : "opacity-100"
        }`}
        style={{
          gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`,
          gridAutoRows: `${MASONRY_ROW}px`,
        }}
      >
        {pageItems.map((generation) => (
          <GalleryCard
            key={generation.id}
            generation={generation}
            binName={
              generation.binId === null
                ? null
                : (binNames.get(generation.binId) ?? null)
            }
            workspacePath={workspacePath}
            columnWidth={columnWidth}
            actionsDisabled={actionsDisabled}
            referenceLimitReached={referenceLimitReached}
            selectionActive={selectionActive}
            selected={selectedIds.has(generation.id)}
            onToggleSelect={toggleSelect}
            onToggleFavorite={(target) => void toggleFavorite(target)}
            onOpen={onOpen}
            onReusePrompt={onReusePrompt}
            onUseReference={onUseReference}
            onBrushEdit={onBrushEdit}
            onDragStart={handleDragStart}
            onDragEndCard={handleDragEndCard}
            onContextMenuCard={openContextMenu}
            dropEdge={dropTarget?.id === generation.id ? dropTarget.edge : null}
            onDragOverCard={handleDragOverCard}
            onDragLeaveCard={handleDragLeaveCard}
            onDropOnCard={(event, target) => void handleDropOnCard(event, target)}
            onKeyboardMove={(target, direction) =>
              void handleKeyboardMove(target, direction)
            }
            brushDisabled={brushDisabled}
          />
        ))}
      </div>
      )}
      {totalPages > 1 && (
        <div className="mt-5 flex items-center justify-center gap-3">
          <button
            type="button"
            disabled={page === 1}
            onClick={() => goToPage(page - 1)}
            aria-label="Previous page"
            className="btn-press inline-flex items-center gap-1 rounded-full border border-slate-300 bg-white/70 px-3.5 py-2 text-xs font-medium text-slate-700 hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="size-3.5"
            >
              <path d="M15 6l-6 6 6 6" />
            </svg>
            Prev
          </button>
          <span
            aria-live="polite"
            className="text-[13px] tabular-nums text-slate-500"
          >
            Page {page} of {totalPages}
          </span>
          <button
            type="button"
            disabled={page === totalPages}
            onClick={() => goToPage(page + 1)}
            aria-label="Next page"
            className="btn-press inline-flex items-center gap-1 rounded-full border border-slate-300 bg-white/70 px-3.5 py-2 text-xs font-medium text-slate-700 hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Next
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="size-3.5"
            >
              <path d="M9 6l6 6-6 6" />
            </svg>
          </button>
        </div>
      )}

      {contextMenu !== null && (
        <div
          role="menu"
          aria-label="Image actions"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onPointerDown={(event) => event.stopPropagation()}
          className="surface-enter fixed z-50 w-48 rounded-2xl border border-slate-200 bg-raised p-1.5 text-xs shadow-[0_18px_45px_-16px_rgba(30,22,12,0.45)]"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = contextMenu.generation;
              setContextMenu(null);
              onOpen(target);
            }}
            className="flex w-full items-center rounded-xl px-3 py-2 text-left font-medium text-slate-800 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none"
          >
            Open details
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = contextMenu.generation;
              setContextMenu(null);
              void copyImageFileToClipboard(workspacePath, target.filename);
            }}
            className="flex w-full items-center rounded-xl px-3 py-2 text-left text-slate-700 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none"
          >
            Copy image
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={actionsDisabled}
            onClick={() => {
              const target = contextMenu.generation;
              setContextMenu(null);
              onReusePrompt(target);
            }}
            className="flex w-full items-center rounded-xl px-3 py-2 text-left text-slate-700 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none disabled:opacity-40"
          >
            Reuse prompt
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={actionsDisabled || referenceLimitReached}
            onClick={() => {
              const target = contextMenu.generation;
              setContextMenu(null);
              onUseReference(target);
            }}
            className="flex w-full items-center rounded-xl px-3 py-2 text-left text-slate-700 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none disabled:opacity-40"
          >
            Use as reference
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={actionsDisabled || brushDisabled}
            onClick={() => {
              const target = contextMenu.generation;
              setContextMenu(null);
              onBrushEdit(target);
            }}
            className="flex w-full items-center rounded-xl px-3 py-2 text-left text-slate-700 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none disabled:opacity-40"
          >
            Brush edit
          </button>
          <div className="my-1 h-px bg-slate-200/80" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = contextMenu.generation;
              setContextMenu(null);
              void toggleFavorite(target);
            }}
            className="flex w-full items-center rounded-xl px-3 py-2 text-left text-slate-700 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none"
          >
            {contextMenu.generation.isFavorite ? "Unstar image" : "Star image"}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = contextMenu.generation;
              setContextMenu(null);
              void revealWorkspaceFile(target.filename);
            }}
            className="flex w-full items-center rounded-xl px-3 py-2 text-left text-slate-700 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none"
          >
            Reveal in folder
          </button>
          <div className="my-1 h-px bg-slate-200/80" />
          <button
            type="button"
            role="menuitem"
            disabled={actionsDisabled}
            onClick={() => {
              const target = contextMenu.generation;
              setContextMenu(null);
              void deleteGeneration({ id: target.id, deleteFile: true })
                .then(() => {
                  announceReorder("Moved image to Trash.");
                  onChanged();
                })
                .catch((error: unknown) =>
                  setMoveFailure(describeCommandFailure(error)),
                );
            }}
            className="flex w-full items-center rounded-xl px-3 py-2 text-left text-red-700 hover:bg-red-50 focus:bg-red-50 focus:outline-none disabled:opacity-40"
          >
            Move to Trash
          </button>
        </div>
      )}

      {confirmOpen && (
        <Modal
          title={`Move ${pendingCount} ${
            pendingCount === 1 ? "image" : "images"
          } to Trash?`}
          subtitle="You can restore removed PNGs from your Trash / Recycle Bin."
          onClose={() => {
            if (!deleting) {
              setConfirmOpen(false);
            }
          }}
          width="max-w-md"
        >
          <div className="p-5 sm:p-6">
            <p className="text-sm leading-6 text-slate-600">
              The selected records will be removed from Pebble and their PNG
              files moved to your Trash / Recycle Bin.
            </p>
            {deleteFailure !== null && (
              <div className="mt-3">
                <InlineError failure={deleteFailure} />
              </div>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                autoFocus
                disabled={deleting}
                onClick={() => setConfirmOpen(false)}
                className="rounded-full border border-slate-300/80 bg-white/70 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting || selectedIds.size === 0}
                onClick={() => void deleteSelected()}
                className="rounded-full bg-red-700 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {deleting
                  ? "Removing…"
                  : `Move ${pendingCount} to Trash`}
              </button>
            </div>
          </div>
        </Modal>
      )}
      <div ref={bottomRef} />
    </div>
  );
}
