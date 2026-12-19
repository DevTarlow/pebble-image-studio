import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";

import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import {
  getWorkspace,
  openWorkspace,
  type WorkspaceSnapshot,
} from "../lib/workspace";
import { BinManager } from "./BinManager";
import { InlineError } from "./InlineError";

const PRIMARY_BUTTON =
  "inline-flex items-center justify-center rounded-full bg-stone-900 px-5 py-2.5 text-sm font-medium text-stone-50 transition-colors hover:bg-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-2 focus-visible:ring-offset-[#fffdf9] disabled:cursor-not-allowed disabled:bg-stone-400";
const SECONDARY_BUTTON =
  "inline-flex items-center justify-center rounded-full border border-stone-300 bg-white/60 px-4 py-2 text-sm font-medium text-stone-700 transition-colors hover:border-stone-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-2 focus-visible:ring-offset-[#fffdf9] disabled:cursor-not-allowed disabled:opacity-60";

type SnapshotState =
  | { status: "loading" }
  | { status: "ready"; snapshot: WorkspaceSnapshot }
  | { status: "failed"; failure: CommandFailure };

export function WorkspacePanel() {
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [state, setState] = useState<SnapshotState>({ status: "loading" });
  const [pickerFailure, setPickerFailure] = useState<CommandFailure | null>(
    null,
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;

    getWorkspace()
      .then((snapshot) => {
        if (active) {
          setState({ status: "ready", snapshot });
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setState({
            status: "failed",
            failure: describeCommandFailure(error),
          });
        }
      });

    return () => {
      active = false;
    };
  }, [loadAttempt]);

  function retryLoad() {
    setState({ status: "loading" });
    setLoadAttempt((current) => current + 1);
  }

  async function chooseWorkspaceFolder() {
    if (busy) {
      return;
    }

    setBusy(true);
    setPickerFailure(null);

    try {
      const currentPath =
        state.status === "ready" ? state.snapshot.workspace?.path : undefined;
      const selected = await open({
        title: "Choose your workspace folder",
        directory: true,
        multiple: false,
        defaultPath: currentPath,
      });

      if (selected === null) {
        return;
      }

      const snapshot = await openWorkspace(selected);
      setState({ status: "ready", snapshot });
    } catch (error: unknown) {
      setPickerFailure(describeCommandFailure(error));
    } finally {
      setBusy(false);
    }
  }

  const workspace =
    state.status === "ready" ? state.snapshot.workspace : null;
  const notice =
    state.status === "ready" ? state.snapshot.notice : null;

  return (
    <section
      aria-labelledby="workspace-heading"
      className="mt-8 border-t border-stone-200/70 pt-7"
    >
      <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-amber-800">
        Workspace
      </p>
      <h2
        id="workspace-heading"
        className="mt-2 font-serif text-2xl font-medium tracking-tight text-stone-950"
      >
        {workspace === null
          ? "Choose where your images live"
          : "Your workspace is ready"}
      </h2>
      <p className="mt-2 max-w-xl text-sm leading-6 text-stone-600">
        Pebble saves real PNG files and a local studio.db in one folder you
        control. Nothing gets hidden in app storage.
      </p>

      {notice !== null && (
        <div className="mt-4 rounded-2xl border border-amber-200/80 bg-amber-50/70 p-4 text-sm leading-6 text-amber-950">
          {notice}
        </div>
      )}

      {state.status === "loading" && (
        <p role="status" className="mt-5 text-sm text-stone-500">
          Checking your workspace...
        </p>
      )}

      {state.status === "failed" && (
        <InlineError failure={state.failure} onRetry={retryLoad} />
      )}

      {state.status === "ready" && workspace === null && (
        <div className="mt-5 rounded-2xl border border-dashed border-stone-300 bg-stone-50/70 p-5">
          <p className="text-sm font-medium text-stone-900">
            No workspace folder yet
          </p>
          <p className="mt-1 max-w-lg text-sm leading-6 text-stone-600">
            Pick a folder such as Pictures/LocalStudio. Your generated PNGs and
            studio.db will be written there.
          </p>
          <button
            type="button"
            className={`${PRIMARY_BUTTON} mt-4`}
            onClick={() => void chooseWorkspaceFolder()}
            disabled={busy}
          >
            {busy ? "Opening..." : "Choose folder"}
          </button>
        </div>
      )}

      {state.status === "ready" && workspace !== null && (
        <>
          <div className="mt-5 rounded-2xl border border-stone-200 bg-stone-50/80 p-4">
            <p className="text-[11px] font-medium uppercase tracking-[0.12em] text-stone-500">
              Workspace folder
            </p>
            <p className="mt-1.5 break-all font-mono text-[11px] leading-5 text-stone-700">
              {workspace.path}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                className={SECONDARY_BUTTON}
                onClick={() => void chooseWorkspaceFolder()}
                disabled={busy}
              >
                {busy ? "Opening..." : "Change folder"}
              </button>
              <p className="text-xs text-stone-500">
                PNGs and studio.db stay in this folder.
              </p>
            </div>
          </div>

          <BinManager key={workspace.path} />
        </>
      )}

      {pickerFailure !== null && <InlineError failure={pickerFailure} />}
    </section>
  );
}
