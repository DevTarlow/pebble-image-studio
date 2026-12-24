import appIcon from "../assets/app-icon.png";
import type { EngineStatus } from "../lib/generation";

interface EnginePill {
  label: "Starting…" | "Generating…" | "Warm" | "Idle" | "Sleeping" | "External";
  description: string;
  dot: string;
  pulse: boolean;
}

function engineLabel(
  status: EngineStatus | null,
  idleUnloadMinutes: number,
): EnginePill {
  if (status === null || !status.running) {
    return {
      label: "Sleeping",
      description: "The engine is not loaded. Its VRAM is free.",
      dot: "bg-slate-400",
      pulse: false,
    };
  }

  if (status.starting) {
    return {
      label: "Starting…",
      description: "The engine is starting and loading its model.",
      dot: "bg-amber-600",
      pulse: true,
    };
  }

  if (status.generating) {
    return {
      label: "Generating…",
      description: "The engine is actively generating an image.",
      dot: "bg-amber-600",
      pulse: true,
    };
  }

  if (status.idleSeconds !== null && status.idleSeconds >= 60) {
    const unit = idleUnloadMinutes === 1 ? "minute" : "minutes";
    return {
      label: "Idle",
      description: `The engine is loaded but hasn't been used for a minute. It sleeps after ${idleUnloadMinutes} ${unit} idle.`,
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
  binsLocked,
  bucketsOpen,
  hasActiveBucket,
  engineStatus,
  engineBusy,
  externalEndpoint,
  idleUnloadMinutes = 5,
  onNewBin,
  onToggleBuckets,
  onFreeVram,
  onOpenSettings,
}: {
  binsLocked: boolean;
  bucketsOpen: boolean;
  hasActiveBucket: boolean;
  engineStatus: EngineStatus | null;
  engineBusy: boolean;
  externalEndpoint: boolean;
  idleUnloadMinutes?: number;
  onNewBin: () => void;
  onToggleBuckets: () => void;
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
    : engineLabel(engineStatus, idleUnloadMinutes);
  const engineRunning = !externalEndpoint && engineStatus?.running === true;

  return (
    <header className="relative z-30 shrink-0 border-b border-slate-200/70 bg-canvas">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 sm:px-6">
        <div className="flex shrink-0 items-center gap-2.5">
          <img
            src={appIcon}
            alt=""
            aria-hidden="true"
            className="size-9 shrink-0 rounded-xl shadow-xs"
          />
          <p className="font-serif text-base font-semibold tracking-tight text-slate-950">
            Pebble
          </p>
        </div>

        <div
          aria-hidden="true"
          className="hidden h-6 w-px bg-slate-200 lg:block"
        />

        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            disabled={binsLocked}
            onClick={onNewBin}
            className="btn-press inline-flex h-9 items-center gap-1 rounded-full border border-slate-300/80 bg-white/70 px-3 text-xs font-medium text-slate-600 hover:border-slate-400 hover:bg-white hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span aria-hidden="true">+</span> New Bucket
          </button>
          <button
            type="button"
            aria-expanded={bucketsOpen}
            aria-controls="bucket-bar"
            onClick={onToggleBuckets}
            className={`btn-press inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
              bucketsOpen || hasActiveBucket
                ? "border-amber-400/80 bg-amber-50/80 text-amber-950 hover:border-amber-500"
                : "border-slate-300/80 bg-white/70 text-slate-600 hover:border-slate-400 hover:bg-white hover:text-slate-900"
            }`}
          >
            {bucketsOpen ? "Hide Buckets" : "View Buckets"}
            {!bucketsOpen && hasActiveBucket && (
              <span
                aria-hidden="true"
                className="surface-enter size-1.5 rounded-full bg-amber-600"
              />
            )}
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className={`size-3.5 shrink-0 opacity-70 transition-transform duration-200 motion-reduce:transition-none ${
                bucketsOpen ? "rotate-180" : "rotate-0"
              }`}
            >
              <path d="M4 6l4 4 4-4" />
            </svg>
          </button>
        </div>

        <div className="ml-auto flex items-center gap-2">
          <div
            className="inline-flex h-9 items-center gap-2 rounded-full border border-slate-300/70 bg-white/70 px-3 text-xs"
            title={engine.description}
          >
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${engine.dot} ${
                engine.pulse ? "animate-pulse motion-reduce:animate-none" : ""
              }`}
            />
            <span className="font-medium text-slate-600">{engine.label}</span>
            {engineRunning && (
              <span className="surface-enter inline-flex items-center gap-2">
                <span aria-hidden="true" className="h-3.5 w-px bg-slate-300/80" />
                <button
                  type="button"
                  disabled={engineBusy}
                  onClick={onFreeVram}
                  title="Stop the engine and release its VRAM now"
                  className="btn-press -mr-1 rounded-full px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {engineBusy ? "Freeing…" : "Free VRAM"}
                </button>
              </span>
            )}
          </div>

          <button
            type="button"
            aria-label="Open settings"
            title="Settings"
            onClick={onOpenSettings}
            className="btn-press group flex size-9 shrink-0 items-center justify-center rounded-full border border-slate-300/80 bg-white/60 text-slate-500 hover:border-slate-400 hover:bg-white hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="size-4 transition-transform duration-300 ease-out motion-safe:group-hover:rotate-[30deg] motion-reduce:transition-none"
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
