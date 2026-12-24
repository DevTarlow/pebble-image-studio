import { useEffect, useId, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";

import { useModelInstall } from "../hooks/useModelInstall";
import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import {
  changeModelsFolder,
  inspectModelsFolder,
  inspectWorkspaceFolder,
  openModelsFolder,
  openWorkspaceFolder,
  switchWorkspace,
  type WorkspaceInspection,
  type WorkspaceOpenMode,
  type WorkspaceSnapshot,
} from "../lib/workspace";
import { InlineError } from "./InlineError";
import { ModelPackProgress } from "./ModelPackProgress";

const ACTION_BUTTON =
  "btn-press inline-flex h-9 items-center justify-center rounded-full border border-slate-300/80 bg-white/70 px-3.5 text-xs font-medium text-slate-700 hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50";

function folderFailure(message: string, hint: string | null = null): CommandFailure {
  return { message, hint };
}

export function WorkspaceSettings({
  workspacePath,
  locked,
  onSetupChanged,
  onBusyChange,
}: {
  workspacePath: string;
  locked: boolean;
  onSetupChanged: (snapshot: WorkspaceSnapshot) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [busy, setBusy] = useState<
    "open-folder" | "choosing" | "checking" | "switching" | null
  >(null);
  const [pending, setPending] = useState<{
    path: string;
    mode: WorkspaceOpenMode;
    inspection: WorkspaceInspection;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<CommandFailure | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const openTriggerRef = useRef<HTMLButtonElement>(null);
  const createTriggerRef = useRef<HTMLButtonElement>(null);
  const confirmId = useId();
  const changesDisabled = locked || busy !== null;

  useEffect(() => {
    onBusyChange(busy !== null);
  }, [busy, onBusyChange]);

  useEffect(() => {
    if (pending !== null) {
      confirmRef.current?.focus();
    }
  }, [pending]);

  async function showCurrentFolder() {
    if (busy !== null) {
      return;
    }
    setBusy("open-folder");
    setFailure(null);
    try {
      await openWorkspaceFolder();
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    } finally {
      setBusy(null);
    }
  }

  async function chooseWorkspace(mode: WorkspaceOpenMode) {
    if (changesDisabled) {
      return;
    }
    setBusy("choosing");
    setPending(null);
    setNotice(null);
    setFailure(null);

    try {
      const selected = await open({
        title:
          mode === "open"
            ? "Open an existing workspace"
            : "Choose an empty folder for a new workspace",
        directory: true,
        multiple: false,
        defaultPath: workspacePath,
      });

      if (selected === null) {
        return;
      }
      if (selected === workspacePath) {
        setNotice("That folder is already the current workspace.");
        return;
      }

      setBusy("checking");
      const inspection = await inspectWorkspaceFolder(selected);
      if (mode === "open" && inspection.kind !== "existing") {
        setFailure(
          folderFailure(
            "That folder doesn't contain a Pebble workspace.",
            "Choose a folder with studio.db, or use New workspace for an empty folder.",
          ),
        );
        return;
      }
      if (mode === "create" && inspection.kind !== "empty") {
        setFailure(
          folderFailure(
            "Choose an empty folder for a new workspace.",
            "Pebble won't create a workspace in a folder that already contains files.",
          ),
        );
        return;
      }

      setPending({ path: selected, mode, inspection });
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    } finally {
      setBusy(null);
    }
  }

  async function applySwitch() {
    if (pending === null || locked || busy !== null) {
      return;
    }
    setBusy("switching");
    setFailure(null);
    try {
      const snapshot = await switchWorkspace(pending.path, pending.mode);
      onSetupChanged(snapshot);
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    } finally {
      setBusy(null);
    }
  }

  function cancelPending() {
    setPending(null);
    setFailure(null);
    (pending?.mode === "open" ? openTriggerRef : createTriggerRef).current?.focus();
  }

  const existing = pending?.inspection.kind === "existing";

  return (
    <section aria-labelledby="workspace-settings-title" className="mt-7">
      <h4
        id="workspace-settings-title"
        className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-500"
      >
        Workspace
      </h4>
      <p className="mt-2 break-all rounded-xl border border-slate-200/70 bg-white/55 px-3 py-2.5 text-xs leading-5 text-slate-600">
        {workspacePath}
      </p>
      <p className="mt-2 text-xs leading-5 text-slate-500">
        A workspace keeps its images and buckets together. Opening another one
        or creating a new one leaves this folder on disk; nothing is moved,
        merged, or deleted.
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void showCurrentFolder()}
          className={ACTION_BUTTON}
        >
          {busy === "open-folder" ? "Opening folder…" : "Open folder"}
        </button>
        <button
          ref={openTriggerRef}
          type="button"
          disabled={changesDisabled}
          onClick={() => void chooseWorkspace("open")}
          className={ACTION_BUTTON}
        >
          Open workspace…
        </button>
        <button
          ref={createTriggerRef}
          type="button"
          disabled={changesDisabled}
          onClick={() => void chooseWorkspace("create")}
          className={ACTION_BUTTON}
        >
          New workspace…
        </button>
      </div>

      {busy === "choosing" && (
        <p role="status" className="mt-3 text-xs text-slate-500">
          Waiting for a folder…
        </p>
      )}
      {busy === "checking" && (
        <p role="status" className="mt-3 text-xs text-slate-500">
          Checking that folder…
        </p>
      )}

      {notice !== null && (
        <p role="status" className="surface-enter mt-3 text-xs text-slate-500">
          {notice}
        </p>
      )}

      {pending !== null && (
        <div
          role="group"
          aria-labelledby={confirmId}
          className="surface-enter mt-3 rounded-2xl border border-slate-200 bg-white/75 p-3.5"
        >
          <p id={confirmId} className="text-xs font-semibold text-slate-800">
            {existing ? "Open this workspace?" : "Create a new workspace here?"}
          </p>
          <p className="mt-1.5 break-all text-xs leading-5 text-slate-600">
            {pending.path}
          </p>
          {existing ? (
            <>
              <p className="mt-2 text-xs leading-5 text-slate-600">
                It contains {pending.inspection.imageCount}{" "}
                {pending.inspection.imageCount === 1 ? "image" : "images"} in{" "}
                {pending.inspection.bucketCount}{" "}
                {pending.inspection.bucketCount === 1 ? "bucket" : "buckets"}.
              </p>
              {pending.inspection.missingImageCount > 0 && (
                <p className="mt-2 rounded-xl border border-amber-200/80 bg-amber-50/70 px-3 py-2 text-xs leading-5 text-amber-950">
                  {pending.inspection.missingImageCount} referenced{" "}
                  {pending.inspection.missingImageCount === 1
                    ? "image file is"
                    : "image files are"}{" "}
                  missing from this folder. Buckets that refer to them will
                  still appear.
                </p>
              )}
            </>
          ) : (
            <p className="mt-2 text-xs leading-5 text-slate-600">
              This starts with no images and no buckets. Files aren't imported
              into a new workspace.
            </p>
          )}
          <p className="mt-2 text-xs leading-5 text-slate-500">
            The current workspace at {workspacePath} stays on disk. Opening this
            one closes the current prompt and image selections.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              ref={confirmRef}
              type="button"
              disabled={locked || busy !== null}
              onClick={() => void applySwitch()}
              className="inline-flex h-9 items-center justify-center rounded-full bg-slate-900 px-4 text-xs font-medium text-slate-50 transition-colors hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:bg-slate-400"
            >
              {busy === "switching"
                ? "Switching…"
                : existing && pending.inspection.missingImageCount > 0
                  ? "Open anyway"
                  : existing
                    ? "Open workspace"
                    : "Create workspace"}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={cancelPending}
              className="inline-flex h-9 items-center justify-center rounded-full px-3 text-xs font-medium text-slate-500 transition-colors hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {failure !== null && <InlineError failure={failure} />}
      {locked && (
        <p className="mt-2 text-xs leading-4 text-slate-400">
          Workspace changes are paused while an image is generating.
        </p>
      )}
    </section>
  );
}

export function ModelsSettings({
  modelsPath,
  locked,
  onSetupChanged,
  onBusyChange,
}: {
  modelsPath: string;
  locked: boolean;
  onSetupChanged: (snapshot: WorkspaceSnapshot) => void;
  onBusyChange: (installing: boolean) => void;
}) {
  const {
    plan,
    loading,
    loadFailure,
    downloadFailure,
    activity,
    downloading,
    pausing,
    startDownload,
    cancelDownload,
    retryLoad,
  } = useModelInstall(modelsPath);
  const [busy, setBusy] = useState<
    "open-folder" | "choosing" | "checking" | "switching" | null
  >(null);
  const [pending, setPending] = useState<{
    path: string;
    missing: number;
    unverified: number;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<CommandFailure | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const changeTriggerRef = useRef<HTMLButtonElement>(null);
  const confirmId = useId();
  const allReady = plan !== null && plan.allReady;
  const changesDisabled = locked || downloading || busy !== null;

  useEffect(() => {
    onBusyChange(downloading || busy !== null);
  }, [downloading, busy, onBusyChange]);

  useEffect(() => {
    if (pending !== null) {
      confirmRef.current?.focus();
    }
  }, [pending]);

  async function showCurrentFolder() {
    if (busy !== null) {
      return;
    }
    setBusy("open-folder");
    setFailure(null);
    try {
      await openModelsFolder();
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    } finally {
      setBusy(null);
    }
  }

  async function switchToFolder(nextPath: string) {
    setBusy("switching");
    setFailure(null);
    try {
      const snapshot = await changeModelsFolder(nextPath);
      setPending(null);
      onSetupChanged(snapshot);
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    } finally {
      setBusy(null);
    }
  }

  async function chooseModelsFolder() {
    if (changesDisabled) {
      return;
    }
    setBusy("choosing");
    setPending(null);
    setNotice(null);
    setFailure(null);

    try {
      const selected = await open({
        title: "Choose the models folder",
        directory: true,
        multiple: false,
        defaultPath: modelsPath,
      });

      if (selected === null) {
        return;
      }
      if (selected === modelsPath) {
        setNotice("That folder is already the current models folder.");
        return;
      }

      setBusy("checking");
      const targetPlan = await inspectModelsFolder(selected);
      if (targetPlan.allReady) {
        await switchToFolder(selected);
        return;
      }

      setPending({
        path: selected,
        missing: targetPlan.files.filter((file) => file.status === "missing")
          .length,
        unverified: targetPlan.files.filter(
          (file) => file.status === "partial" || file.status === "unverified",
        ).length,
      });
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    } finally {
      setBusy(null);
    }
  }

  function cancelPending() {
    setPending(null);
    setFailure(null);
    changeTriggerRef.current?.focus();
  }

  return (
    <section
      aria-labelledby="models-settings-title"
      className="mt-7 border-t border-slate-200/70 pt-6"
    >
      <h4
        id="models-settings-title"
        className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-500"
      >
        Models folder
      </h4>
      <p className="mt-2 break-all rounded-xl border border-slate-200/70 bg-white/55 px-3 py-2.5 text-xs leading-5 text-slate-600">
        {modelsPath}
      </p>
      <p className="mt-2 text-xs leading-5 text-slate-500">
        Pebble only changes where it looks for models here. It doesn't move or
        delete files in the current folder. If the required pack isn't in the
        new folder, Pebble can download and verify it there.
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void showCurrentFolder()}
          className={ACTION_BUTTON}
        >
          {busy === "open-folder" ? "Opening folder…" : "Open folder"}
        </button>
        <button
          ref={changeTriggerRef}
          type="button"
          disabled={changesDisabled}
          onClick={() => void chooseModelsFolder()}
          className={ACTION_BUTTON}
        >
          Change folder…
        </button>
      </div>

      {busy === "choosing" && (
        <p role="status" className="mt-3 text-xs text-slate-500">
          Waiting for a folder…
        </p>
      )}
      {busy === "checking" && (
        <p role="status" className="mt-3 text-xs text-slate-500">
          Checking that folder for the model pack…
        </p>
      )}
      {busy === "switching" && pending === null && (
        <p role="status" className="mt-3 text-xs text-slate-500">
          Switching models folder…
        </p>
      )}
      {notice !== null && (
        <p role="status" className="mt-3 text-xs text-slate-500">
          {notice}
        </p>
      )}

      {pending !== null && (
        <div
          role="group"
          aria-labelledby={confirmId}
          className="surface-enter mt-3 rounded-2xl border border-amber-200/80 bg-amber-50/70 p-3.5"
        >
          <p id={confirmId} className="text-xs font-semibold text-amber-950">
            Use this folder before its models are ready?
          </p>
          <p className="mt-1.5 break-all text-xs leading-5 text-amber-950/80">
            {pending.path}
          </p>
          <p className="mt-2 text-xs leading-5 text-amber-950/80">
            {pending.missing > 0 &&
              `${pending.missing} required ${pending.missing === 1 ? "file is" : "files are"} missing. `}
            {pending.unverified > 0 &&
              `${pending.unverified} ${pending.unverified === 1 ? "file needs" : "files need"} verification. `}
            Built-in generation will be unavailable until the pack is verified.
            The current models stay where they are.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              ref={confirmRef}
              type="button"
              disabled={locked || downloading || busy !== null}
              onClick={() => void switchToFolder(pending.path)}
              className="inline-flex h-9 items-center justify-center rounded-full bg-slate-900 px-4 text-xs font-medium text-slate-50 transition-colors hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:bg-slate-400"
            >
              {busy === "switching" ? "Switching…" : "Use this folder"}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={cancelPending}
              className="inline-flex h-9 items-center justify-center rounded-full px-3 text-xs font-medium text-amber-900/70 transition-colors hover:text-amber-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {failure !== null && <InlineError failure={failure} />}

      {loading && plan === null && (
        <p role="status" className="mt-4 text-xs text-slate-400">
          Checking the models folder…
        </p>
      )}
      {loadFailure !== null && (
        <InlineError failure={loadFailure} onRetry={retryLoad} />
      )}
      {plan !== null && (
        <div className="mt-4">
          <ModelPackProgress
            plan={plan}
            activity={activity}
            heading="Model pack"
            readyMessage="The required model pack is installed and verified in this folder."
          />
          {!allReady && (
            <div className="mt-3">
              {downloadFailure !== null && (
                <InlineError failure={downloadFailure} />
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={locked || downloading || busy !== null}
                  onClick={() => void startDownload()}
                  aria-busy={downloading}
                  className="inline-flex h-10 items-center justify-center rounded-full bg-slate-900 px-5 text-xs font-medium text-slate-50 transition-colors hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:bg-slate-400"
                >
                  {downloading
                    ? "Downloading and verifying…"
                    : plan.files.some((file) => file.status === "partial")
                      ? "Resume model download"
                      : "Download required models"}
                </button>
                {downloading && (
                  <button
                    type="button"
                    disabled={pausing}
                    onClick={() => void cancelDownload()}
                    className={ACTION_BUTTON}
                  >
                    {pausing ? "Pausing…" : "Pause"}
                  </button>
                )}
              </div>
              {downloading && (
                <p role="status" className="mt-2 text-xs leading-5 text-slate-500">
                  Keep Pebble open while the pack downloads, or pause anytime—partial files are kept so you can resume later.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {locked && (
        <p className="mt-2 text-xs leading-4 text-slate-400">
          Models-folder changes are paused while an image is generating.
        </p>
      )}
    </section>
  );
}
