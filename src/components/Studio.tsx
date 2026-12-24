import { useCallback, useEffect, useState } from "react";

import {
  DEFAULT_IDLE_UNLOAD_MINUTES,
  getIdleUnloadMinutes,
} from "../lib/generation";

import { useHardwareProbe } from "../hooks/useHardwareProbe";
import { useStudioWorkspace } from "../hooks/useStudioWorkspace";
import type { HardwareProfile, HardwareReport } from "../lib/hardware";
import type {
  Generation,
  WorkspaceInfo,
  WorkspaceSnapshot,
} from "../lib/workspace";
import { BrushEditModal } from "./BrushEditModal";
import { BucketBar } from "./BucketBar";
import { Gallery } from "./Gallery";
import { GenerationResultDialog } from "./GenerationResultDialog";
import { InlineError } from "./InlineError";
import { Lightbox } from "./Lightbox";
import { Modal } from "./Modal";
import { NewBinDialog } from "./NewBinDialog";
import { HardwareRequirementsList } from "./onboarding/HardwareStep";
import { PromptBar } from "./PromptBar";
import { SettingsModal } from "./SettingsModal";
import { StudioHeader } from "./StudioHeader";
import { StudioShell } from "./StudioShell";
import { CARD, STEP_DESCRIPTION, STEP_TITLE } from "../lib/ui";

export function Studio({
  workspace,
  modelsPath,
  onSetupChanged,
}: {
  workspace: WorkspaceInfo;
  modelsPath: string;
  onSetupChanged: (snapshot: WorkspaceSnapshot) => void;
}) {
  const hardware = useHardwareProbe();

  if (hardware.state.status === "checking") {
    return (
      <StudioShell>
        <div className="flex flex-1 items-center py-8">
          <section className={CARD}>
            <div className="mt-5 flex items-start gap-4" role="status">
              <span
                aria-hidden="true"
                className="mt-1 size-7 shrink-0 animate-spin rounded-full border-2 border-slate-200 border-t-amber-700 motion-reduce:animate-none"
              />
              <div>
                <h1 className={STEP_TITLE}>Checking your GPU.</h1>
                <p className={STEP_DESCRIPTION}>
                  Making sure the studio is set up for this computer.
                </p>
              </div>
            </div>
          </section>
        </div>
      </StudioShell>
    );
  }

  if (hardware.state.status === "failed") {
    return (
      <StudioShell>
        <div className="flex flex-1 items-center py-8">
          <section className={CARD}>
            <h1 className={STEP_TITLE}>We couldn&rsquo;t check your GPU.</h1>
            <InlineError
              failure={hardware.state.failure}
              onRetry={hardware.retry}
            />
          </section>
        </div>
      </StudioShell>
    );
  }

  const report = hardware.state.report;
  if (!report.supported || report.profile === null) {
    return (
      <StudioShell>
        <div className="flex flex-1 items-center py-8">
          <section className={CARD}>
            <h1 className={STEP_TITLE}>This PC isn&rsquo;t ready yet.</h1>
            <p className={STEP_DESCRIPTION}>
              {report.blocking?.message ??
                "Pebble needs a supported NVIDIA GPU with enough VRAM to run."}
            </p>
            <HardwareRequirementsList />
            <button
              type="button"
              onClick={hardware.retry}
              className="mt-6 inline-flex items-center justify-center rounded-full border border-slate-300 bg-white/70 px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              Check again
            </button>
          </section>
        </div>
      </StudioShell>
    );
  }

  return (
    <StudioWorkspace
      workspace={workspace}
      modelsPath={modelsPath}
      onSetupChanged={onSetupChanged}
      report={report}
      profile={report.profile}
    />
  );
}

