import { useEffect, useState, type FormEvent } from "react";

import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import {
  createBin,
  deleteBin,
  listBins,
  renameBin,
  type Bin,
} from "../lib/workspace";
import { InlineError } from "./InlineError";

const TEXT_INPUT =
  "min-w-0 flex-1 rounded-full border border-stone-300 bg-white px-4 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-amber-600 focus:outline-none focus:ring-2 focus:ring-amber-600/20 disabled:cursor-not-allowed disabled:opacity-60";
const ADD_BUTTON =
  "inline-flex shrink-0 items-center justify-center rounded-full bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 transition-colors hover:bg-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-2 focus-visible:ring-offset-[#fffdf9] disabled:cursor-not-allowed disabled:bg-stone-400";
const SMALL_BUTTON =
  "inline-flex items-center justify-center rounded-full border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 transition-colors hover:border-stone-400 hover:bg-stone-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50";
const DANGER_BUTTON =
  "inline-flex items-center justify-center rounded-full bg-red-700 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";
const TEXT_BUTTON =
  "rounded-full px-2 py-1 text-xs font-medium text-stone-600 transition-colors hover:bg-white hover:text-stone-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50";

export function BinManager() {
  const [bins, setBins] = useState<Bin[] | null>(null);
  const [loadFailure, setLoadFailure] = useState<CommandFailure | null>(null);
  const [actionFailure, setActionFailure] = useState<CommandFailure | null>(
    null,
  );
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [pendingDeleteId, setPendingDeleteId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;

    setLoadFailure(null);
    listBins()
      .then((loaded) => {
        if (active) {
          setBins(loaded);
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

  function retryLoad() {
    setBins(null);
    setLoadAttempt((current) => current + 1);
  }

  async function runAction(action: () => Promise<void>) {
    if (busy) {
      return;
    }

    setBusy(true);
    setActionFailure(null);

    try {
      await action();
    } catch (error: unknown) {
      setActionFailure(describeCommandFailure(error));
    } finally {
      setBusy(false);
    }
  }

  function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = newName.trim();
    if (name.length === 0 || busy) {
      return;
    }

    void runAction(async () => {
      const created = await createBin(name);
      setBins((current) =>
        current === null ? [created] : [...current, created],
      );
      setNewName("");
    });
  }

  function startRenaming(bin: Bin) {
    setEditingId(bin.id);
    setEditName(bin.name);
    setPendingDeleteId(null);
    setActionFailure(null);
  }

  function handleRename(event: FormEvent<HTMLFormElement>, id: number) {
    event.preventDefault();
    const name = editName.trim();
    if (name.length === 0 || busy) {
      return;
    }

    void runAction(async () => {
      const updated = await renameBin(id, name);
      setBins(
        (current) =>
          current?.map((bin) => (bin.id === id ? updated : bin)) ?? [],
      );
      setEditingId(null);
    });
  }

  function confirmDelete(id: number) {
    if (busy) {
      return;
    }

    void runAction(async () => {
      await deleteBin(id);
      setBins(
        (current) => current?.filter((bin) => bin.id !== id) ?? [],
      );
      setPendingDeleteId(null);
    });
  }

  return (
    <section
      aria-labelledby="bins-heading"
      className="mt-6 rounded-2xl border border-stone-200 bg-stone-50/70 p-5"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3
            id="bins-heading"
            className="text-sm font-medium text-stone-900"
          >
            Project bins
          </h3>
          <p className="mt-1 max-w-lg text-xs leading-5 text-stone-600">
            Group images into bins. Deleting a bin keeps its PNG files and
            leaves those images unfiled.
          </p>
        </div>
        {bins !== null && (
          <span className="shrink-0 rounded-full border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-600">
            {bins.length} {bins.length === 1 ? "bin" : "bins"}
          </span>
        )}
      </div>

      {actionFailure !== null && <InlineError failure={actionFailure} />}

      {bins === null ? (
        loadFailure !== null ? (
          <InlineError failure={loadFailure} onRetry={retryLoad} />
        ) : (
          <p role="status" className="mt-4 text-xs text-stone-500">
            Loading project bins...
          </p>
        )
      ) : (
        <>
          {bins.length === 0 ? (
            <p className="mt-4 text-sm text-stone-500">No bins yet.</p>
          ) : (
            <ul className="mt-4 space-y-2">
              {bins.map((bin) => {
                if (editingId === bin.id) {
                  return (
                    <li
                      key={bin.id}
                      className="rounded-xl border border-amber-200 bg-white px-3.5 py-2.5"
                    >
                      <form
                        className="flex items-center gap-2"
                        onSubmit={(event) => handleRename(event, bin.id)}
                      >
                        <label
                          className="sr-only"
                          htmlFor={`bin-name-${bin.id}`}
                        >
                          Rename {bin.name}
                        </label>
                        <input
                          id={`bin-name-${bin.id}`}
                          value={editName}
                          onChange={(event) => setEditName(event.target.value)}
                          maxLength={80}
                          autoFocus
                          disabled={busy}
                          className={`${TEXT_INPUT} py-1.5 text-xs`}
                        />
                        <button
                          type="submit"
                          className={SMALL_BUTTON}
                          disabled={busy || editName.trim().length === 0}
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          className={TEXT_BUTTON}
                          onClick={() => setEditingId(null)}
                          disabled={busy}
                        >
                          Cancel
                        </button>
                      </form>
                    </li>
                  );
                }

                if (pendingDeleteId === bin.id) {
                  return (
                    <li
                      key={bin.id}
                      className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-3"
                    >
                      <p className="text-sm text-stone-800">
                        Delete{" "}
                        <span className="font-medium">{bin.name}</span>?
                      </p>
                      <p className="mt-1 text-xs leading-5 text-stone-600">
                        Its images stay in your workspace and become unfiled.
                      </p>
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        <button
                          type="button"
                          className={DANGER_BUTTON}
                          onClick={() => confirmDelete(bin.id)}
                          disabled={busy}
                        >
                          Delete bin
                        </button>
                        <button
                          type="button"
                          className={SMALL_BUTTON}
                          onClick={() => setPendingDeleteId(null)}
                          disabled={busy}
                        >
                          Keep bin
                        </button>
                      </div>
                    </li>
                  );
                }

                return (
                  <li
                    key={bin.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-stone-200 bg-white/80 px-3.5 py-2.5"
                  >
                    <span className="min-w-0 break-words text-sm font-medium text-stone-800">
                      {bin.name}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        className={TEXT_BUTTON}
                        onClick={() => startRenaming(bin)}
                        disabled={busy}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        className={`${TEXT_BUTTON} hover:text-red-700`}
                        onClick={() => {
                          setPendingDeleteId(bin.id);
                          setEditingId(null);
                          setActionFailure(null);
                        }}
                        disabled={busy}
                      >
                        Delete
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <form className="mt-4 flex items-center gap-2" onSubmit={handleCreate}>
            <label className="sr-only" htmlFor="new-bin-name">
              New bin name
            </label>
            <input
              id="new-bin-name"
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="New bin name"
              maxLength={80}
              disabled={busy}
              className={TEXT_INPUT}
            />
            <button
              type="submit"
              className={ADD_BUTTON}
              disabled={busy || newName.trim().length === 0}
            >
              Add bin
            </button>
          </form>
        </>
      )}
    </section>
  );
}
