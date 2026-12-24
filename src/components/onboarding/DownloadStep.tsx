import { useState } from "react";
import { listen } from "@tauri-apps/api/event";

import { useModelInstall } from "../../hooks/useModelInstall";
import {
  describeCommandFailure,
  type CommandFailure,
} from "../../lib/errors";
import type { GenerationProgressEvent } from "../../lib/generation";
import {
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  STEP_DESCRIPTION,
  STEP_TITLE,
} from "../../lib/ui";
import {
  completeOnboarding,
  setModelDownloadSimulated,
  type WorkspaceSnapshot,
} from "../../lib/workspace";
import { InlineError } from "../InlineError";
import { ModelPackProgress } from "../ModelPackProgress";

export function DownloadStep({
  setup,
  simulated = false,
  onBack,
  onFinished,
}: {
  setup: WorkspaceSnapshot;
  simulated?: boolean;
  onBack: () => void;
  onFinished: (setup: WorkspaceSnapshot) => void;
}) {
  const [finishFailure, setFinishFailure] = useState<CommandFailure | null>(
    null,
  );
  const [finishing, setFinishing] = useState(false);
  const [smokeStage, setSmokeStage] = useState<string | null>(null);
  const {
    plan,
    loadFailure,
    downloadFailure,
    activity,
    downloading,
    pausing,
    startDownload,
    cancelDownload,
    retryLoad,
  } = useModelInstall(setup.modelsPath, simulated);

  async function finishSetup() {
    if (finishing || downloading) {
      return;
    }

    setFinishing(true);
    setSmokeStage("Starting engine…");
    setFinishFailure(null);

    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listen<GenerationProgressEvent>(
        "onboarding-smoke-progress",
        (event) => {
          const p = event.payload;
          switch (p.stage) {
            case "starting":
              setSmokeStage("Loading the model pack into memory…");
              break;
            case "conditioning":
              setSmokeStage("Encoding test prompt…");
              break;
            case "sampling":
              setSmokeStage(
                p.completed !== null && p.total !== null
                  ? `Generating test image · step ${p.completed} of ${p.total}…`
                  : "Generating test image…",
              );
              break;
            case "vae_decode":
              setSmokeStage("Decoding test image…");
              break;
            case "encoding":
              setSmokeStage("Verifying output PNG and cleaning up…");
              break;
            default:
              setSmokeStage("Running startup check…");
          }
        },
      );
      const completed = await completeOnboarding();
      setModelDownloadSimulated(false);
      setFinishing(false);
      setSmokeStage(null);
      onFinished(completed);
    } catch (error: unknown) {
      setFinishFailure(describeCommandFailure(error));
      setFinishing(false);
      setSmokeStage(null);
    } finally {
      unlisten?.();
    }
  }

  const files = plan?.files ?? [];
  const allReady = files.length > 0 && files.every((file) => file.status === "ready");
  const hasPartial = files.some((file) => file.status === "partial");
  const busy = downloading || finishing;

  return (
    <div>
      <h1 className={STEP_TITLE}>Download the models</h1>
      <p className={STEP_DESCRIPTION}>
        One click downloads the Qwen-Image 2.1 Turbo pack and its shared
        companions. Every file is checked against its SHA-256 hash before it
        counts as ready.
      </p>

      <p className="mt-4 break-all text-xs leading-5 text-slate-500">
        Saving to {setup.modelsPath}
      </p>

      {simulated && (
        <p className="mt-3 rounded-2xl border border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5 text-xs leading-5 text-amber-950">
          Dev reset mode: model downloads are simulated here so you don&rsquo;t
          have to re-download anything. Existing model files are untouched.
        </p>
      )}

      {loadFailure !== null && (
        <InlineError failure={loadFailure} onRetry={retryLoad} />
      )}

      {plan === null && loadFailure === null && (
        <p role="status" className="mt-6 text-sm text-slate-500">
          Checking which models are already on disk...
        </p>
      )}

      {plan !== null && (
        <>
          <ModelPackProgress
            plan={plan}
            activity={activity}
            readyMessage="All required files are verified. Pebble will now load the pack and generate one small test image before setup finishes."
          />

          {downloadFailure !== null && (
            <InlineError failure={downloadFailure} />
          )}
          {finishFailure !== null && <InlineError failure={finishFailure} />}
          {finishing && (
            <div
              role="status"
              aria-live="polite"
              className="mt-4 rounded-2xl border border-amber-200/80 bg-amber-50/70 p-4"
            >
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 animate-spin rounded-full border-2 border-amber-200 border-t-amber-700 motion-reduce:animate-none"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-amber-950">
                    {smokeStage ?? "Running startup smoke test"}
                  </p>
                  <p className="mt-1 text-xs leading-5 text-amber-900/80">
                    Loading the model, encoding a prompt, and generating one
                    small test image. The first load can take a couple of
                    minutes.
                  </p>
                  <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-amber-900/10">
                    <div className="h-full w-1/3 animate-pulse rounded-full bg-amber-600 motion-reduce:animate-none" />
                  </div>
                </div>
              </div>
            </div>
          )}

        </>
      )}

      <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/70 pt-5">
        <button
          type="button"
          className={SECONDARY_BUTTON}
          onClick={onBack}
          disabled={busy}
        >
          Back
        </button>

        {plan !== null &&
          (allReady ? (
            <button
              type="button"
              className={PRIMARY_BUTTON}
              onClick={() => void finishSetup()}
              disabled={busy}
              aria-busy={finishing}
            >
              {finishing ? "Checking engine..." : "Verify & finish"}
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {downloading && (
                <button
                  type="button"
                  className={SECONDARY_BUTTON}
                  onClick={() => void cancelDownload()}
                  disabled={pausing}
                >
                  {pausing ? "Pausing..." : "Pause"}
                </button>
              )}
              <button
                type="button"
                className={PRIMARY_BUTTON}
                onClick={() => {
                  setFinishFailure(null);
                  void startDownload();
                }}
                disabled={downloading || finishing}
                aria-busy={downloading}
              >
                {downloading
                  ? "Downloading models..."
                  : hasPartial
                    ? "Resume download"
                    : "Download models"}
              </button>
            </div>
          ))}
      </div>
    </div>
  );
}
