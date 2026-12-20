import { useEffect, useRef, useState } from "react";

import {
  describeCommandFailure,
  type CommandFailure,
} from "../../lib/errors";
import {
  formatBytes,
  formatEta,
  formatSpeed,
  progressPercent,
} from "../../lib/format";
import {
  downloadModels,
  getModelPlan,
  listenForModelDownloads,
  type ModelDownloadEvent,
  type ModelPlan,
  type PlannedModel,
} from "../../lib/models";
import {
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  STEP_DESCRIPTION,
  STEP_TITLE,
} from "../../lib/ui";
import { completeOnboarding, type WorkspaceSnapshot } from "../../lib/workspace";
import { InlineError } from "../InlineError";

export function DownloadStep({
  setup,
  onBack,
  onFinished,
}: {
  setup: WorkspaceSnapshot;
  onBack: () => void;
  onFinished: (setup: WorkspaceSnapshot) => void;
}) {
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [plan, setPlan] = useState<ModelPlan | null>(null);
  const [loadFailure, setLoadFailure] = useState<CommandFailure | null>(null);
  const [downloadFailure, setDownloadFailure] =
    useState<CommandFailure | null>(null);
  const [finishFailure, setFinishFailure] = useState<CommandFailure | null>(
    null,
  );
  const [activity, setActivity] = useState<Record<string, ModelDownloadEvent>>(
    {},
  );
  const [downloading, setDownloading] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const downloadActive = useRef(false);

  useEffect(() => {
    let active = true;

    setLoadFailure(null);
    getModelPlan()
      .then((loaded) => {
        if (active) {
          setPlan(loaded);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setLoadFailure(describeCommandFailure(error));
        }
      });

    return () => {
      active = false;
    };
  }, [loadAttempt]);

  function retryPlan() {
    setPlan(null);
    setLoadAttempt((current) => current + 1);
  }

  function applyDownloadEvent(event: ModelDownloadEvent) {
    if (!downloadActive.current) {
      return;
    }

    if (event.status === "ready") {
      setPlan((current) => {
        if (current === null) {
          return current;
        }
        return {
          ...current,
          files: current.files.map((file) =>
            file.id === event.id
              ? {
                  ...file,
                  status: "ready" as const,
                  availableBytes: file.sizeBytes,
                }
              : file,
          ),
        };
      });
      setActivity((current) => {
        const next = { ...current };
        delete next[event.id];
        return next;
      });
      return;
    }

    setActivity((current) => ({ ...current, [event.id]: event }));
  }

  async function startDownload() {
    if (downloading || finishing || plan === null) {
      return;
    }

    setDownloading(true);
    downloadActive.current = true;
    setDownloadFailure(null);
    setFinishFailure(null);
    setActivity({});

    let unlisten: (() => void) | null = null;

    try {
      unlisten = await listenForModelDownloads(applyDownloadEvent);
      const finalPlan = await downloadModels();
      downloadActive.current = false;
      setPlan(finalPlan);
      setActivity({});
    } catch (error: unknown) {
      downloadActive.current = false;
      setDownloadFailure(describeCommandFailure(error));
      setActivity({});
      try {
        setPlan(await getModelPlan());
      } catch {
        // Keep the last known plan and let the user retry the download.
      }
    } finally {
      downloadActive.current = false;
      unlisten?.();
      setDownloading(false);
    }
  }

  async function finishSetup() {
    if (finishing || downloading) {
      return;
    }

    setFinishing(true);
    setFinishFailure(null);

    try {
      const completed = await completeOnboarding();
      setFinishing(false);
      onFinished(completed);
    } catch (error: unknown) {
      setFinishFailure(describeCommandFailure(error));
      setFinishing(false);
    }
  }

  const files = plan?.files ?? [];
  const allReady = files.length > 0 && files.every((file) => file.status === "ready");
  const totalBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
  const onDiskBytes = files.reduce(
    (sum, file) => sum + fileBytesOnDisk(file, activity[file.id]),
    0,
  );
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

      {loadFailure !== null && (
        <InlineError failure={loadFailure} onRetry={retryPlan} />
      )}

      {plan === null && loadFailure === null && (
        <p role="status" className="mt-6 text-sm text-slate-500">
          Checking which models are already on disk...
        </p>
      )}

      {plan !== null && (
        <>
          {plan.legacyFiles.length > 0 && (
            <div className="mt-4 rounded-2xl border border-slate-200 bg-white/70 p-3.5 text-xs leading-5 text-slate-600">
              <p className="font-medium text-slate-800">
                Older model files are no longer used by this version:
              </p>
              <ul className="mt-1.5 space-y-1 text-xs text-slate-500">
                {plan.legacyFiles.map((name) => (
                  <li key={name} className="break-all">
                    {name}
                  </li>
                ))}
              </ul>
              <p className="mt-1.5">
                You can delete them yourself if you need the disk space. Pebble
                does not remove model files automatically.
              </p>
            </div>
          )}
          <div className="mt-6 rounded-2xl border border-slate-200 bg-slate-50/80 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm font-medium text-slate-900">
                Required downloads
              </p>
              <p className="text-xs text-slate-500">
                {formatBytes(onDiskBytes)} of {formatBytes(totalBytes)} on disk
              </p>
            </div>
            <ProgressBar
              percent={progressPercent(onDiskBytes, totalBytes)}
              tone={allReady ? "ready" : "active"}
              labelText="Overall model download progress"
            />
            <p className="mt-2 text-xs leading-5 text-slate-500">
              {allReady
                ? "All required files are verified. Pebble will now load the pack and generate one small test image before setup finishes."
                : `This profile needs about ${formatBytes(totalBytes)} of disk space. Partial downloads are kept if Pebble closes.`}
            </p>
          </div>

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
                    Running startup smoke test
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

          <ul className="mt-4 space-y-3">
            {files.map((file) => (
              <ModelFileRow
                key={file.id}
                file={file}
                activity={activity[file.id]}
              />
            ))}
          </ul>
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
            <button
              type="button"
              className={PRIMARY_BUTTON}
              onClick={() => void startDownload()}
              disabled={downloading || finishing}
              aria-busy={downloading}
            >
              {downloading
                ? "Downloading models..."
                : hasPartial
                  ? "Resume download"
                  : "Download models"}
            </button>
          ))}
      </div>
    </div>
  );
}

