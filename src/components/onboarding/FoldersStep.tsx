import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";

import {
  describeCommandFailure,
  type CommandFailure,
} from "../../lib/errors";
import { formatBytes } from "../../lib/format";
import { getFolderDiskSpace, type FolderDiskSpace } from "../../lib/models";
import {
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  STEP_DESCRIPTION,
  STEP_TITLE,
} from "../../lib/ui";
import {
  openWorkspace,
  setModelsFolder,
  type WorkspaceSnapshot,
} from "../../lib/workspace";
import { InlineError } from "../InlineError";

type BusyTarget = "workspace" | "models" | null;

export function FoldersStep({
  setup,
  onSetupChange,
  onBack,
  onContinue,
}: {
  setup: WorkspaceSnapshot;
  onSetupChange: (setup: WorkspaceSnapshot) => void;
  onBack: () => void;
  onContinue: () => void;
}) {
  const [busyTarget, setBusyTarget] = useState<BusyTarget>(null);
  const [failure, setFailure] = useState<CommandFailure | null>(null);
  const [diskSpace, setDiskSpace] = useState<FolderDiskSpace | null>(null);
  const busy = busyTarget !== null;

  useEffect(() => {
    let alive = true;
    setDiskSpace(null);
    void getFolderDiskSpace(setup.modelsPath)
      .then((info) => {
        if (alive) {
          setDiskSpace(info);
        }
      })
      .catch(() => {
        // Optional hint; Step 3 enforces exact free space before downloading.
      });
    return () => {
      alive = false;
    };
  }, [setup.modelsPath]);

  async function chooseWorkspace() {
    if (busy) {
      return;
    }

    setBusyTarget("workspace");
    setFailure(null);

    try {
      const selected = await open({
        title: "Choose your workspace folder",
        directory: true,
        multiple: false,
        defaultPath: setup.workspace?.path,
      });

      if (selected === null) {
        return;
      }

      onSetupChange(await openWorkspace(selected));
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    } finally {
      setBusyTarget(null);
    }
  }

  async function chooseModelsFolder() {
    if (busy) {
      return;
    }

    setBusyTarget("models");
    setFailure(null);

    try {
      const selected = await open({
        title: "Choose your models folder",
        directory: true,
        multiple: false,
        defaultPath: setup.modelsPath,
      });

      if (selected === null) {
        return;
      }

      onSetupChange(await setModelsFolder(selected));
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    } finally {
      setBusyTarget(null);
    }
  }

  return (
    <div>
      <h1 className={STEP_TITLE}>Choose your folders</h1>
      <p className={STEP_DESCRIPTION}>
        Keep your images somewhere you can open yourself. The large model files
        can live on a different drive.
      </p>

      {setup.notice !== null && (
        <div className="mt-5 rounded-2xl border border-amber-200/80 bg-amber-50/70 p-4 text-sm leading-6 text-amber-950">
          {setup.notice}
        </div>
      )}

      {failure !== null && <InlineError failure={failure} />}

      <div className="mt-6 space-y-4">
        <FolderCard
          titleId="workspace-folder-title"
          eyebrow="Workspace folder"
          title="Your images and studio.db"
          description="Generated PNGs are saved here as real files, with studio.db alongside them."
          path={setup.workspace?.path ?? null}
          emptyText="No workspace folder selected yet."
          buttonLabel={setup.workspace === null ? "Choose folder" : "Change folder"}
          busy={busyTarget === "workspace"}
          disabled={busy}
          onChoose={() => void chooseWorkspace()}
        />

        <FolderCard
          titleId="models-folder-title"
          eyebrow="Models folder"
          title="Large model files"
          description="Defaults to the app-data folder. Pick another drive if your system drive is small."
          path={setup.modelsPath}
          diskSpace={diskSpace}
          buttonLabel="Change folder"
          busy={busyTarget === "models"}
          disabled={busy}
          onChoose={() => void chooseModelsFolder()}
        />
      </div>

      <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/70 pt-5">
        <button
          type="button"
          className={SECONDARY_BUTTON}
          onClick={onBack}
          disabled={busy}
        >
          Back
        </button>
        <button
          type="button"
          className={PRIMARY_BUTTON}
          onClick={onContinue}
          disabled={busy || setup.workspace === null}
        >
          Continue to models
        </button>
      </div>
    </div>
  );
}

function FolderCard({
  titleId,
  eyebrow,
  title,
  description,
  path,
  emptyText,
  diskSpace,
  buttonLabel,
  busy,
  disabled,
  onChoose,
}: {
  titleId: string;
  eyebrow: string;
  title: string;
  description: string;
  path: string | null;
  emptyText?: string;
  diskSpace?: FolderDiskSpace | null;
  buttonLabel: string;
  busy: boolean;
  disabled: boolean;
  onChoose: () => void;
}) {
  const lowSpace =
    diskSpace !== null &&
    diskSpace !== undefined &&
    diskSpace.availableBytes !== null &&
    diskSpace.availableBytes < diskSpace.requiredBytes;
  return (
    <section
      aria-labelledby={titleId}
      className="rounded-2xl border border-slate-200 bg-slate-50/80 p-5"
    >
      <p className="text-xs font-medium text-slate-500">
        {eyebrow}
      </p>
      <div className="mt-1.5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id={titleId} className="text-sm font-medium text-slate-900">
            {title}
          </h2>
          <p className="mt-1 max-w-md text-xs leading-5 text-slate-600">
            {description}
          </p>
        </div>
        <button
          type="button"
          className={SECONDARY_BUTTON}
          onClick={onChoose}
          disabled={disabled}
          aria-busy={busy}
        >
          {busy ? "Opening..." : buttonLabel}
        </button>
      </div>
      <p
        className={`mt-4 break-all text-xs leading-5 ${
          path === null ? "text-slate-500" : "text-slate-700"
        }`}
      >
        {path ?? emptyText}
      </p>
      {diskSpace !== null &&
        diskSpace !== undefined &&
        diskSpace.availableBytes !== null && (
          <p
            className={`surface-enter mt-2 text-xs font-medium tabular-nums ${
              lowSpace ? "text-amber-800" : "text-slate-500"
            }`}
          >
            {formatBytes(diskSpace.availableBytes)} free on this drive · pack
            needs about {formatBytes(diskSpace.requiredBytes)}
            {lowSpace
              ? " (choose a larger drive, unless models are already stored here)"
              : ""}
          </p>
        )}
    </section>
  );
}
