import { useState } from "react";

import { useHardwareProbe } from "../../hooks/useHardwareProbe";
import { CARD } from "../../lib/ui";
import {
  isModelDownloadSimulated,
  type WorkspaceSnapshot,
} from "../../lib/workspace";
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
  const [stepDir, setStepDir] = useState<-1 | 1>(1);
  const [setup, setSetup] = useState(initialSetup);
  const [simulatedModels] = useState(() => isModelDownloadSimulated());
  const hardware = useHardwareProbe();

  function goToStep(next: 1 | 2 | 3) {
    setStepDir(next >= step ? 1 : -1);
    setStep(next);
  }

  return (
    <StudioShell
      headerAside={
        <span className="rounded-full border border-slate-300/80 bg-white/50 px-3 py-1 text-xs font-medium tracking-wide text-slate-600">
          {simulatedModels ? "First-time setup · Simulated models" : "First-time setup"}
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
                    className={`grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold transition-colors duration-200 ${
                      complete
                        ? "bg-slate-900 text-slate-50"
                        : current
                          ? "bg-amber-700 text-white"
                          : "border border-slate-300 bg-white text-slate-500"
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
                    className={`truncate text-xs font-medium transition-colors duration-200 ${
                      current ? "text-slate-900" : "text-slate-500"
                    }`}
                  >
                    {item.label}
                  </span>
                  {index < STEPS.length - 1 && (
                    <span
                      aria-hidden="true"
                      className={`ml-1 h-px flex-1 transition-colors duration-200 ${
                        complete ? "bg-slate-400" : "bg-slate-200"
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
            <div key={step} data-dir={stepDir} className="step-enter">
              {step === 1 && (
                <HardwareStep
                  state={hardware.state}
                  onRetry={hardware.retry}
                  onContinue={() => goToStep(2)}
                />
              )}
              {step === 2 && (
                <FoldersStep
                  setup={setup}
                  onSetupChange={setSetup}
                  onBack={() => goToStep(1)}
                  onContinue={() => goToStep(3)}
                />
              )}
              {step === 3 && (
                <DownloadStep
                  setup={setup}
                  simulated={simulatedModels}
                  onBack={() => goToStep(2)}
                  onFinished={(completed) => {
                    setSetup(completed);
                    onFinished(completed);
                  }}
                />
              )}
            </div>
          </div>
        </section>
      </div>
    </StudioShell>
  );
}
