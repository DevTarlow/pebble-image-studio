import { useEffect, useId, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";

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
import {
  DEFAULT_IDLE_UNLOAD_MINUTES,
  getIdleUnloadMinutes,
  IDLE_UNLOAD_MINUTE_OPTIONS,
  setIdleUnloadMinutes,
} from "../lib/generation";
import {
  getMemoryStatus,
  openEngineLog,
  type HardwareProfile,
  type MemoryStatus,
} from "../lib/hardware";
import {
  clearClientPreferences,
  deleteBin,
  listBins,
  renameBin,
  resetApp,
  setModelDownloadSimulated,
  type Bin,
  type WorkspaceSnapshot,
} from "../lib/workspace";
import {
  applyThemePreference,
  loadThemePreference,
  type ThemePreference,
} from "../lib/theme";
import { APP_VERSION } from "../lib/ui";
import { InlineError } from "./InlineError";
import { Modal } from "./Modal";
import { ModelsSettings, WorkspaceSettings } from "./SettingsFolders";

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
                  className="surface-enter flex items-center gap-2"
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
                <div className="surface-enter">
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

function bytesToGiB(bytes: number): number {
  return Number((bytes / GIB_BYTES).toFixed(1));
}

function formatGiB(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function ThemeSelector() {
  const [preference, setPreference] = useState<ThemePreference>(() =>
    loadThemePreference(),
  );
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false,
  );

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  function selectTheme(next: ThemePreference) {
    setPreference(next);
    applyThemePreference(next);
  }

  const options: { id: ThemePreference; label: string }[] = [
    { id: "system", label: `System (${systemDark ? "Dark" : "Light"})` },
    { id: "light", label: "Light" },
    { id: "dark", label: "Dark" },
  ];

  return (
    <div className="mt-4">
      <p className="text-xs font-medium text-slate-500">Appearance</p>
      <div
        role="group"
        aria-label="Theme preference"
        className="mt-1.5 inline-flex flex-wrap items-center gap-1 rounded-full border border-slate-300/80 bg-white/70 p-0.5"
      >
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={preference === option.id}
            onClick={() => selectTheme(option.id)}
            className={`h-8 rounded-full px-3 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
              preference === option.id
                ? "bg-slate-900 text-slate-50"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function IdleUnloadSelector({
  onChanged,
}: {
  onChanged?: (minutes: number) => void;
}) {
  const [minutes, setMinutes] = useState<number>(DEFAULT_IDLE_UNLOAD_MINUTES);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<CommandFailure | null>(null);
  const savedTimer = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    void getIdleUnloadMinutes()
      .then((value) => {
        if (alive) {
          setMinutes(value);
        }
      })
      .catch(() => {
        // Leave the default shown if settings cannot be read.
      });
    return () => {
      alive = false;
      if (savedTimer.current !== null) {
        window.clearTimeout(savedTimer.current);
      }
    };
  }, []);

  async function handleChange(next: number) {
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const persisted = await setIdleUnloadMinutes(next);
      setMinutes(persisted);
      onChanged?.(persisted);
      setSaved(true);
      if (savedTimer.current !== null) {
        window.clearTimeout(savedTimer.current);
      }
      savedTimer.current = window.setTimeout(() => {
        setSaved(false);
        savedTimer.current = null;
      }, 2500);
    } catch (err: unknown) {
      setError(describeCommandFailure(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-4">
      <label className="block text-xs font-medium text-slate-500">
        Unload model after idle
        <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
          <select
            value={minutes}
            disabled={saving}
            onChange={(event) => void handleChange(Number(event.target.value))}
            className="h-9 rounded-full border border-slate-300/80 bg-white/70 px-3 text-xs font-medium text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
          >
            {IDLE_UNLOAD_MINUTE_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option === 1
                  ? "1 minute"
                  : option === DEFAULT_IDLE_UNLOAD_MINUTES
                    ? `${option} minutes (default)`
                    : `${option} minutes`}
              </option>
            ))}
          </select>
          {saved && (
            <span role="status" className="surface-enter text-xs font-medium text-emerald-700">
              Saved.
            </span>
          )}
        </div>
      </label>
      <p className="mt-1 text-xs leading-4 text-slate-400">
        Stops the engine and releases GPU memory after being idle.
      </p>
      {error !== null && <InlineError failure={error} />}
    </div>
  );
}

function LiveMemoryDiagnostics({
  gpuName,
  profileLabel,
}: {
  gpuName: string | null;
  profileLabel: string;
}) {
  const [memory, setMemory] = useState<MemoryStatus | null>(null);
  const [logError, setLogError] = useState<CommandFailure | null>(null);
  const [openingLog, setOpeningLog] = useState(false);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const copyTimer = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    void getMemoryStatus()
      .then((status) => {
        if (alive) {
          setMemory(status);
        }
      })
      .catch(() => {
        // Diagnostics are optional; leave empty if unavailable.
      });
    return () => {
      alive = false;
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current);
      }
    };
  }, []);

  async function handleOpenLog() {
    setOpeningLog(true);
    setLogError(null);
    try {
      await openEngineLog();
    } catch (error: unknown) {
      setLogError(describeCommandFailure(error));
    } finally {
      setOpeningLog(false);
    }
  }

  async function handleCopyDiagnostics() {
    const freeVram =
      memory?.freeVramBytes != null
        ? `${formatGiB(bytesToGiB(memory.freeVramBytes))} GB`
        : "Unavailable";
    const availRam =
      memory?.availableRamBytes != null
        ? `${formatGiB(bytesToGiB(memory.availableRamBytes))} GB`
        : "Unavailable";
    const lines = [
      `Pebble Image Studio v${APP_VERSION}`,
      `Platform: ${navigator.platform || "Unknown"}`,
      `GPU: ${gpuName ?? "None detected"}`,
      `Profile: ${profileLabel}`,
      `Free VRAM: ${freeVram}`,
      `Available RAM: ${availRam}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopiedDiag(true);
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current);
      }
      copyTimer.current = window.setTimeout(() => {
        setCopiedDiag(false);
        copyTimer.current = null;
      }, 2200);
    } catch {
      // Clipboard write unavailable; ignore quietly.
    }
  }

  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white/55 px-3.5 py-2.5">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 tabular-nums">
        <span>
          Free VRAM:{" "}
          <strong className="font-medium text-slate-800">
            {memory?.freeVramBytes != null
              ? `${formatGiB(bytesToGiB(memory.freeVramBytes))} GB`
              : "Unavailable"}
          </strong>
        </span>
        <span>
          Available RAM:{" "}
          <strong className="font-medium text-slate-800">
            {memory?.availableRamBytes != null
              ? `${formatGiB(bytesToGiB(memory.availableRamBytes))} GB`
              : "Unavailable"}
          </strong>
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handleCopyDiagnostics()}
          title="Copy hardware and memory summary for bug reports (no prompts or images)"
          className="btn-press inline-flex h-8 items-center justify-center rounded-full border border-slate-300/80 bg-white/80 px-3 text-xs font-medium text-slate-700 hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
        >
          {copiedDiag ? "Copied!" : "Copy diagnostics"}
        </button>
        <button
          type="button"
          disabled={openingLog}
          onClick={() => void handleOpenLog()}
          className="btn-press inline-flex h-8 items-center justify-center rounded-full border border-slate-300/80 bg-white/80 px-3 text-xs font-medium text-slate-700 hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
        >
          {openingLog ? "Opening…" : "Open engine log"}
        </button>
      </div>
      {logError !== null && (
        <div className="w-full">
          <InlineError failure={logError} />
        </div>
      )}
    </div>
  );
}

