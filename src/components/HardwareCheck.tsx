import { useEffect, useState, type ReactNode } from "react";

import { describeCommandFailure } from "../lib/errors";
import { probeHardware, type HardwareReport } from "../lib/hardware";

const GIB = 1024 ** 3;

type ProbeState =
  | { status: "checking" }
  | { status: "ready"; report: HardwareReport }
  | { status: "failed"; message: string; hint: string | null };

const PRIMARY_BUTTON =
  "inline-flex items-center justify-center rounded-full bg-stone-900 px-5 py-2.5 text-sm font-medium text-stone-50 transition-colors hover:bg-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-2 focus-visible:ring-offset-[#fffdf9]";
const SECONDARY_BUTTON =
  "inline-flex items-center justify-center rounded-full border border-stone-300 bg-white/60 px-4 py-2 text-sm font-medium text-stone-700 transition-colors hover:border-stone-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-2 focus-visible:ring-offset-[#fffdf9]";

export function HardwareCheck({ children }: { children?: ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ProbeState>({ status: "checking" });

  useEffect(() => {
    let active = true;

    probeHardware()
      .then((report) => {
        if (active) {
          setState({ status: "ready", report });
        }
      })
      .catch((error: unknown) => {
        if (active) {
          const failure = describeCommandFailure(error);
          setState({ status: "failed", ...failure });
        }
      });

    return () => {
      active = false;
    };
  }, [attempt]);

  function retry() {
    setState({ status: "checking" });
    setAttempt((current) => current + 1);
  }

  return (
    <main className="relative min-h-screen overflow-hidden bg-[#f6f1e7] text-stone-900">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-40 -top-44 size-[28rem] rounded-full bg-[#eadbc5]/80 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-56 -left-36 size-[26rem] rounded-full bg-[#efe1cf]/90 blur-3xl"
      />

      <div className="relative mx-auto flex min-h-screen w-full max-w-3xl flex-col px-5 py-8 sm:px-8 sm:py-12">
        <header className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div
              aria-hidden="true"
              className="grid size-10 shrink-0 place-items-center rounded-2xl bg-[#3e352c] shadow-sm"
            >
              <div className="size-5 rounded-[48%_52%_46%_54%] bg-[#f3e9db]" />
            </div>
            <div>
              <p className="font-serif text-lg font-semibold leading-tight tracking-tight">
                Pebble Image Studio
              </p>
              <p className="text-xs text-stone-500">Local image studio</p>
            </div>
          </div>
          <span className="hidden rounded-full border border-stone-300/80 bg-white/50 px-3 py-1 text-[11px] font-medium tracking-wide text-stone-600 sm:inline-flex">
            Setup check
          </span>
        </header>

        <section className="flex flex-1 items-center py-8">
          <div className="w-full overflow-hidden rounded-[28px] border border-stone-200/80 bg-[#fffdf9]/90 p-6 shadow-[0_28px_90px_-52px_rgba(62,53,44,0.5)] backdrop-blur sm:p-10">
            {state.status === "checking" && <CheckingState />}
            {state.status === "ready" &&
              (state.report.supported ? (
                <SupportedState report={state.report} onRetry={retry}>
                  {children}
                </SupportedState>
              ) : (
                <UnsupportedState report={state.report} onRetry={retry} />
              ))}
            {state.status === "failed" && (
              <FailedState
                message={state.message}
                hint={state.hint}
                onRetry={retry}
              />
            )}
          </div>
        </section>

        <footer className="flex items-center justify-between gap-4 text-xs text-stone-500">
          <p>The hardware check runs locally.</p>
          <p className="hidden sm:block">Version 0.1</p>
        </footer>
      </div>
    </main>
  );
}

function CheckingState() {
  return (
    <div role="status" aria-live="polite">
      <Eyebrow>Hardware check</Eyebrow>
      <div className="mt-6 flex items-start gap-4">
        <span
          aria-hidden="true"
          className="mt-1 size-8 shrink-0 animate-spin rounded-full border-2 border-stone-200 border-t-amber-700 motion-reduce:animate-none"
        />
        <div>
          <h1 className="font-serif text-3xl font-medium tracking-tight text-stone-950 sm:text-4xl">
            Checking your hardware
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-6 text-stone-600">
            Looking for an NVIDIA GPU and enough VRAM to keep your desktop
            responsive.
          </p>
        </div>
      </div>
    </div>
  );
}

function SupportedState({
  report,
  onRetry,
  children,
}: {
  report: HardwareReport;
  onRetry: () => void;
  children?: ReactNode;
}) {
  const { gpu, tier } = report;

  if (!report.supported || gpu === null || tier === null) {
    return (
      <FailedState
        message="The hardware result was incomplete."
        hint={null}
        onRetry={onRetry}
      />
    );
  }

  return (
    <div>
      <Eyebrow>Hardware check</Eyebrow>
      <h1 className="mt-3 font-serif text-3xl font-medium tracking-tight text-stone-950 sm:text-4xl">
        This PC meets the hardware requirements.
      </h1>
      <p className="mt-3 max-w-xl text-sm leading-6 text-stone-600">
        We found an NVIDIA GPU with enough VRAM. A slice of it stays outside the
        generation budget so your desktop keeps room to breathe.
      </p>

      <dl className="mt-7 grid gap-px overflow-hidden rounded-2xl border border-stone-200 bg-stone-200 sm:grid-cols-2">
        <Stat className="sm:col-span-2" label="Graphics card" value={gpu.name} />
        <Stat label="VRAM" value={formatGigabytes(gpu.vramBytes)} />
        <Stat
          label="System RAM"
          value={
            report.ramBytes === null
              ? "Unavailable"
              : formatGigabytes(report.ramBytes)
          }
        />
        <Stat label="Hardware tier" value={`${tier.label} tier`} />
        <Stat label="Turbo model" value={tier.turboQuant} mono />
        <Stat
          label="Reference images"
          value={`Up to ${tier.maxReferences}`}
        />
        <Stat label="Generation cap" value={formatGigabytes(tier.maxVramBytes)} />
      </dl>

      <div className="mt-5 flex gap-3 rounded-2xl border border-amber-200/80 bg-amber-50/70 p-4">
        <span
          aria-hidden="true"
          className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-amber-700 text-amber-50"
        >
          <svg viewBox="0 0 20 20" fill="none" className="size-3.5">
            <path
              d="M4.5 10.5l3.2 3.2 7.8-7.8"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
        <div>
          <p className="text-sm font-medium text-stone-900">
            {formatGigabytes(tier.headroomBytes)} stays outside the generation
            budget
          </p>
          <p className="mt-1 text-xs leading-5 text-stone-600">
            Image generation is capped at {formatGigabytes(tier.maxVramBytes)},
            so your desktop keeps room to stay responsive while images render.
          </p>
        </div>
      </div>

      {children}

      <div className="mt-7 flex flex-wrap items-center justify-end gap-3 border-t border-stone-200/70 pt-5">
        <button type="button" className={SECONDARY_BUTTON} onClick={onRetry}>
          Check again
        </button>
      </div>
    </div>
  );
}

function UnsupportedState({
  report,
  onRetry,
}: {
  report: HardwareReport;
  onRetry: () => void;
}) {
  const message =
    report.blocking?.message ??
    "This PC does not meet the current hardware requirements.";

  return (
    <div>
      <Eyebrow>Hardware check</Eyebrow>
      <h1 className="mt-3 font-serif text-3xl font-medium tracking-tight text-stone-950 sm:text-4xl">
        Hardware Not Supported Yet
      </h1>
      <p className="mt-3 max-w-xl text-sm leading-6 text-stone-600">{message}</p>

      <div className="mt-7 rounded-2xl border border-stone-200 bg-stone-50/80 p-5">
        <p className="text-sm font-medium text-stone-900">
          What the studio needs in v1
        </p>
        <ul className="mt-3 space-y-2.5 text-sm text-stone-600">
          <Requirement>An NVIDIA GPU with a working driver</Requirement>
          <Requirement>At least 6 GB of VRAM</Requirement>
          <Requirement>Windows or Linux</Requirement>
          <Requirement>16 GB or more of system RAM is recommended</Requirement>
        </ul>
      </div>

      <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-stone-200/70 pt-5">
        <p className="text-xs text-stone-500">
          Install or update the NVIDIA driver, then check again.
        </p>
        <button type="button" className={PRIMARY_BUTTON} onClick={onRetry}>
          Check again
        </button>
      </div>
    </div>
  );
}

function FailedState({
  message,
  hint,
  onRetry,
}: {
  message: string;
  hint: string | null;
  onRetry: () => void;
}) {
  return (
    <div role="alert">
      <Eyebrow>Hardware check</Eyebrow>
      <h1 className="mt-3 font-serif text-3xl font-medium tracking-tight text-stone-950 sm:text-4xl">
        We couldn&rsquo;t check your hardware.
      </h1>
      <p className="mt-3 max-w-xl text-sm leading-6 text-stone-600">{message}</p>
      {hint !== null && (
        <p className="mt-2 max-w-xl text-sm leading-6 text-stone-500">{hint}</p>
      )}
      <div className="mt-7 border-t border-stone-200/70 pt-5">
        <button type="button" className={PRIMARY_BUTTON} onClick={onRetry}>
          Try again
        </button>
      </div>
    </div>
  );
}

function Eyebrow({ children }: { children: string }) {
  return (
    <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-amber-800">
      {children}
    </p>
  );
}

function Stat({
  label,
  value,
  className = "",
  mono = false,
}: {
  label: string;
  value: string;
  className?: string;
  mono?: boolean;
}) {
  return (
    <div className={`bg-[#fffdf9] p-4 ${className}`}>
      <dt className="text-[11px] font-medium uppercase tracking-[0.12em] text-stone-500">
        {label}
      </dt>
      <dd
        className={`mt-1 break-words text-sm font-medium text-stone-900 ${
          mono ? "font-mono text-[13px]" : ""
        }`}
      >
        {value}
      </dd>
    </div>
  );
}

function Requirement({ children }: { children: string }) {
  return (
    <li className="flex items-start gap-2.5">
      <span
        aria-hidden="true"
        className="mt-2 size-1.5 shrink-0 rounded-full bg-amber-700"
      />
      <span>{children}</span>
    </li>
  );
}

function formatGigabytes(bytes: number): string {
  const gib = bytes / GIB;
  const rounded = Math.round(gib * 10) / 10;

  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} GB`;
}
