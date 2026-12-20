import {
  formatBytes,
  formatEta,
  formatSpeed,
  progressPercent,
} from "../lib/format";
import type {
  ModelDownloadEvent,
  ModelPlan,
  PlannedModel,
} from "../lib/models";

export function ModelPackProgress({
  plan,
  activity,
  readyMessage = "All required files are verified.",
  heading = "Required downloads",
}: {
  plan: ModelPlan;
  activity: Record<string, ModelDownloadEvent>;
  readyMessage?: string;
  heading?: string;
}) {
  const files = plan.files;
  const allReady = files.length > 0 && files.every((file) => file.status === "ready");
  const totalBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
  const onDiskBytes = files.reduce(
    (sum, file) => sum + fileBytesOnDisk(file, activity[file.id]),
    0,
  );

  return (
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
            You can delete them yourself if you need the disk space. Pebble does
            not remove model files automatically.
          </p>
        </div>
      )}
      <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50/80 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-sm font-medium text-slate-900">
            {heading}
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
            ? readyMessage
            : `This profile needs about ${formatBytes(totalBytes)} of disk space. Partial downloads are kept if Pebble closes.`}
        </p>
      </div>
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
