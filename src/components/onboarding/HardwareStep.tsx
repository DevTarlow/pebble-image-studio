import type { ReactNode } from "react";

import type { HardwareProbeState } from "../../hooks/useHardwareProbe";
import { formatBytes } from "../../lib/format";
import type { HardwareReport } from "../../lib/hardware";
import {
  EYEBROW,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  STEP_DESCRIPTION,
  STEP_TITLE,
} from "../../lib/ui";
import { InlineError } from "../InlineError";

export function HardwareStep({
  state,
  onRetry,
  onContinue,
}: {
  state: HardwareProbeState;
  onRetry: () => void;
  onContinue: () => void;
}) {
  if (state.status === "checking") {
    return (
      <div role="status" aria-live="polite">
        <StepEyebrow />
        <div className="mt-6 flex items-start gap-4">
          <span
            aria-hidden="true"
            className="mt-1 size-8 shrink-0 animate-spin rounded-full border-2 border-stone-200 border-t-amber-700 motion-reduce:animate-none"
          />
          <div>
            <h1 className={STEP_TITLE}>Checking this PC&rsquo;s hardware</h1>
            <p className={STEP_DESCRIPTION}>
              Looking for an NVIDIA GPU with at least 12 GB of VRAM and a PC
              with at least 32 GB of system RAM.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (state.status === "failed") {
    return (
      <div role="alert">
        <StepEyebrow />
        <h1 className={STEP_TITLE}>We couldn&rsquo;t check your hardware.</h1>
        <InlineError failure={state.failure} />
        <StepFooter>
          <button type="button" className={PRIMARY_BUTTON} onClick={onRetry}>
            Try again
          </button>
        </StepFooter>
      </div>
    );
  }

  if (!state.report.supported) {
    return <UnsupportedHardware report={state.report} onRetry={onRetry} />;
  }

  if (state.report.gpu === null || state.report.profile === null) {
    return (
      <div role="alert">
        <StepEyebrow />
        <h1 className={STEP_TITLE}>We couldn&rsquo;t read the hardware result.</h1>
        <InlineError
          failure={{
            message: "The hardware report was incomplete.",
            hint: "Try the check again.",
          }}
        />
        <StepFooter>
          <button type="button" className={PRIMARY_BUTTON} onClick={onRetry}>
            Try again
          </button>
        </StepFooter>
      </div>
    );
  }

  return (
    <SupportedHardware
      report={state.report}
      onRetry={onRetry}
      onContinue={onContinue}
    />
  );
}

function SupportedHardware({
  report,
  onRetry,
  onContinue,
}: {
  report: HardwareReport;
  onRetry: () => void;
  onContinue: () => void;
}) {
  const gpu = report.gpu;
  const profile = report.profile;

  if (gpu === null || profile === null) {
    return null;
  }

  return (
    <div>
      <StepEyebrow />
      <h1 className={STEP_TITLE}>Your hardware is ready.</h1>
      <p className={STEP_DESCRIPTION}>
        We found an NVIDIA GPU with at least 12 GB of VRAM and enough system
        RAM. A slice of VRAM stays outside the generation budget so your
        desktop keeps room to breathe.
      </p>

      <dl className="mt-7 grid gap-px overflow-hidden rounded-2xl border border-stone-200 bg-stone-200 sm:grid-cols-2">
        <Stat className="sm:col-span-2" label="Graphics card" value={gpu.name} />
        <Stat label="VRAM" value={formatBytes(gpu.vramBytes)} />
        <Stat
          label="System RAM"
          value={
            report.ramBytes === null
              ? "Unavailable"
              : formatBytes(report.ramBytes)
          }
        />
        <Stat
          label="Available RAM"
          value={
            report.availableRamBytes === null
              ? "Unavailable"
              : formatBytes(report.availableRamBytes)
          }
        />
        <Stat label="Hardware profile" value={profile.label} />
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
            {formatBytes(profile.headroomBytes)} stays outside the generation
            budget
          </p>
          <p className="mt-1 text-xs leading-5 text-stone-600">
            Generation is capped at {formatBytes(profile.maxVramBytes)}, so your
            desktop keeps room to stay responsive while images render.
          </p>
        </div>
      </div>

      <StepFooter>
        <button type="button" className={SECONDARY_BUTTON} onClick={onRetry}>
          Check again
        </button>
        <button type="button" className={PRIMARY_BUTTON} onClick={onContinue}>
          Continue to folders
        </button>
      </StepFooter>
    </div>
  );
}

function UnsupportedHardware({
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
      <StepEyebrow />
      <h1 className={STEP_TITLE}>Hardware Not Supported Yet</h1>
      <p className={STEP_DESCRIPTION}>{message}</p>

      <div className="mt-6 rounded-2xl border border-stone-200 bg-stone-50/80 p-5">
        <p className="text-sm font-medium text-stone-900">
          What the studio needs in v1
        </p>
        <ul className="mt-3 space-y-2.5 text-sm text-stone-600">
          <Requirement>An NVIDIA GPU with a working driver</Requirement>
          <Requirement>At least 12 GB of VRAM</Requirement>
          <Requirement>At least 32 GB of system RAM</Requirement>
          <Requirement>Windows or Linux</Requirement>
        </ul>
      </div>

      <StepFooter>
        <p className="mr-auto text-xs text-stone-500">
          Install or update the NVIDIA driver, then check again.
        </p>
        <button type="button" className={PRIMARY_BUTTON} onClick={onRetry}>
          Check again
        </button>
      </StepFooter>
    </div>
  );
}

function StepEyebrow() {
  return <p className={EYEBROW}>Hardware check</p>;
}

function StepFooter({ children }: { children: ReactNode }) {
  return (
    <div className="mt-7 flex flex-wrap items-center justify-end gap-3 border-t border-stone-200/70 pt-5">
      {children}
    </div>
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
