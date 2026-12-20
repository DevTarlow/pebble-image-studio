import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";

import {
  getAdvancedSettings,
  MAX_VRAM_CAP_GIB,
  MIN_VRAM_CAP_GIB,
  testEndpoint,
  updateAdvancedSettings,
  type AdvancedSettings,
} from "../lib/advanced";
import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import type { HardwareProfile } from "../lib/hardware";
import { getModelPlan, type ModelPlan } from "../lib/models";
import {
  deleteBin,
  listBins,
  openModelsFolder,
  openWorkspaceFolder,
  renameBin,
  type Bin,
} from "../lib/workspace";
import { APP_VERSION } from "../lib/ui";
import { InlineError } from "./InlineError";
import { Modal } from "./Modal";

const GIB_BYTES = 1024 * 1024 * 1024;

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
          <h3 className="font-serif text-xl font-medium tracking-tight text-slate-950">
            Project buckets
          </h3>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            Buckets group your images. New buckets are created from the header.
            Deleting a bucket keeps its images in All images.
          </p>
        </div>
      </div>

      {loading ? (
        <p className="mt-4 text-xs text-slate-400">Loading buckets…</p>
      ) : bins.length === 0 ? (
        <p className="mt-4 rounded-2xl border border-dashed border-slate-300 bg-white/50 px-3 py-4 text-center text-xs text-slate-500">
          No buckets yet. Use + New Bucket in the header to create one.
        </p>
      ) : (
        <ul className="mt-4 space-y-2">
          {bins.map((bin) => (
            <li
              key={bin.id}
              className="rounded-2xl border border-slate-200/80 bg-white/65 px-3.5 py-3"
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
                    className="h-9 min-w-0 flex-1 rounded-full border border-slate-300/80 bg-white px-3 text-xs text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    disabled={
                      working ||
                      locked ||
                      renameValue.trim().length === 0
                    }
                    className="h-9 rounded-full bg-slate-900 px-3.5 text-xs font-medium text-slate-50 transition-colors hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:bg-slate-400"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    disabled={working}
                    onClick={() => setRenamingId(null)}
                    className="h-9 rounded-full px-2.5 text-xs text-slate-500 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </form>
              ) : confirmDeleteId === bin.id ? (
                <div>
                  <p className="text-xs font-medium text-slate-800">
                    Delete &ldquo;{bin.name}&rdquo;?
                  </p>
                  <p className="mt-1 text-xs leading-4 text-slate-500">
                    Its images will stay in All images. No PNGs are removed.
                  </p>
                  <div className="mt-2.5 flex gap-2">
                    <button
                      type="button"
                      disabled={working || locked}
                      onClick={() => setConfirmDeleteId(null)}
                      className="h-8 rounded-full border border-slate-300/80 bg-white/70 px-3 text-xs font-medium text-slate-700 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
                    >
                      Keep bucket
                    </button>
                    <button
                      type="button"
                      disabled={working || locked}
                      onClick={() => void removeBin(bin.id)}
                      className="h-8 rounded-full bg-red-700 px-3 text-xs font-medium text-white hover:bg-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50"
                    >
                      {working ? "Deleting…" : "Delete bucket"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-xs font-medium text-slate-700">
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
                      className="rounded-full px-2.5 py-1 text-xs text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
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
                      className="rounded-full px-2.5 py-1 text-xs text-red-600/80 hover:bg-red-50 hover:text-red-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50"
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
        <p className="mt-3 text-xs leading-4 text-slate-400">
          Bucket changes are paused while an image is generating.
        </p>
      )}
      {failure !== null && <InlineError failure={failure} />}
    </section>
  );
}

function PathRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-medium text-slate-500">
        {label}
      </dt>
      <dd className="mt-1 break-all rounded-xl border border-slate-200/70 bg-white/55 px-2.5 py-2 text-xs leading-4 text-slate-600">
        {value}
      </dd>
    </div>
  );
}

function bytesToGiB(bytes: number): number {
  return Number((bytes / GIB_BYTES).toFixed(1));
}

