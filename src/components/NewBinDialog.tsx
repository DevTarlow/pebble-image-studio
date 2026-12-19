import { useState } from "react";

import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import { createBin, type Bin } from "../lib/workspace";
import { InlineError } from "./InlineError";
import { Modal } from "./Modal";

export function NewBinDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (bin: Bin) => void;
}) {
  const [name, setName] = useState("");
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState<CommandFailure | null>(null);

  async function submit() {
    if (name.trim().length === 0) {
      return;
    }
    setWorking(true);
    setFailure(null);
    try {
      const bin = await createBin(name);
      onCreated(bin);
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
      setWorking(false);
    }
  }

  return (
    <Modal
      title="New project bucket"
      subtitle="A bucket keeps a group of images together. You can rename or delete it later."
      onClose={onClose}
      width="max-w-md"
    >
      <form
        className="p-5 sm:p-6"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="block text-xs font-medium text-slate-700">
          Bucket name
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={80}
            autoFocus
            disabled={working}
            placeholder="e.g. Storybook pebbles"
            className="mt-1.5 h-11 w-full rounded-2xl border border-slate-300/80 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-500/70 focus:outline-none focus:ring-2 focus:ring-amber-500/15 disabled:opacity-60"
          />
        </label>
        {failure !== null && <InlineError failure={failure} />}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={working}
            onClick={onClose}
            className="rounded-full border border-slate-300/80 bg-white/70 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={working || name.trim().length === 0}
            className="rounded-full bg-slate-900 px-4 py-2 text-xs font-medium text-slate-50 transition-colors hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:bg-slate-400"
          >
            {working ? "Creating…" : "Create bucket"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
