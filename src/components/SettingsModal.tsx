import { useEffect, useState } from "react";

import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import {
  deleteBin,
  listBins,
  openWorkspaceFolder,
  renameBin,
  type Bin,
} from "../lib/workspace";
import { InlineError } from "./InlineError";
import { Modal } from "./Modal";

function BinsSettings({
  locked,
  onBinsChanged,
}: {
  locked: boolean;
  onBinsChanged: () => void;
}) {
  const [bins, setBins] = useState<Bin[]>([]);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<CommandFailure | null>(null);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [working, setWorking] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  async function refresh() {
    try {
      setBins(await listBins());
      setFailure(null);
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function saveRename(id: number) {
    setWorking(true);
    setFailure(null);
    try {
      await renameBin(id, renameValue);
      setRenamingId(null);
      await refresh();
      onBinsChanged();
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    } finally {
      setWorking(false);
    }
  }

  async function removeBin(id: number) {
    setWorking(true);
    setFailure(null);
    try {
      await deleteBin(id);
      setConfirmDeleteId(null);
      await refresh();
      onBinsChanged();
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
    } finally {
      setWorking(false);
    }
  }

  return (
    <section>
      <div className="flex items-end justify-between gap-3">
        <div>
          <h3 className="font-serif text-xl font-medium tracking-tight text-stone-950">
            Project bins
          </h3>
          <p className="mt-1 text-xs leading-5 text-stone-500">
            Bins group your images. New bins are created from the header.
            Deleting a bin keeps its images in All images.
          </p>
        </div>
      </div>

      {loading ? (
        <p className="mt-4 text-xs text-stone-400">Loading bins…</p>
      ) : bins.length === 0 ? (
        <p className="mt-4 rounded-2xl border border-dashed border-stone-300 bg-white/50 px-3 py-4 text-center text-xs text-stone-500">
          No bins yet. Use + New Bin in the header to create one.
        </p>
      ) : (
        <ul className="mt-4 space-y-2">
          {bins.map((bin) => (
            <li
              key={bin.id}
              className="rounded-2xl border border-stone-200/80 bg-white/65 px-3.5 py-3"
            >
              {renamingId === bin.id ? (
                <form
                  className="flex items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveRename(bin.id);
                  }}
                >
                  <input
                    value={renameValue}
                    onChange={(event) => setRenameValue(event.target.value)}
                    aria-label={`Rename ${bin.name}`}
                    maxLength={80}
                    autoFocus
                    disabled={working || locked}
                    className="h-9 min-w-0 flex-1 rounded-full border border-stone-300/80 bg-white px-3 text-xs text-stone-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    disabled={
                      working ||
                      locked ||
                      renameValue.trim().length === 0
                    }
                    className="h-9 rounded-full bg-stone-900 px-3.5 text-xs font-medium text-stone-50 transition-colors hover:bg-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:bg-stone-400"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    disabled={working}
                    onClick={() => setRenamingId(null)}
                    className="h-9 rounded-full px-2.5 text-xs text-stone-500 hover:text-stone-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </form>
              ) : confirmDeleteId === bin.id ? (
                <div>
                  <p className="text-xs font-medium text-stone-800">
                    Delete &ldquo;{bin.name}&rdquo;?
                  </p>
                  <p className="mt-1 text-[11px] leading-4 text-stone-500">
                    Its images will stay in All images. No PNGs are removed.
                  </p>
                  <div className="mt-2.5 flex gap-2">
                    <button
                      type="button"
                      disabled={working || locked}
                      onClick={() => setConfirmDeleteId(null)}
                      className="h-8 rounded-full border border-stone-300/80 bg-white/70 px-3 text-[11px] font-medium text-stone-700 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
                    >
                      Keep bin
                    </button>
                    <button
                      type="button"
                      disabled={working || locked}
                      onClick={() => void removeBin(bin.id)}
                      className="h-8 rounded-full bg-red-700 px-3 text-[11px] font-medium text-white hover:bg-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50"
                    >
                      {working ? "Deleting…" : "Delete bin"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-xs font-medium text-stone-700">
                    {bin.name}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={locked || working}
                      onClick={() => {
                        setRenamingId(bin.id);
                        setRenameValue(bin.name);
                        setConfirmDeleteId(null);
                      }}
                      className="rounded-full px-2.5 py-1 text-[11px] text-stone-500 hover:bg-stone-100 hover:text-stone-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      disabled={locked || working}
                      onClick={() => {
                        setConfirmDeleteId(bin.id);
                        setRenamingId(null);
                      }}
                      className="rounded-full px-2.5 py-1 text-[11px] text-red-600/80 hover:bg-red-50 hover:text-red-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {locked && (
        <p className="mt-3 text-[11px] leading-4 text-stone-400">
          Bin changes are paused while an image is generating.
        </p>
      )}
      {failure !== null && <InlineError failure={failure} />}
    </section>
  );
}

function PathRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] font-semibold uppercase tracking-[0.16em] text-stone-400">
        {label}
      </dt>
      <dd className="mt-1 break-all rounded-xl border border-stone-200/70 bg-white/55 px-2.5 py-2 font-mono text-[11px] leading-4 text-stone-600">
        {value}
      </dd>
    </div>
  );
}

export function SettingsModal({
  workspacePath,
  modelsPath,
  gpuName,
  tierLabel,
  locked,
  onClose,
  onBinsChanged,
}: {
  workspacePath: string;
  modelsPath: string;
  gpuName: string | null;
  tierLabel: string | null;
  locked: boolean;
  onClose: () => void;
  onBinsChanged: () => void;
}) {
  const [folderFailure, setFolderFailure] = useState<CommandFailure | null>(
    null,
  );
  const [opening, setOpening] = useState(false);

  async function openFolder() {
    setOpening(true);
    setFolderFailure(null);
    try {
      await openWorkspaceFolder();
    } catch (error: unknown) {
      setFolderFailure(describeCommandFailure(error));
    } finally {
      setOpening(false);
    }
  }

  return (
    <Modal
      title="Settings"
      subtitle="Your local studio, stored in folders you control."
      onClose={onClose}
      width="max-w-2xl"
    >
      <div className="flex flex-col gap-7 p-5 sm:p-6">
        <section>
          <h3 className="font-serif text-xl font-medium tracking-tight text-stone-950">
            General
          </h3>
          <dl className="mt-4 flex flex-col gap-4">
            <PathRow label="Workspace" value={workspacePath} />
            <PathRow label="Models" value={modelsPath} />
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-[0.16em] text-stone-400">
                Hardware tier
              </dt>
              <dd className="mt-1 text-xs text-stone-600">
                {gpuName ?? "No supported GPU detected"}
                {tierLabel !== null && ` · ${tierLabel}`}
              </dd>
            </div>
          </dl>
          <button
            type="button"
            disabled={opening}
            onClick={() => void openFolder()}
            className="mt-4 inline-flex items-center justify-center rounded-full border border-stone-300/80 bg-white/70 px-4 py-2 text-xs font-medium text-stone-700 transition-colors hover:border-stone-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
          >
            {opening ? "Opening folder…" : "Open workspace folder"}
          </button>
          {folderFailure !== null && <InlineError failure={folderFailure} />}
        </section>

        <div className="border-t border-stone-200/70 pt-6">
          <BinsSettings locked={locked} onBinsChanged={onBinsChanged} />
        </div>
      </div>
    </Modal>
  );
}