function formatGiB(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function AdvancedSettingsForm({
  initial,
  profile,
  locked,
  onSaved,
}: {
  initial: AdvancedSettings;
  profile: HardwareProfile;
  locked: boolean;
  onSaved: (settings: AdvancedSettings) => void;
}) {
  const defaultCap = bytesToGiB(profile.maxVramBytes);
  const [overrideVram, setOverrideVram] = useState(initial.vramCapGib !== null);
  const [vramValue, setVramValue] = useState(
    String(initial.vramCapGib ?? defaultCap),
  );
  const [useEndpoint, setUseEndpoint] = useState(initial.endpointUrl !== null);
  const [endpoint, setEndpoint] = useState(initial.endpointUrl ?? "");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const savedTimer = useRef<number | null>(null);
  const [saveFailure, setSaveFailure] = useState<CommandFailure | null>(null);

  useEffect(() => {
    return () => {
      if (savedTimer.current !== null) {
        window.clearTimeout(savedTimer.current);
      }
    };
  }, []);
  const [testStatus, setTestStatus] = useState<
    "idle" | "testing" | "success" | "failed"
  >("idle");
  const [testFailure, setTestFailure] = useState<CommandFailure | null>(null);

  const vramNumber = Number(vramValue);
  const vramValid =
    Number.isFinite(vramNumber) &&
    vramNumber >= MIN_VRAM_CAP_GIB &&
    vramNumber <= MAX_VRAM_CAP_GIB;
  const endpointValue = endpoint.trim();

  function markDirty() {
    setSaved(false);
    setSaveFailure(null);
  }

  async function runTest() {
    if (endpointValue.length === 0 || locked) {
      return;
    }
    setTestStatus("testing");
    setTestFailure(null);
    try {
      await testEndpoint(endpointValue);
      setTestStatus("success");
    } catch (error: unknown) {
      setTestStatus("failed");
      setTestFailure(describeCommandFailure(error));
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || saving) {
      return;
    }
    setSaved(false);
    setSaveFailure(null);

    if (overrideVram && !vramValid) {
      setSaveFailure({
        message: `The VRAM cap must be between ${MIN_VRAM_CAP_GIB} and ${MAX_VRAM_CAP_GIB} GiB.`,
        hint: null,
      });
      return;
    }
    if (useEndpoint && endpointValue.length === 0) {
      setSaveFailure({
        message: "Enter an endpoint URL or turn off the custom endpoint.",
        hint: null,
      });
      return;
    }

    const next: AdvancedSettings = {
      vramCapGib: overrideVram ? vramNumber : null,
      endpointUrl: useEndpoint ? endpointValue : null,
    };

    setSaving(true);
    try {
      const normalized = await updateAdvancedSettings(next);
      setOverrideVram(normalized.vramCapGib !== null);
      setVramValue(String(normalized.vramCapGib ?? defaultCap));
      setUseEndpoint(normalized.endpointUrl !== null);
      setEndpoint(normalized.endpointUrl ?? "");
      setSaved(true);
      if (savedTimer.current !== null) {
        window.clearTimeout(savedTimer.current);
      }
      savedTimer.current = window.setTimeout(() => {
        setSaved(false);
        savedTimer.current = null;
      }, 3000);
      onSaved(normalized);
    } catch (error: unknown) {
      setSaveFailure(describeCommandFailure(error));
    } finally {
      setSaving(false);
    }
  }

  function resetDefaults() {
    setOverrideVram(false);
    setVramValue(String(defaultCap));
    setUseEndpoint(false);
    setEndpoint("");
    setSaved(false);
    setSaveFailure(null);
    setTestStatus("idle");
    setTestFailure(null);
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-7 p-5 sm:p-6"
    >
      <div className="rounded-2xl border border-amber-300/70 bg-amber-50/80 p-3.5 text-xs leading-5 text-amber-950">
        <p className="font-semibold">These controls can override the safety rails.</p>
        <p className="mt-1">
          The engine still launches with auto-fit and a hard VRAM limit, but
          these changes can reduce desktop headroom and cause out-of-memory
          errors. Only change them when you understand the tradeoff.
        </p>
      </div>

      <section>
        <h3 className="font-serif text-xl font-medium tracking-tight text-slate-950">
          VRAM cap
        </h3>
        <p className="mt-1 text-xs leading-5 text-slate-500">
          Automatic profile cap: {formatGiB(defaultCap)} GiB. The limit stays
          enforced on every launch; this replaces the number. If free VRAM is
          low, the engine also starts below the cap with a 2 GiB safety reserve.
        </p>
        <label className="mt-3 flex items-start gap-2.5 text-xs text-slate-700">
          <input
            type="checkbox"
            checked={overrideVram}
            disabled={locked || saving}
            onChange={(event) => {
              setOverrideVram(event.target.checked);
              markDirty();
            }}
            className="mt-0.5 accent-amber-700"
          />
          <span>Override the automatic VRAM cap</span>
        </label>
        {overrideVram && (
          <div className="mt-3">
            <label className="text-xs font-medium text-slate-500">
              Cap in GiB
              <input
                type="number"
                min={MIN_VRAM_CAP_GIB}
                max={MAX_VRAM_CAP_GIB}
                step={0.5}
                value={vramValue}
                disabled={locked || saving}
                onChange={(event) => {
                  setVramValue(event.target.value);
                  markDirty();
                }}
                className="mt-1.5 h-10 w-36 rounded-2xl border border-slate-300/80 bg-white px-3 text-sm tabular-nums text-slate-900 focus:border-amber-500/70 focus:outline-none focus:ring-2 focus:ring-amber-500/15 disabled:opacity-60"
              />
            </label>
            {vramValid && vramNumber > defaultCap && (
              <p className="mt-2 text-xs leading-4 text-amber-800">
                This is above the {formatGiB(defaultCap)} GiB profile default and
                leaves less desktop headroom.
              </p>
            )}
          </div>
        )}
        <p className="mt-2 text-xs leading-4 text-slate-400">
          The new cap applies the next time the built-in engine starts.
        </p>
      </section>

      <section className="border-t border-slate-200/70 pt-6">
        <h3 className="font-serif text-xl font-medium tracking-tight text-slate-950">
          Custom endpoint
        </h3>
        <p className="mt-1 text-xs leading-5 text-slate-500">
          Bring your own local endpoint by pointing Pebble at a compatible
          sd-server instead of the built-in engine.
        </p>
        <label className="mt-3 flex items-start gap-2.5 text-xs text-slate-700">
          <input
            type="checkbox"
            checked={useEndpoint}
            disabled={locked || saving}
            onChange={(event) => {
              setUseEndpoint(event.target.checked);
              setTestStatus("idle");
              setTestFailure(null);
              markDirty();
            }}
            className="mt-0.5 accent-amber-700"
          />
          <span>Use a custom sd-server endpoint</span>
        </label>
        {useEndpoint && (
          <div className="mt-3">
            <label className="block text-xs font-medium text-slate-500">
              Endpoint URL
              <div className="mt-1.5 flex flex-wrap gap-2">
                <input
                  type="text"
                  inputMode="url"
                  spellCheck={false}
                  autoComplete="off"
                  value={endpoint}
                  disabled={locked || saving}
                  onChange={(event) => {
                    setEndpoint(event.target.value);
                    setTestStatus("idle");
                    setTestFailure(null);
                    markDirty();
                  }}
                  placeholder="http://127.0.0.1:7860"
                  className="h-10 min-w-0 flex-1 rounded-2xl border border-slate-300/80 bg-white px-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-amber-500/70 focus:outline-none focus:ring-2 focus:ring-amber-500/15 disabled:opacity-60"
                />
                <button
                  type="button"
                  disabled={
                    locked ||
                    saving ||
                    testStatus === "testing" ||
                    endpointValue.length === 0
                  }
                  onClick={() => void runTest()}
                  className="inline-flex h-10 items-center justify-center rounded-full border border-slate-300/80 bg-white/70 px-3.5 text-xs font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {testStatus === "testing" ? "Testing…" : "Test connection"}
                </button>
              </div>
            </label>
            {testStatus === "success" && (
              <p
                role="status"
                className="mt-2 text-xs leading-4 text-emerald-700"
              >
                Endpoint responded. Save to use it.
              </p>
            )}
            {testFailure !== null && <InlineError failure={testFailure} />}
          </div>
        )}
        <p className="mt-2 text-xs leading-5 text-slate-500">
          With a custom endpoint, local model checks, local model downloads,
          VRAM guardrails, and LoRA attachments do not apply. The endpoint must
          serve a compatible Qwen-Image 2.1 model and manage its own VRAM.
          Prompts and reference images are sent to the address you enter.
        </p>
      </section>

      {saveFailure !== null && <InlineError failure={saveFailure} />}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/70 pt-5">
        <button
          type="button"
          disabled={locked || saving}
          onClick={resetDefaults}
          className="rounded-full px-2 py-1.5 text-xs font-medium text-slate-500 underline decoration-slate-300 underline-offset-4 transition-colors hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
        >
          Reset to defaults
        </button>
        <div className="flex items-center gap-3">
          {saved && (
            <span
              role="status"
              className="text-xs font-medium text-emerald-700"
            >
              Advanced settings saved.
            </span>
          )}
          <button
            type="submit"
            disabled={locked || saving}
            className="inline-flex h-10 items-center justify-center rounded-full bg-slate-900 px-5 text-xs font-medium text-slate-50 transition-colors hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:bg-slate-400"
          >
            {saving ? "Saving…" : "Save advanced settings"}
          </button>
        </div>
      </div>
      {locked && (
        <p className="text-xs leading-4 text-slate-400">
          Advanced settings are locked while an image is generating.
        </p>
      )}
    </form>
  );
}

export function SettingsModal({
  workspacePath,
  modelsPath,
  gpuName,
  profile,
  locked,
  onClose,
  onBinsChanged,
  onAdvancedSaved,
}: {
  workspacePath: string;
  modelsPath: string;
  gpuName: string | null;
  profile: HardwareProfile;
  locked: boolean;
  onClose: () => void;
  onBinsChanged: () => void;
  onAdvancedSaved: (settings: AdvancedSettings) => void;
}) {
  const [folderFailure, setFolderFailure] = useState<CommandFailure | null>(
    null,
  );
  const [openingTarget, setOpeningTarget] = useState<
    "workspace" | "models" | null
  >(null);
  const [tab, setTab] = useState<"general" | "advanced">("general");
  const [advancedRevealed, setAdvancedRevealed] = useState(false);
  const [versionClicks, setVersionClicks] = useState(0);
  const [advanced, setAdvanced] = useState<AdvancedSettings | null>(null);
  const [advancedFailure, setAdvancedFailure] = useState<CommandFailure | null>(
    null,
  );
  const [advancedLoading, setAdvancedLoading] = useState(true);
  const [modelPlan, setModelPlan] = useState<ModelPlan | null>(null);
  const generalTabId = useId();
  const advancedTabId = useId();
  const generalTabRef = useRef<HTMLButtonElement>(null);
  const advancedTabRef = useRef<HTMLButtonElement>(null);

  async function loadAdvanced() {
    setAdvancedLoading(true);
    setAdvancedFailure(null);
    try {
      setAdvanced(await getAdvancedSettings());
    } catch (error: unknown) {
      setAdvancedFailure(describeCommandFailure(error));
    } finally {
      setAdvancedLoading(false);
    }
  }

  useEffect(() => {
    void loadAdvanced();
    getModelPlan()
      .then(setModelPlan)
      .catch(() => setModelPlan(null));
  }, []);

  async function openFolder(target: "workspace" | "models") {
    setOpeningTarget(target);
    setFolderFailure(null);
    try {
      if (target === "workspace") {
        await openWorkspaceFolder();
      } else {
        await openModelsFolder();
      }
    } catch (error: unknown) {
      setFolderFailure(describeCommandFailure(error));
    } finally {
      setOpeningTarget(null);
    }
  }

  function handleTabKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!advancedRevealed) {
      return;
    }
    let next: "general" | "advanced" | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      next = tab === "general" ? "advanced" : "general";
    } else if (event.key === "Home") {
      next = "general";
    } else if (event.key === "End") {
      next = "advanced";
    }
    if (next !== null) {
      event.preventDefault();
      setTab(next);
      (next === "general" ? generalTabRef : advancedTabRef).current?.focus();
    }
  }

  function tapVersion() {
    const next = versionClicks + 1;
    setVersionClicks(next);
    if (next >= 5) {
      setAdvancedRevealed(true);
      setVersionClicks(0);
      setTab("advanced");
    }
  }

  return (
    <Modal
      title="Settings"
      subtitle="Your local studio, stored in folders you control."
      onClose={onClose}
      width="max-w-2xl"
    >
      <div
        className="sticky top-0 z-10 flex items-center gap-1 border-b border-slate-200/70 bg-surface/95 px-5 backdrop-blur sm:px-6"
        role="tablist"
        aria-label="Settings sections"
        onKeyDown={handleTabKeyDown}
      >
        <button
          ref={generalTabRef}
          id={generalTabId}
          type="button"
          role="tab"
          aria-selected={tab === "general"}
          tabIndex={tab === "general" ? 0 : -1}
          onClick={() => setTab("general")}
          className="relative px-3.5 py-3 text-xs font-medium text-slate-500 transition-colors hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-600 aria-selected:text-slate-950 aria-selected:after:absolute aria-selected:after:inset-x-2 aria-selected:after:bottom-0 aria-selected:after:border-b-2 aria-selected:after:border-amber-700 aria-selected:after:content-['']"
        >
          General
        </button>
        {advancedRevealed && (
          <button
            ref={advancedTabRef}
            id={advancedTabId}
            type="button"
            role="tab"
            aria-selected={tab === "advanced"}
            tabIndex={tab === "advanced" ? 0 : -1}
            onClick={() => setTab("advanced")}
            className="relative px-3.5 py-3 text-xs font-medium text-slate-500 transition-colors hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-600 aria-selected:text-slate-950 aria-selected:after:absolute aria-selected:after:inset-x-2 aria-selected:after:bottom-0 aria-selected:after:border-b-2 aria-selected:after:border-amber-700 aria-selected:after:content-['']"
          >
            Advanced
          </button>
        )}
      </div>

      {tab === "general" && (
        <div
          role="tabpanel"
          aria-labelledby={generalTabId}
          className="flex flex-col gap-7 p-5 sm:p-6"
        >
          <section>
            <h3 className="font-serif text-xl font-medium tracking-tight text-slate-950">
              Local studio
            </h3>
            <dl className="mt-4 flex flex-col gap-4">
              <PathRow label="Workspace" value={workspacePath} />
              <PathRow label="Models" value={modelsPath} />
              <div>
                <dt className="text-xs font-medium text-slate-500">
                  Hardware profile
                </dt>
                <dd className="mt-1 text-xs text-slate-600">
                  {gpuName ?? "No supported GPU detected"} · {profile.label}
                </dd>
              </div>
            </dl>
            {modelPlan !== null && modelPlan.legacyFiles.length > 0 && (
              <div className="mt-4 rounded-2xl border border-slate-200/80 bg-white/60 p-3.5 text-xs leading-5 text-slate-500">
                <p className="font-medium text-slate-700">
                  Older model files no longer used by Pebble:
                </p>
                <ul className="mt-1.5 space-y-1 text-xs">
                  {modelPlan.legacyFiles.map((name) => (
                    <li key={name} className="break-all">
                      {name}
                    </li>
                  ))}
                </ul>
                <p className="mt-1.5">
                  They are safe to remove yourself if you want the disk space.
                  Pebble will not delete them.
                </p>
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={openingTarget !== null}
                onClick={() => void openFolder("workspace")}
                className="inline-flex items-center justify-center rounded-full border border-slate-300/80 bg-white/70 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
              >
                {openingTarget === "workspace"
                  ? "Opening folder…"
                  : "Open workspace folder"}
              </button>
              <button
                type="button"
                disabled={openingTarget !== null}
                onClick={() => void openFolder("models")}
                className="inline-flex items-center justify-center rounded-full border border-slate-300/80 bg-white/70 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
              >
                {openingTarget === "models"
                  ? "Opening folder…"
                  : "Open models folder"}
              </button>
            </div>
            {folderFailure !== null && <InlineError failure={folderFailure} />}
          </section>

          <div className="border-t border-slate-200/70 pt-6">
            <BinsSettings locked={locked} onBinsChanged={onBinsChanged} />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/70 pt-5">
            <button
              type="button"
              onClick={tapVersion}
              title={`Version ${APP_VERSION}`}
              className="cursor-default rounded-full px-1 py-1 text-xs text-slate-400 focus:outline-none focus-visible:ring-1 focus-visible:ring-slate-300"
            >
              Version {APP_VERSION}
            </button>
            {versionClicks >= 3 && !advancedRevealed && (
              <span className="text-xs text-slate-400">
                Keep clicking…
              </span>
            )}
          </div>
        </div>
      )}

      {tab === "advanced" && advancedRevealed && (
        <div role="tabpanel" aria-labelledby={advancedTabId}>
          {advancedLoading && advanced === null && (
            <p className="p-5 text-xs text-slate-400 sm:p-6">
              Loading advanced settings…
            </p>
          )}
          {!advancedLoading && advancedFailure !== null && (
            <div className="p-5 sm:p-6">
              <InlineError
                failure={advancedFailure}
                onRetry={() => void loadAdvanced()}
              />
            </div>
          )}
          {advanced !== null &&
            advancedFailure === null &&
            !advancedLoading && (
            <AdvancedSettingsForm
              initial={advanced}
              profile={profile}
              locked={locked}
              onSaved={(normalized) => {
                setAdvanced(normalized);
                onAdvancedSaved(normalized);
              }}
            />
          )}
        </div>
      )}
    </Modal>
  );
}
