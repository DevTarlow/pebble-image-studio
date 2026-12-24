import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";

import { usePresence } from "../hooks/usePresence";

import {
  loadPromptHistoryPrefs,
  promptHasPhrase,
  promptHistoryKey,
  promptPhraseGroupsForMode,
  promptStartersForMode,
  savePromptHistoryPrefs,
  togglePromptPhrase,
  visibleRecentPrompts,
  type PromptHistoryPrefs,
  type RecentPromptEntry,
} from "../lib/promptHelpers";

type HelperTabId = "details" | "starters" | "recent";

export function PromptHelpersPopover({
  prompt,
  onPromptChange,
  hasReference,
  isRgba,
  recentPrompts,
  disabled,
}: {
  prompt: string;
  onPromptChange: (value: string) => void;
  hasReference: boolean;
  isRgba: boolean;
  recentPrompts: readonly RecentPromptEntry[];
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<HelperTabId>("details");
  const [previousPrompt, setPreviousPrompt] = useState<string | null>(null);
  const [historyPrefs, setHistoryPrefs] = useState<PromptHistoryPrefs>(() =>
    loadPromptHistoryPrefs(),
  );
  const [confirmClearRecent, setConfirmClearRecent] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const tabRefs = useRef<Partial<Record<HelperTabId, HTMLButtonElement | null>>>(
    {},
  );
  const panelPresence = usePresence<HTMLDivElement>(open, 220);
  const baseId = useId();
  const tabAnchorName = `--helpers-tab-${baseId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const dedupedRecent = useMemo(
    () => visibleRecentPrompts(recentPrompts, historyPrefs, 10),
    [recentPrompts, historyPrefs],
  );
  const phraseGroups = useMemo(
    () => promptPhraseGroupsForMode({ hasReference, isRgba }),
    [hasReference, isRgba],
  );
  const starters = useMemo(
    () => promptStartersForMode({ hasReference, isRgba }),
    [hasReference, isRgba],
  );

  const tabs: { id: HelperTabId; label: string }[] = useMemo(() => {
    const list: { id: HelperTabId; label: string }[] = [
      { id: "details", label: "Details" },
      { id: "starters", label: "Starters" },
    ];
    if (dedupedRecent.length > 0) {
      list.push({ id: "recent", label: "Recent" });
    }
    return list;
  }, [dedupedRecent.length]);

  useEffect(() => {
    if (disabled) {
      setOpen(false);
    }
  }, [disabled]);

  useEffect(() => {
    if (activeTab === "recent" && dedupedRecent.length === 0) {
      setActiveTab("details");
    }
  }, [activeTab, dedupedRecent.length]);

  useEffect(() => {
    if (!open) {
      setPreviousPrompt(null);
      setConfirmClearRecent(false);
      return;
    }

    function onPointerDown(event: PointerEvent) {
      if (
        containerRef.current !== null &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  function selectTab(next: HelperTabId, focus = false) {
    setActiveTab(next);
    setConfirmClearRecent(false);
    if (focus) {
      tabRefs.current[next]?.focus();
    }
  }

  function dismissRecent(item: string) {
    const key = promptHistoryKey(item);
    const matchingTimestamps = recentPrompts
      .filter((entry) => promptHistoryKey(entry.prompt) === key)
      .map((entry) => Date.parse(entry.createdAt))
      .filter((value) => Number.isFinite(value));
    const latest =
      matchingTimestamps.length > 0
        ? Math.max(...matchingTimestamps, Date.now())
        : Date.now();
    const next: PromptHistoryPrefs = {
      clearedAt: historyPrefs.clearedAt,
      dismissed: {
        ...historyPrefs.dismissed,
        [key]: latest,
      },
    };
    setHistoryPrefs(next);
    savePromptHistoryPrefs(next);
  }

  function clearAllRecent() {
    const latestTimestamp = recentPrompts.reduce((max, entry) => {
      const parsed = Date.parse(entry.createdAt);
      return Number.isFinite(parsed) && parsed > max ? parsed : max;
    }, Date.now());
    const next: PromptHistoryPrefs = {
      clearedAt: latestTimestamp,
      dismissed: {},
    };
    setHistoryPrefs(next);
    savePromptHistoryPrefs(next);
    setConfirmClearRecent(false);
  }

  function handleTabKeyDown(
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    let targetIndex: number | null = null;
    if (event.key === "ArrowRight") {
      targetIndex = (index + 1) % tabs.length;
    } else if (event.key === "ArrowLeft") {
      targetIndex = (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === "Home") {
      targetIndex = 0;
    } else if (event.key === "End") {
      targetIndex = tabs.length - 1;
    }

    if (targetIndex !== null) {
      event.preventDefault();
      const target = tabs[targetIndex];
      if (target !== undefined) {
        selectTab(target.id, true);
      }
    }
  }

  function applyStarter(text: string) {
    if (prompt.trim().length > 0 && prompt.trim() !== text.trim()) {
      setPreviousPrompt(prompt);
    } else {
      setPreviousPrompt(null);
    }
    onPromptChange(text);
  }

  function undoReplace() {
    if (previousPrompt !== null) {
      onPromptChange(previousPrompt);
      setPreviousPrompt(null);
    }
  }

  const panelId = `${baseId}-panel`;
  const modeHint = hasReference
    ? "Editing tips for your reference image."
    : isRgba
      ? "Plain descriptions work best for cutouts."
      : "Simple natural descriptions work best.";

  return (
    <div className="relative" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((current) => !current)}
        title="Insert natural-language prompt details, starters, or recent prompts"
        className={`btn-press inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50 ${
          open
            ? "border-amber-400/80 bg-amber-50 text-amber-950"
            : "border-slate-300/80 bg-white/70 text-slate-600 hover:border-slate-400 hover:text-slate-900"
        }`}
      >
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="size-3.5"
        >
          <path d="M2.5 4h11M2.5 8h7.5M2.5 12h5" />
          <path d="M12 9.5v4M10 11.5h4" />
        </svg>
        Helpers
      </button>

      {panelPresence.mounted && (
        <div
          ref={panelPresence.ref}
          id={panelId}
          role="dialog"
          aria-label="Prompt helpers"
          data-closing={panelPresence.closing ? "" : undefined}
          className="popover-surface absolute bottom-full left-0 z-40 mb-3 w-[min(24rem,calc(100vw-2rem))] rounded-3xl border border-slate-200 bg-raised p-4 shadow-[0_20px_50px_-20px_rgba(65,50,30,0.4)]"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-slate-900">
                Prompt helpers
              </p>
              <p className="mt-0.5 text-[13px] leading-4 text-slate-500">
                {modeHint}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
              className="rounded-full px-2 py-1 text-[13px] font-medium text-slate-500 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              Done
            </button>
          </div>

          <div className="mt-3 flex items-center gap-2 border-b border-slate-200/80">
            <div
              role="tablist"
              aria-label="Prompt helper categories"
              style={{ "--active-tab-anchor": tabAnchorName } as CSSProperties}
              className="tab-list-anchored flex min-w-0 flex-1 gap-4 overflow-x-auto"
            >
              {tabs.map((tab, index) => {
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    ref={(node) => {
                      tabRefs.current[tab.id] = node;
                    }}
                    id={`${baseId}-tab-${tab.id}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => selectTab(tab.id)}
                    onKeyDown={(event) => handleTabKeyDown(event, index)}
                    className={`relative shrink-0 whitespace-nowrap pb-2 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
                      selected
                        ? "tab-item-active text-amber-900"
                        : "text-slate-500 hover:text-slate-900"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
            {activeTab === "recent" && dedupedRecent.length > 0 && (
              <button
                type="button"
                onClick={() => setConfirmClearRecent((current) => !current)}
                className="mb-1.5 shrink-0 rounded-full px-2 py-0.5 text-xs font-medium text-red-600 transition-colors hover:bg-red-50 hover:text-red-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
              >
                Clear
              </button>
            )}
          </div>

          {previousPrompt !== null && (
            <div className="surface-enter mt-2.5 flex items-center justify-between gap-2 rounded-2xl border border-amber-200/80 bg-amber-50/80 px-3 py-1.5 text-xs text-amber-950">
              <span>Replaced your previous prompt.</span>
              <button
                type="button"
                onClick={undoReplace}
                className="shrink-0 font-medium text-amber-800 underline underline-offset-2 hover:text-amber-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
              >
                Undo
              </button>
            </div>
          )}

          <div
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-details`}
            hidden={activeTab !== "details"}
            className="surface-enter mt-3 max-h-72 space-y-3 overflow-y-auto pr-1"
          >
            {phraseGroups.map((group) => (
              <div key={group.id}>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  {group.label}
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {group.phrases.map((phrase) => {
                    const active = promptHasPhrase(prompt, phrase.text);
                    return (
                      <button
                        key={phrase.id}
                        type="button"
                        aria-pressed={active}
                        title={
                          active
                            ? `Remove "${phrase.text}"`
                            : `Add "${phrase.text}"`
                        }
                        onClick={() => {
                          setPreviousPrompt(null);
                          onPromptChange(
                            togglePromptPhrase(prompt, phrase.text),
                          );
                        }}
                        className={`btn-press inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
                          active
                            ? "border-amber-400/90 bg-amber-50 text-amber-950"
                            : "border-slate-200/90 bg-white/80 text-slate-700 hover:border-amber-400 hover:bg-white hover:text-slate-950"
                        }`}
                      >
                        {active && (
                          <svg
                            viewBox="0 0 12 12"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.75"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                            className="size-3 text-amber-700"
                          >
                            <path d="M2.5 6.2L5 8.7l4.5-5.2" />
                          </svg>
                        )}
                        {phrase.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-starters`}
            hidden={activeTab !== "starters"}
            className="surface-enter mt-3 max-h-72 space-y-2 overflow-y-auto pr-1"
          >
            {starters.map((starter) => (
              <button
                key={starter.id}
                type="button"
                onClick={() => applyStarter(starter.text)}
                className="block w-full rounded-2xl border border-slate-200/80 bg-white/70 p-2.5 text-left transition-colors hover:border-amber-400/80 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900">
                    {starter.label}
                  </span>
                  <span className="text-[11px] text-slate-500">
                    {starter.description}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-xs leading-4 text-slate-600">
                  {starter.text}
                </p>
              </button>
            ))}
          </div>

          {dedupedRecent.length > 0 && (
            <div
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-recent`}
              hidden={activeTab !== "recent"}
              className="surface-enter mt-3 max-h-72 space-y-2 overflow-y-auto pr-1.5 pt-1"
            >
              {confirmClearRecent && (
                <div className="surface-enter rounded-2xl border border-red-200/80 bg-red-50/80 p-3">
                  <p className="text-xs font-medium text-red-900">
                    Clear all recent prompts?
                  </p>
                  <p className="mt-0.5 text-[11px] leading-4 text-red-800/80">
                    This clears your recent history list. Your gallery images stay safe.
                  </p>
                  <div className="mt-2.5 flex justify-end gap-2">
                    <button
                      type="button"
                      autoFocus
                      onClick={() => setConfirmClearRecent(false)}
                      className="rounded-full border border-slate-300/80 bg-white/80 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={clearAllRecent}
                      className="rounded-full bg-red-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                    >
                      Clear all
                    </button>
                  </div>
                </div>
              )}
              {dedupedRecent.map((item) => {
                const snippet = item.length > 40 ? `${item.slice(0, 40)}…` : item;
                return (
                  <div key={item} className="group relative pr-1.5 pt-1.5">
                    <button
                      type="button"
                      onClick={() => applyStarter(item)}
                      className="block w-full rounded-2xl border border-slate-200/80 bg-white/70 px-3 py-2 text-left text-xs leading-4 text-slate-700 transition-colors hover:border-amber-400/80 hover:bg-white hover:text-slate-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                    >
                      <span className="line-clamp-2">{item}</span>
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        dismissRecent(item);
                      }}
                      aria-label={`Remove "${snippet}" from recent prompts`}
                      title="Remove from recent history"
                      className="absolute right-0 top-0 flex size-5 items-center justify-center rounded-full bg-red-600 text-white shadow-sm opacity-0 transition-opacity hover:bg-red-700 focus:outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-red-500 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
                    >
                      <svg
                        viewBox="0 0 12 12"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        aria-hidden="true"
                        className="size-2.5"
                      >
                        <path d="M3 3l6 6M9 3l-6 6" />
                      </svg>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