function ModelFileRow({
  file,
  activity,
}: {
  file: PlannedModel;
  activity: ModelDownloadEvent | undefined;
}) {
  const total = file.sizeBytes;
  let percent = 0;
  let statusLine: string;
  let tone: "ready" | "active" | "pending" = "pending";

  if (activity !== undefined) {
    percent =
      activity.status === "verifying"
        ? 100
        : progressPercent(activity.downloadedBytes, activity.totalBytes);
    tone = "active";

    switch (activity.status) {
      case "starting":
        statusLine = "Starting...";
        break;
      case "retrying":
        statusLine = "Connection interrupted — reconnecting...";
        break;
      case "verifying":
        statusLine = "Verifying SHA-256...";
        break;
      case "error":
        statusLine = activity.message ?? "The download stopped.";
        break;
      case "downloading": {
        const details = [
          `${formatBytes(activity.downloadedBytes)} of ${formatBytes(activity.totalBytes)}`,
        ];
        const speed = formatSpeed(activity.speedBytesPerSecond);
        const eta = formatEta(activity.etaSeconds);
        if (speed !== null) {
          details.push(speed);
        }
        if (eta !== null) {
          details.push(`${eta} left`);
        }
        statusLine = details.join(" · ");
        break;
      }
      default:
        statusLine = "Ready";
        tone = "ready";
        percent = 100;
    }
  } else if (file.status === "ready") {
    percent = 100;
    tone = "ready";
    statusLine = "Verified";
  } else if (file.status === "unverified") {
    percent = progressPercent(file.availableBytes, total);
    tone = "pending";
    statusLine = "On disk — will be verified before use";
  } else if (file.status === "partial") {
    percent = progressPercent(file.availableBytes, total);
    tone = "pending";
    statusLine = `Paused at ${formatBytes(file.availableBytes)} of ${formatBytes(total)}`;
  } else {
    tone = "pending";
    statusLine = "Not downloaded";
  }

  return (
    <li className="rounded-2xl border border-slate-200 bg-white/70 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-slate-900">{file.label}</p>
          <p className="mt-1 break-all text-xs text-slate-500">
            {file.fileName}
          </p>
        </div>
        <span className="shrink-0 text-xs text-slate-500">
          {formatBytes(total)}
        </span>
      </div>
      <ProgressBar
        percent={percent}
        tone={tone}
        labelText={`${file.label} download progress`}
      />
      <p
        className={`mt-2 text-xs leading-5 ${
          tone === "ready"
            ? "text-emerald-700"
            : tone === "active"
              ? "text-slate-600"
              : "text-slate-500"
        }`}
      >
        {statusLine}
      </p>
    </li>
  );
}

function ProgressBar({
  percent,
  tone,
  labelText,
}: {
  percent: number;
  tone: "ready" | "active" | "pending";
  labelText: string;
}) {
  const color =
    tone === "ready"
      ? "bg-emerald-600"
      : tone === "active"
        ? "bg-amber-600"
        : "bg-slate-400";

  return (
    <div
      role="progressbar"
      aria-label={labelText}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
      className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-200"
    >
      <div
        className={`h-full rounded-full transition-[width] duration-300 ${color}`}
        style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
      />
    </div>
  );
}

function fileBytesOnDisk(
  file: PlannedModel,
  activity: ModelDownloadEvent | undefined,
): number {
  if (file.status === "ready") {
    return file.sizeBytes;
  }
  if (activity !== undefined) {
    return Math.min(file.sizeBytes, activity.downloadedBytes);
  }
  return Math.min(file.sizeBytes, file.availableBytes);
}