function AdvancedSettingsForm({
  initial,
  profile,
  locked,
  onSaved,
  onResetApp,
  onResetBusyChange,
}: {
  initial: AdvancedSettings;
  profile: HardwareProfile;
  locked: boolean;
  onSaved: (settings: AdvancedSettings) => void;
  onResetApp: (snapshot: WorkspaceSnapshot) => void;
  onResetBusyChange: (busy: boolean) => void;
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
  const [confirmResetApp, setConfirmResetApp] = useState(false);
  const [resettingApp, setResettingApp] = useState(false);
  const [resetFailure, setResetFailure] = useState<CommandFailure | null>(null);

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

  async function handleResetApp() {
    if (locked || saving || resettingApp) {
      return;
    }
    setResettingApp(true);
    setResetFailure(null);
    onResetBusyChange(true);
    try {
      const snapshot = await resetApp();
      clearClientPreferences();
      setModelDownloadSimulated(true);
      onResetApp(snapshot);
    } catch (error: unknown) {
      setResetFailure(describeCommandFailure(error));
    } finally {
      setResettingApp(false);
      onResetBusyChange(false);
    }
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
          <div className="surface-enter mt-3">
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
          <div className="surface-enter mt-3">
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

      <section className="border-t border-slate-200/70 pt-6">
        <h3 className="font-serif text-xl font-medium tracking-tight text-slate-950">
          Reset app
        </h3>
        <p className="mt-1 text-xs leading-5 text-slate-500">
          Returns Pebble to first-run onboarding as a new user for dev testing.
          Clears saved workspace selection, advanced overrides, idle timeout,
          and UI preferences. Your workspace images,{" "}
          <span className="font-mono">studio.db</span>, and downloaded model
          files stay untouched on disk, and onboarding simulates the model
          download step so you don&rsquo;t have to download them again.
        </p>
        {confirmResetApp ? (
          <div className="surface-enter mt-3 rounded-2xl border border-red-200/80 bg-red-50/70 p-3.5">
            <p className="text-xs font-medium text-red-950">
              Reset app settings and open onboarding?
            </p>
            <p className="mt-1 text-xs leading-5 text-red-900/80">
              No image or model files will be deleted. The models folder path is
              kept so simulated onboarding finishes against your existing pack.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                autoFocus
                disabled={resettingApp}
                onClick={() => {
                  setConfirmResetApp(false);
                  setResetFailure(null);
                }}
                className="h-8 rounded-full border border-slate-300/80 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={locked || saving || resettingApp}
                onClick={() => void handleResetApp()}
                className="h-8 rounded-full bg-red-700 px-3 text-xs font-medium text-white hover:bg-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50"
              >
                {resettingApp ? "Resetting…" : "Reset and start onboarding"}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-3">
            <button
              type="button"
              disabled={locked || saving || resettingApp}
              onClick={() => {
                setConfirmResetApp(true);
                setResetFailure(null);
              }}
              className="inline-flex h-9 items-center justify-center rounded-full border border-red-300/80 bg-white/80 px-3.5 text-xs font-medium text-red-700 transition-colors hover:border-red-400 hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Reset app…
            </button>
          </div>
        )}
        {resetFailure !== null && <InlineError failure={resetFailure} />}
      </section>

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
              className="surface-enter text-xs font-medium text-emerald-700"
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
  onIdleUnloadMinutesChanged,
  onSetupChanged,
}: {
  workspacePath: string;
  modelsPath: string;
  gpuName: string | null;
  profile: HardwareProfile;
  locked: boolean;
  onClose: () => void;
  onBinsChanged: () => void;
  onAdvancedSaved: (settings: AdvancedSettings) => void;
  onIdleUnloadMinutesChanged?: (minutes: number) => void;
  onSetupChanged: (snapshot: WorkspaceSnapshot) => void;
}) {
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [modelsBusy, setModelsBusy] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const settingsBusy = workspaceBusy || modelsBusy || resetBusy;
  const [tab, setTab] = useState<"general" | "advanced">("general");
  const [advancedRevealed, setAdvancedRevealed] = useState(false);
  const [versionClicks, setVersionClicks] = useState(0);
  const [advanced, setAdvanced] = useState<AdvancedSettings | null>(null);
  const [advancedFailure, setAdvancedFailure] = useState<CommandFailure | null>(
    null,
  );
  const [advancedLoading, setAdvancedLoading] = useState(true);
  const generalTabId = useId();
  const advancedTabId = useId();
  const tabAnchorName = `--settings-tab-${generalTabId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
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
  }, []);

  function handleTabKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!advancedRevealed || settingsBusy) {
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
      onRequestClose={() => !settingsBusy}
      width="max-w-2xl"
    >
      <div
        className="tab-list-anchored sticky top-0 z-10 flex items-center gap-1 border-b border-slate-200/70 bg-surface px-5 sm:px-6"
        role="tablist"
        aria-label="Settings sections"
        style={{ "--active-tab-anchor": tabAnchorName } as CSSProperties}
        onKeyDown={handleTabKeyDown}
      >
        <button
          ref={generalTabRef}
          id={generalTabId}
          type="button"
          role="tab"
          aria-selected={tab === "general"}
          tabIndex={tab === "general" ? 0 : -1}
          disabled={settingsBusy}
          onClick={() => setTab("general")}
          className={`relative px-3.5 py-3 text-xs font-medium text-slate-500 transition-colors hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50 aria-selected:text-slate-950 ${
            tab === "general" ? "tab-item-active" : ""
          }`}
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
            disabled={settingsBusy}
            onClick={() => setTab("advanced")}
            className={`surface-enter relative px-3.5 py-3 text-xs font-medium text-slate-500 transition-colors hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50 aria-selected:text-slate-950 ${
              tab === "advanced" ? "tab-item-active" : ""
            }`}
          >
            Advanced
          </button>
        )}
      </div>

      {tab === "general" && (
        <div
          key="general"
          role="tabpanel"
          aria-labelledby={generalTabId}
          className="surface-enter flex flex-col gap-7 p-5 sm:p-6"
        >
          <section>
            <h3 className="font-serif text-xl font-medium tracking-tight text-slate-950">
              Local studio
            </h3>
            <p className="mt-2 text-xs leading-5 text-slate-500">
              Choose which workspace is open and where Pebble keeps or installs
              its model pack. Old folders are left alone.
            </p>
            <div className="mt-4">
              <p className="text-xs font-medium text-slate-500">
                Hardware profile
              </p>
              <p className="mt-1 text-xs text-slate-600">
                {gpuName ?? "No supported GPU detected"} · {profile.label}
              </p>
              <LiveMemoryDiagnostics
                gpuName={gpuName}
                profileLabel={profile.label}
              />
              <ThemeSelector />
              <IdleUnloadSelector onChanged={onIdleUnloadMinutesChanged} />
            </div>
            <WorkspaceSettings
              workspacePath={workspacePath}
              locked={locked || modelsBusy}
              onSetupChanged={onSetupChanged}
              onBusyChange={setWorkspaceBusy}
            />
            <ModelsSettings
              key={modelsPath}
              modelsPath={modelsPath}
              locked={locked || workspaceBusy}
              onSetupChanged={onSetupChanged}
              onBusyChange={setModelsBusy}
            />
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
              <span className="surface-enter text-xs text-slate-400">
                Keep clicking…
              </span>
            )}
          </div>
        </div>
      )}

      {tab === "advanced" && advancedRevealed && (
        <div key="advanced" role="tabpanel" aria-labelledby={advancedTabId} className="surface-enter">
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
              onResetApp={(snapshot) => {
                onSetupChanged(snapshot);
              }}
              onResetBusyChange={setResetBusy}
            />
          )}
        </div>
      )}
    </Modal>
  );
}
