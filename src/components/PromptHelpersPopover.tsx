import { useEffect, useId, useMemo, useRef, useState } from "react";

import {
  promptHasPhrase,
  promptPhraseGroupsForMode,
  promptStartersForMode,
  togglePromptPhrase,
  uniqueRecentPrompts,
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
  recentPrompts: readonly string[];
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<HelperTabId>("details");
  const [previousPrompt, setPreviousPrompt] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const tabRefs = useRef<Partial<Record<HelperTabId, HTMLButtonElement | null>>>(
    {},
  );
  const baseId = useId();

  const dedupedRecent = useMemo(
    () => uniqueRecentPrompts(recentPrompts, 10),
    [recentPrompts],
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
    if (focus) {
      tabRefs.current[next]?.focus();
    }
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
        className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50 ${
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

      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label="Prompt helpers"
          className="absolute bottom-full left-0 z-40 mb-3 w-[min(24rem,calc(100vw-2rem))] rounded-3xl border border-slate-200 bg-raised p-4 shadow-[0_20px_50px_-20px_rgba(65,50,30,0.4)]"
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

          <div
            role="tablist"
            aria-label="Prompt helper categories"
            className="mt-3 flex gap-4 overflow-x-auto border-b border-slate-200/80"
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
                      ? "text-amber-900"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  {tab.label}
                  {selected && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 border-b-2 border-amber-700"
                    />
                  )}
                </button>
              );
            })}
          </div>

          {previousPrompt !== null && (
            <div className="mt-2.5 flex items-center justify-between gap-2 rounded-2xl border border-amber-200/80 bg-amber-50/80 px-3 py-1.5 text-xs text-amber-950">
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
            className="mt-3 max-h-72 space-y-3 overflow-y-auto pr-1"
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
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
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
            className="mt-3 max-h-72 space-y-2 overflow-y-auto pr-1"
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
              className="mt-3 max-h-72 space-y-1.5 overflow-y-auto pr-1"
            >
              {dedupedRecent.map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => applyStarter(item)}
                  className="block w-full rounded-2xl border border-slate-200/80 bg-white/70 px-3 py-2 text-left text-xs leading-4 text-slate-700 transition-colors hover:border-amber-400/80 hover:bg-white hover:text-slate-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                >
                  <span className="line-clamp-2">{item}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
