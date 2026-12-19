import { useState } from "react";

import { useHardwareProbe } from "../../hooks/useHardwareProbe";
import { CARD } from "../../lib/ui";
import type { WorkspaceSnapshot } from "../../lib/workspace";
import { StudioShell } from "../StudioShell";
import { DownloadStep } from "./DownloadStep";
import { FoldersStep } from "./FoldersStep";
import { HardwareStep } from "./HardwareStep";

const STEPS = [
  { number: 1, label: "Hardware" },
  { number: 2, label: "Folders" },
  { number: 3, label: "Models" },
] as const;

export function OnboardingWizard({
  initialSetup,
  onFinished,
}: {
  initialSetup: WorkspaceSnapshot;
  onFinished: (setup: WorkspaceSnapshot) => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [setup, setSetup] = useState(initialSetup);
  const hardware = useHardwareProbe();

  return (
    <StudioShell
      headerAside={
        <span className="rounded-full border border-stone-300/80 bg-white/50 px-3 py-1 text-[11px] font-medium tracking-wide text-stone-600">
          First-time setup
        </span>
      }
      footerText="Setup checks and downloads run locally."
    >
      <div className="flex flex-1 flex-col py-7">
        <nav aria-label="Setup progress">
          <ol className="flex items-center gap-2">
            {STEPS.map((item, index) => {
              const complete = step > item.number;
              const current = step === item.number;
              return (
                <li
                  key={item.number}
                  className="flex min-w-0 flex-1 items-center gap-2"
                  aria-current={current ? "step" : undefined}
                >
                  <span
                    className={`grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-semibold ${
                      complete
                        ? "bg-stone-900 text-stone-50"
                        : current
                          ? "bg-amber-700 text-white"
                          : "border border-stone-300 bg-white text-stone-500"
                    }`}
                  >
                    {complete ? (
                      <svg
                        viewBox="0 0 20 20"
                        fill="none"
                        className="size-3"
                        aria-hidden="true"
                      >
                        <path
                          d="M4.5 10.5l3.2 3.2 7.8-7.8"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    ) : (
                      item.number
                    )}
                  </span>
                  <span
                    className={`truncate text-xs font-medium ${
                      current ? "text-stone-900" : "text-stone-500"
                    }`}
                  >
                    {item.label}
                  </span>
                  {index < STEPS.length - 1 && (
                    <span
                      aria-hidden="true"
                      className={`ml-1 h-px flex-1 ${
                        complete ? "bg-stone-400" : "bg-stone-200"
                      }`}
                    />
                  )}
                </li>
              );
            })}
          </ol>
        </nav>

        <section className="mt-5 flex flex-1 items-start">
          <div className={CARD}>
            {step === 1 && (
              <HardwareStep
                state={hardware.state}
                onRetry={hardware.retry}
                onContinue={() => setStep(2)}
              />
            )}
            {step === 2 && (
              <FoldersStep
                setup={setup}
                onSetupChange={setSetup}
                onBack={() => setStep(1)}
                onContinue={() => setStep(3)}
              />
            )}
            {step === 3 && (
              <DownloadStep
                setup={setup}
                onBack={() => setStep(2)}
                onFinished={(completed) => {
                  setSetup(completed);
                  onFinished(completed);
                }}
              />
            )}
          </div>
        </section>
      </div>
    </StudioShell>
  );
}
