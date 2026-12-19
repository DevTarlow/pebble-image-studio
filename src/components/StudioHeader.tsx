import type { EngineStatus } from "../lib/generation";
import type { Bin } from "../lib/workspace";

interface EnginePill {
  label: "Warm" | "Idle" | "Sleeping" | "External";
  description: string;
  dot: string;
  pulse: boolean;
}

function engineLabel(status: EngineStatus | null): EnginePill {
  if (status === null || !status.running) {
    return {
      label: "Sleeping",
      description: "The engine is not loaded. Its VRAM is free.",
      dot: "bg-stone-400",
      pulse: false,
    };
  }

  if (status.starting || status.generating) {
    return {
      label: "Warm",
      description: status.starting
        ? "The engine is starting and loading its model."
        : "The engine is actively generating an image.",
      dot: "bg-amber-600",
      pulse: true,
    };
  }

  if (status.idleSeconds !== null && status.idleSeconds >= 60) {
    return {
      label: "Idle",
      description:
        "The engine is loaded but hasn't been used for a minute. It sleeps after five minutes idle.",
      dot: "bg-amber-400",
      pulse: false,
    };
  }

  return {
    label: "Warm",
    description: "The engine is loaded and ready for the next image.",
    dot: "bg-amber-600",
    pulse: false,
  };
}

export function StudioHeader({
  bins,
  activeBinId,
  binsLocked,
  engineStatus,
  engineBusy,
  externalEndpoint,
  onSelectBin,
  onNewBin,
  onFreeVram,
  onOpenSettings,
}: {
  bins: Bin[];
  activeBinId: number | null;
  binsLocked: boolean;
  engineStatus: EngineStatus | null;
  engineBusy: boolean;
  externalEndpoint: boolean;
  onSelectBin: (binId: number | null) => void;
  onNewBin: () => void;
  onFreeVram: () => void;
  onOpenSettings: () => void;
}) {
  const engine: EnginePill = externalEndpoint
    ? {
        label: "External",
        description:
          "Generations go to your custom endpoint. The built-in engine is not used.",
        dot: "bg-sky-600",
        pulse: false,
      }
    : engineLabel(engineStatus);
  const engineRunning = !externalEndpoint && engineStatus?.running === true;

  return (
    <header className="relative z-30 shrink-0 border-b border-stone-200/70 bg-[#f8f3ea]/90 backdrop-blur">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 sm:px-6">
        <div className="flex shrink-0 items-center gap-2.5">
          <div
            aria-hidden="true"
            className="grid size-9 shrink-0 place-items-center rounded-2xl bg-[#3e352c] shadow-sm"
          >
            <div className="size-[18px] rounded-[48%_52%_46%_54%] bg-[#f3e9db]" />
          </div>
          <p className="font-serif text-base font-semibold tracking-tight text-stone-950">
            Pebble
          </p>
        </div>

        <div
          aria-hidden="true"
          className="hidden h-6 w-px bg-stone-200 lg:block"
        />

        <div className="flex min-w-0 items-center gap-2">
          <span className="hidden text-[10px] font-semibold uppercase tracking-[0.16em] text-stone-400 md:inline">
            Project bin
          </span>
          <label className="sr-only" htmlFor="studio-bin">
            Project bin
          </label>
          <select
            id="studio-bin"
            value={activeBinId === null ? "all" : String(activeBinId)}
            disabled={binsLocked}
            onChange={(event) =>
              onSelectBin(
                event.target.value === "all" ? null : Number(event.target.value),
              )
            }
            className="h-9 w-36 truncate rounded-full border border-stone-300/80 bg-white/70 px-3 text-xs font-medium text-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50 sm:w-44"
          >
            <option value="all">All images</option>
            {bins.map((bin) => (
              <option key={bin.id} value={String(bin.id)}>
                {bin.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={binsLocked}
            onClick={onNewBin}
            className="inline-flex h-9 items-center gap-1 rounded-full border border-stone-300/80 bg-white/70 px-3 text-xs font-medium text-stone-600 transition-colors hover:border-stone-400 hover:text-stone-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span aria-hidden="true">+</span> New Bin
          </button>
        </div>

        <div className="ml-auto flex items-center gap-2">
          <div
            className="flex items-center gap-2 rounded-full border border-stone-200/80 bg-white/60 py-1.5 pl-3 pr-1.5 shadow-sm"
            title={engine.description}
          >
            <span
              aria-hidden="true"
              className={`size-2 rounded-full ${engine.dot} ${
                engine.pulse ? "animate-pulse motion-reduce:animate-none" : ""
              }`}
            />
            <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-stone-600">
              {engine.label}
            </span>
            <button
              type="button"
              disabled={!engineRunning || engineBusy}
              onClick={onFreeVram}
              title={
                externalEndpoint
                  ? "The custom endpoint manages its own engine."
                  : engineRunning
                  ? "Stop the engine and release its VRAM now"
                  : "The engine is already sleeping."
              }
              className="rounded-full bg-white/85 px-2.5 py-1 text-[11px] font-medium text-stone-700 shadow-sm transition-colors hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {engineBusy ? "Freeing…" : "Free VRAM"}
            </button>
          </div>

          <button
            type="button"
            aria-label="Open settings"
            title="Settings"
            onClick={onOpenSettings}
            className="flex size-9 shrink-0 items-center justify-center rounded-full border border-stone-300/80 bg-white/60 text-stone-500 transition-colors hover:border-stone-400 hover:bg-white hover:text-stone-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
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
              <circle cx="12" cy="12" r="3.2" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6h.09A1.65 1.65 0 0 0 10.6 3V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