function StudioWorkspace({
  workspace,
  modelsPath,
  onSetupChanged,
  report,
  profile,
}: {
  workspace: WorkspaceInfo;
  modelsPath: string;
  onSetupChanged: (snapshot: WorkspaceSnapshot) => void;
  report: HardwareReport;
  profile: HardwareProfile;
}) {
  const [orderedGenerations, setOrderedGenerations] = useState<Generation[]>(
    [],
  );
  const [idleUnloadMinutes, setIdleUnloadMinutes] = useState<number>(
    DEFAULT_IDLE_UNLOAD_MINUTES,
  );
  useEffect(() => {
    let alive = true;
    void getIdleUnloadMinutes()
      .then((value) => {
        if (alive) {
          setIdleUnloadMinutes(value);
        }
      })
      .catch(() => {
        // Leave the default shown if settings cannot be read.
      });
    return () => {
      alive = false;
    };
  }, []);
  const handleOrderedChange = useCallback((ordered: Generation[]) => {
    setOrderedGenerations(ordered);
  }, []);
  const {
    bins,
    activeBinId,
    binsFailure,
    refreshBins,
    generations,
    galleryStatus,
    galleryFailure,
    refreshGallery,
    galleryScroll,
    prompt,
    setPrompt,
    aspectRatio,
    setAspectRatio,
    isRgba,
    setIsRgba,
    seedInput,
    setSeedInput,
    variationCount,
    setVariationCount,
    batchProgress,
    references,
    referenceNotice,
    addReferences,
    removeReference,
    loras,
    setLoras,
    selectedGeneration,
    setSelectedGeneration,
    brushSource,
    setBrushSource,
    bucketsOpen,
    setBucketsOpen,
    promptBarOpen,
    setPromptBarOpen,
    promptFocusTick,
    lastGeneratedTick,
    settingsOpen,
    setSettingsOpen,
    newBinOpen,
    setNewBinOpen,
    confirmUnload,
    setConfirmUnload,
    generationResult,
    setGenerationResult,
    generation,
    engine,
    advanced,
    generating,
    endpointActive,
    referenceLimit,
    referenceLimitReached,
    brushDisabled,
    selectBin,
    binCreated,
    useGenerationAsReference,
    reusePrompt,
    reusePromptAndSeed,
    openGenerationById,
    openBrush,
    generateFromBrush,
    generateFromPrompt,
    generateAgain,
    stopGeneration,
    unloadNow,
    requestFreeVram,
    advancedSaved,
  } = useStudioWorkspace({ workspace, profile });

  const activeBinName =
    activeBinId === null
      ? null
      : (bins.find((bin) => bin.id === activeBinId)?.name ?? null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (document.querySelector("dialog[open]") !== null) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const inInput =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPromptBarOpen(true, true);
        return;
      }
      if (!inInput && event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        setPromptBarOpen(true, true);
        return;
      }
      if (event.key === "Escape" && !event.defaultPrevented && !generating) {
        if (document.querySelector(".popover-surface") !== null) {
          return;
        }
        if (bucketsOpen) {
          setBucketsOpen(false);
        } else if (promptBarOpen) {
          setPromptBarOpen(false);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [bucketsOpen, promptBarOpen, generating, setBucketsOpen, setPromptBarOpen]);

  const selectedIndex =
    selectedGeneration === null
      ? -1
      : orderedGenerations.findIndex(
          (entry) => entry.id === selectedGeneration.id,
        );
  const hasPrev = selectedIndex > 0;
  const hasNext =
    selectedIndex >= 0 && selectedIndex < orderedGenerations.length - 1;

  return (
    <div className="flex h-screen min-h-0 flex-col overflow-hidden bg-canvas text-slate-900">
      <StudioHeader
        binsLocked={generating}
        bucketsOpen={bucketsOpen}
        hasActiveBucket={activeBinId !== null}
        engineStatus={engine.status}
        engineBusy={engine.busy}
        externalEndpoint={endpointActive}
        idleUnloadMinutes={idleUnloadMinutes}
        onNewBin={() => setNewBinOpen(true)}
        onToggleBuckets={() => setBucketsOpen((current) => !current)}
        onFreeVram={requestFreeVram}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <BucketBar
        open={bucketsOpen}
        bins={bins}
        activeBinId={activeBinId}
        onSelectBin={selectBin}
        onChanged={refreshGallery}
      />

      <main
        ref={galleryScroll}
        className="min-h-0 flex-1 overflow-y-auto px-4 pb-7 pt-5 sm:px-6"
      >
        <div className="mx-auto flex min-h-full w-full max-w-6xl flex-col">
          {binsFailure !== null && (
            <InlineError
              failure={binsFailure}
              onRetry={() => void refreshBins()}
            />
          )}
          {engine.failure !== null && (
            <InlineError
              failure={engine.failure}
              onRetry={() => void engine.refresh()}
            />
          )}
          {advanced.failure !== null && (
            <InlineError
              failure={advanced.failure}
              onRetry={() => void advanced.refresh()}
            />
          )}
          <Gallery
            generations={generations}
            bins={bins}
            status={galleryStatus}
            failure={galleryFailure}
            workspacePath={workspace.path}
            onRetry={refreshGallery}
            onChanged={refreshGallery}
            onOpen={setSelectedGeneration}
            onReusePrompt={reusePrompt}
            onUseReference={useGenerationAsReference}
            onBrushEdit={openBrush}
            onShowAllImages={() => selectBin(null)}
            onOrderedChange={handleOrderedChange}
            actionsDisabled={generating}
            brushDisabled={brushDisabled}
            referenceLimitReached={referenceLimitReached}
            activeBinId={activeBinId}
            activeBinName={activeBinName}
            lastGeneratedTick={lastGeneratedTick}
          />
        </div>
      </main>

      <PromptBar
        open={promptBarOpen}
        onOpenChange={setPromptBarOpen}
        focusTick={promptFocusTick}
        activeBinName={activeBinName}
        prompt={prompt}
        onPromptChange={setPrompt}
        recentPrompts={generations.map((entry) => ({
          prompt: entry.prompt,
          createdAt: entry.createdAt,
        }))}
        references={references}
        maxReferences={referenceLimit}
        referenceNotice={referenceNotice}
        onAddReferences={(paths) => void addReferences(paths)}
        onRemoveReference={removeReference}
        loras={loras}
        onLorasChange={setLoras}
        lorasDisabled={endpointActive}
        aspectRatio={aspectRatio}
        onAspectRatioChange={setAspectRatio}
        isRgba={isRgba}
        onTransparentChange={setIsRgba}
        seedInput={seedInput}
        onSeedInputChange={setSeedInput}
        variationCount={variationCount}
        onVariationCountChange={setVariationCount}
        batchProgress={batchProgress}
        generationState={generation.state}
        canGenerate={prompt.trim().length > 0}
        onGenerate={() => void generateFromPrompt()}
        onStop={() => void stopGeneration()}
      />

      {selectedGeneration !== null && (
        <Lightbox
          generation={selectedGeneration}
          workspacePath={workspace.path}
          bins={bins}
          positionLabel={
            selectedIndex >= 0
              ? `${selectedIndex + 1} of ${orderedGenerations.length}`
              : null
          }
          onPrev={
            hasPrev
              ? () => {
                  const target = orderedGenerations[selectedIndex - 1];
                  if (target !== undefined) {
                    setSelectedGeneration(target);
                  }
                }
              : undefined
          }
          onNext={
            hasNext
              ? () => {
                  const target = orderedGenerations[selectedIndex + 1];
                  if (target !== undefined) {
                    setSelectedGeneration(target);
                  }
                }
              : undefined
          }
          onOpenParent={(parentId) => void openGenerationById(parentId)}
          actionsDisabled={generating}
          brushDisabled={brushDisabled}
          referenceLimitReached={referenceLimitReached}
          onClose={() => setSelectedGeneration(null)}
          onReusePrompt={reusePrompt}
          onReusePromptAndSeed={reusePromptAndSeed}
          onGenerateAgain={(target) => void generateAgain(target)}
          onUseReference={useGenerationAsReference}
          onBrushEdit={openBrush}
          onChanged={refreshGallery}
          onUpdated={setSelectedGeneration}
        />
      )}

      {brushSource !== null && (
        <BrushEditModal
          key={brushSource.id}
          source={brushSource}
          workspacePath={workspace.path}
          generationState={generation.state}
          generate={generateFromBrush}
          onStop={() => void generation.cancel()}
          onClose={() => {
            setBrushSource(null);
            generation.clearFailure();
          }}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          workspacePath={workspace.path}
          modelsPath={modelsPath}
          gpuName={report.gpu?.name ?? null}
          profile={profile}
          locked={generating}
          onClose={() => setSettingsOpen(false)}
          onBinsChanged={() => void refreshBins()}
          onAdvancedSaved={advancedSaved}
          onIdleUnloadMinutesChanged={setIdleUnloadMinutes}
          onSetupChanged={(snapshot) => {
            onSetupChanged(snapshot);
            if (snapshot.onboardingCompleted) {
              void engine.refresh();
            }
          }}
        />
      )}

      {newBinOpen && (
        <NewBinDialog
          onClose={() => setNewBinOpen(false)}
          onCreated={binCreated}
        />
      )}

      {confirmUnload && (
        <Modal
          title="Free VRAM now?"
          subtitle="Stopping the engine early releases its VRAM immediately."
          onClose={() => setConfirmUnload(false)}
          width="max-w-md"
        >
          <div className="p-5 sm:p-6">
            <p className="text-sm leading-6 text-slate-600">
              The engine is still working or starting. Stopping it now frees
              its VRAM immediately, and the current generation will stop.
              You can generate again afterward.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                autoFocus
                onClick={() => setConfirmUnload(false)}
                className="rounded-full border border-slate-300/80 bg-white/70 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
              >
                Keep generating
              </button>
              <button
                type="button"
                disabled={engine.busy}
                onClick={() => void unloadNow()}
                className="rounded-full bg-slate-900 px-4 py-2 text-xs font-medium text-slate-50 transition-colors hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-60"
              >
                Free VRAM
              </button>
            </div>
          </div>
        </Modal>
      )}

      {generationResult !== null && (
        <GenerationResultDialog
          result={generationResult}
          workspacePath={workspace.path}
          bins={bins}
          onViewImage={(target) => {
            setGenerationResult(null);
            setSelectedGeneration(target);
          }}
          onGenerateAgain={(target) => void generateAgain(target)}
          onUpdated={(updated) => {
            setGenerationResult((current) =>
              current !== null && current.kind === "success"
                ? { ...current, generation: updated }
                : current,
            );
          }}
          onChanged={refreshGallery}
          onClose={() => setGenerationResult(null)}
        />
      )}
    </div>
  );
}
