import { useEffect, useRef, useState } from "react";

import { useEngineStatus } from "../hooks/useEngineStatus";
import { useAdvancedSettings } from "../hooks/useAdvancedSettings";
import { useHardwareProbe } from "../hooks/useHardwareProbe";
import { useImageGeneration } from "../hooks/useImageGeneration";
import { useQualityModel } from "../hooks/useQualityModel";
import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import type { GenerateImageInput } from "../lib/generation";
import type { HardwareReport, TierPolicy } from "../lib/hardware";
import {
  UNLOCKED_REFERENCE_LIMIT,
  type AdvancedSettings,
} from "../lib/advanced";
import {
  aspectRatioById,
  aspectRatioForSize,
  isSupportedImagePath,
  joinPath,
  type AspectRatioId,
  type LoraAttachment,
} from "../lib/studio";
import {
  allowMediaFiles,
  listBins,
  listGenerations,
  type Bin,
  type Generation,
  type GenerationMode,
  type WorkspaceInfo,
} from "../lib/workspace";
import { BrushEditModal } from "./BrushEditModal";
import { Gallery } from "./Gallery";
import { InlineError } from "./InlineError";
import { Lightbox } from "./Lightbox";
import { Modal } from "./Modal";
import { NewBinDialog } from "./NewBinDialog";
import { PromptBar } from "./PromptBar";
import { SettingsModal } from "./SettingsModal";
import { StudioHeader } from "./StudioHeader";
import { StudioShell } from "./StudioShell";
import { CARD, EYEBROW, STEP_DESCRIPTION, STEP_TITLE } from "../lib/ui";

export function Studio({
  workspace,
  modelsPath,
}: {
  workspace: WorkspaceInfo;
  modelsPath: string;
}) {
  const hardware = useHardwareProbe();

  if (hardware.state.status === "checking") {
    return (
      <StudioShell>
        <div className="flex flex-1 items-center py-8">
          <section className={CARD}>
            <p className={EYEBROW}>Opening studio</p>
            <div className="mt-5 flex items-start gap-4" role="status">
              <span
                aria-hidden="true"
                className="mt-1 size-7 shrink-0 animate-spin rounded-full border-2 border-stone-200 border-t-amber-700 motion-reduce:animate-none"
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
            <p className={EYEBROW}>Opening studio</p>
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
  if (!report.supported || report.tier === null) {
    return (
      <StudioShell>
        <div className="flex flex-1 items-center py-8">
          <section className={CARD}>
            <p className={EYEBROW}>Hardware check</p>
            <h1 className={STEP_TITLE}>This PC isn&rsquo;t ready yet.</h1>
            <p className={STEP_DESCRIPTION}>
              {report.blocking?.message ??
                "Pebble needs a supported NVIDIA GPU with enough VRAM to run."}
            </p>
            <button
              type="button"
              onClick={hardware.retry}
              className="mt-5 inline-flex items-center justify-center rounded-full border border-stone-300 bg-white/70 px-4 py-2 text-sm font-medium text-stone-700 transition-colors hover:border-stone-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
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
      report={report}
      tier={report.tier}
    />
  );
}

function StudioWorkspace({
  workspace,
  modelsPath,
  report,
  tier,
}: {
  workspace: WorkspaceInfo;
  modelsPath: string;
  report: HardwareReport;
  tier: TierPolicy;
}) {
  const [bins, setBins] = useState<Bin[]>([]);
  const [activeBinId, setActiveBinId] = useState<number | null>(null);
  const [binsFailure, setBinsFailure] = useState<CommandFailure | null>(null);
  const [generations, setGenerations] = useState<Generation[]>([]);
  const [galleryStatus, setGalleryStatus] = useState<
    "loading" | "ready" | "failed"
  >("loading");
  const [galleryFailure, setGalleryFailure] = useState<CommandFailure | null>(
    null,
  );
  const [galleryVersion, setGalleryVersion] = useState(0);
  const previousBin = useRef<number | null>(null);
  const galleryScroll = useRef<HTMLElement>(null);

  const [prompt, setPrompt] = useState("");
  const [mode, setMode] = useState<GenerationMode>("turbo");
  const [aspectRatio, setAspectRatio] = useState<AspectRatioId>("1:1");
  const [isRgba, setIsRgba] = useState(false);
  const [references, setReferences] = useState<string[]>([]);
  const [referenceNotice, setReferenceNotice] = useState<string | null>(null);
  const [loras, setLoras] = useState<LoraAttachment[]>([]);

  const [selectedGeneration, setSelectedGeneration] =
    useState<Generation | null>(null);
  const [brushSource, setBrushSource] = useState<Generation | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newBinOpen, setNewBinOpen] = useState(false);
  const [confirmUnload, setConfirmUnload] = useState(false);

  const generation = useImageGeneration();
  const quality = useQualityModel();
  const engine = useEngineStatus();
  const advanced = useAdvancedSettings();
  const generating = generation.state.status === "generating";
  const endpointActive = advanced.settings.endpointUrl !== null;
  const qualityManaged = !endpointActive;
  const referenceLimit = advanced.settings.unlockTenReferences
    ? UNLOCKED_REFERENCE_LIMIT
    : tier.maxReferences;

  const qualityPending =
    qualityManaged && mode === "quality" && quality.state.status !== "ready";
  const referenceLimitReached = references.length >= referenceLimit;
  const brushDisabled = generating || qualityPending;

  useEffect(() => {
    if (!generating) {
      return;
    }
    void engine.refresh();
    const timeout = window.setTimeout(() => {
      void engine.refresh();
    }, 1200);
    return () => window.clearTimeout(timeout);
  }, [generating, engine.refresh]);

  useEffect(() => {
    if (
      qualityManaged &&
      mode === "quality" &&
      quality.state.status === "idle"
    ) {
      void quality.ensure();
    }
  }, [qualityManaged, mode, quality.state.status]);

  async function refreshBins() {
    try {
      const next = await listBins();
      setBins(next);
      setBinsFailure(null);
      setActiveBinId((current) =>
        current !== null && !next.some((bin) => bin.id === current)
          ? null
          : current,
      );
    } catch (error: unknown) {
      setBinsFailure(describeCommandFailure(error));
    }
  }

  useEffect(() => {
    let alive = true;
    listBins()
      .then((next) => {
        if (alive) {
          setBins(next);
          setBinsFailure(null);
        }
      })
      .catch((error: unknown) => {
        if (alive) {
          setBinsFailure(describeCommandFailure(error));
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    if (previousBin.current !== activeBinId) {
      previousBin.current = activeBinId;
      setGenerations([]);
    }
    setGalleryStatus("loading");
    setGalleryFailure(null);
    listGenerations(activeBinId === null ? {} : { binId: activeBinId })
      .then((next) => {
        if (alive) {
          setGenerations(next);
          setGalleryStatus("ready");
        }
      })
      .catch((error: unknown) => {
        if (alive) {
          setGalleryStatus("failed");
          setGalleryFailure(describeCommandFailure(error));
        }
      });
    return () => {
      alive = false;
    };
  }, [activeBinId, galleryVersion]);

  function refreshGallery() {
    setGalleryVersion((current) => current + 1);
  }

  function selectMode(next: GenerationMode) {
    if (generating) {
      return;
    }
    if (mode !== next) {
      generation.clearFailure();
    }
    setMode(next);
    if (
      next === "quality" &&
      qualityManaged &&
      quality.state.status !== "ready"
    ) {
      void quality.ensure();
    }
  }

  function selectBin(binId: number | null) {
    if (!generating) {
      setActiveBinId(binId);
    }
  }

  function binCreated(bin: Bin) {
    setBins((current) => [
      ...current.filter((existing) => existing.id !== bin.id),
      bin,
    ]);
    setActiveBinId(bin.id);
    setNewBinOpen(false);
  }

  async function addReferences(paths: string[]) {
    if (generating) {
      return;
    }
    setReferenceNotice(null);
    const current = new Set(references);
    const unique = paths.filter(
      (path) => isSupportedImagePath(path) && !current.has(path),
    );
    if (unique.length === 0) {
      return;
    }

    const remaining = Math.max(0, referenceLimit - references.length);
    if (remaining === 0) {
      setReferenceNotice(
        `This setup supports up to ${referenceLimit} reference images. Remove one to add another.`,
      );
      return;
    }

    const accepted = unique.slice(0, remaining);
    try {
      await allowMediaFiles(accepted);
    } catch (error: unknown) {
      const failure = describeCommandFailure(error);
      setReferenceNotice(
        [failure.message, failure.hint].filter(Boolean).join(" "),
      );
      return;
    }

    setReferences((existing) => {
      const next = [...existing];
      for (const path of accepted) {
        if (
          !next.includes(path) &&
          next.length < referenceLimit
        ) {
          next.push(path);
        }
      }
      return next;
    });
    if (accepted.length < unique.length) {
      setReferenceNotice(
        `Only ${accepted.length} of ${unique.length} images fit. This setup supports up to ${referenceLimit} reference images.`,
      );
    }
  }

  function removeReference(path: string) {
    setReferences((current) => current.filter((entry) => entry !== path));
    setReferenceNotice(null);
  }

  function useGenerationAsReference(target: Generation) {
    if (referenceLimitReached) {
      return;
    }
    setSelectedGeneration(null);
    void addReferences([joinPath(workspace.path, target.filename)]);
  }

  function reusePrompt(target: Generation) {
    if (generating) {
      return;
    }
    const ratio = aspectRatioForSize(target.width, target.height);
    if (ratio !== null) {
      setAspectRatio(ratio);
    }
    setPrompt(target.prompt);
    setIsRgba(target.isRgba);
    setSelectedGeneration(null);
    generation.clearFailure();
    selectMode(target.mode);
  }

  function openBrush(target: Generation) {
    if (brushDisabled) {
      return;
    }
    generation.clearFailure();
    setSelectedGeneration(null);
    setBrushSource(target);
  }

  function showResult(result: Generation) {
    if (activeBinId === null || result.binId === activeBinId) {
      setGenerations((current) => [
        result,
        ...current.filter((entry) => entry.id !== result.id),
      ]);
      setGalleryStatus("ready");
      setGalleryFailure(null);
      window.requestAnimationFrame(() => {
        galleryScroll.current?.scrollTo({ top: 0, behavior: "smooth" });
      });
    } else {
      refreshGallery();
    }
    void engine.refresh();
  }

  async function generateFromPrompt() {
    if (
      generating ||
      prompt.trim().length === 0 ||
      qualityPending
    ) {
      return;
    }
    const dimensions = aspectRatioById(aspectRatio);
    const input: GenerateImageInput = {
      prompt: prompt.trim(),
      mode,
      width: dimensions.width,
      height: dimensions.height,
      isRgba,
      binId: activeBinId,
      referencePaths: references,
      loras,
    };
    const result = await generation.generate(input);
    if (result !== null) {
      showResult(result);
    }
  }

  async function unloadNow() {
    setConfirmUnload(false);
    await engine.freeVram();
  }

  function requestFreeVram() {
    if (endpointActive) {
      return;
    }
    if (engine.busy || engine.status?.running !== true) {
      return;
    }
    if (
      generating ||
      engine.status.starting ||
      engine.status.generating
    ) {
      setConfirmUnload(true);
    } else {
      void unloadNow();
    }
  }

  function advancedSaved(next: AdvancedSettings) {
    advanced.apply(next);
    const nextLimit = next.unlockTenReferences
      ? UNLOCKED_REFERENCE_LIMIT
      : tier.maxReferences;
    if (references.length > nextLimit) {
      setReferences(references.slice(0, nextLimit));
      setReferenceNotice(
        `The reference limit is now ${nextLimit}. Extra references were removed.`,
      );
    } else {
      setReferenceNotice(null);
    }
    if (next.endpointUrl !== null && loras.length > 0) {
      setLoras([]);
    }
    void engine.refresh();
  }

  return (
    <div className="flex h-screen min-h-0 flex-col overflow-hidden bg-[#f6f1e7] text-stone-900">
      <StudioHeader
        bins={bins}
        activeBinId={activeBinId}
        binsLocked={generating}
        engineStatus={engine.status}
        engineBusy={engine.busy}
        externalEndpoint={endpointActive}
        onSelectBin={selectBin}
        onNewBin={() => setNewBinOpen(true)}
        onFreeVram={requestFreeVram}
        onOpenSettings={() => setSettingsOpen(true)}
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
            status={galleryStatus}
            failure={galleryFailure}
            workspacePath={workspace.path}
            onRetry={refreshGallery}
            onOpen={setSelectedGeneration}
            onReusePrompt={reusePrompt}
            onUseReference={useGenerationAsReference}
            onBrushEdit={openBrush}
            actionsDisabled={generating}
            brushDisabled={brushDisabled}
            referenceLimitReached={referenceLimitReached}
            activeBinName={
              activeBinId === null
                ? null
                : (bins.find((bin) => bin.id === activeBinId)?.name ?? null)
            }
          />
        </div>
      </main>

      <PromptBar
        prompt={prompt}
        onPromptChange={setPrompt}
        references={references}
        maxReferences={referenceLimit}
        referenceNotice={referenceNotice}
        onAddReferences={(paths) => void addReferences(paths)}
        onRemoveReference={removeReference}
        loras={loras}
        onLorasChange={setLoras}
        lorasDisabled={endpointActive}
        mode={mode}
        onModeChange={selectMode}
        qualityState={quality.state}
        qualityManaged={qualityManaged}
        onRetryQuality={() => void quality.ensure()}
        aspectRatio={aspectRatio}
        onAspectRatioChange={setAspectRatio}
        isRgba={isRgba}
        onTransparentChange={setIsRgba}
        generationState={generation.state}
        canGenerate={prompt.trim().length > 0}
        onGenerate={() => void generateFromPrompt()}
      />

      {selectedGeneration !== null && (
        <Lightbox
          key={selectedGeneration.id}
          generation={selectedGeneration}
          workspacePath={workspace.path}
          bins={bins}
          actionsDisabled={generating}
          brushDisabled={brushDisabled}
          referenceLimitReached={referenceLimitReached}
          onClose={() => setSelectedGeneration(null)}
          onReusePrompt={reusePrompt}
          onUseReference={useGenerationAsReference}
          onBrushEdit={openBrush}
          onChanged={refreshGallery}
        />
      )}

      {brushSource !== null && (
        <BrushEditModal
          key={brushSource.id}
          source={brushSource}
          workspacePath={workspace.path}
          mode={mode}
          generationState={generation.state}
          generate={generation.generate}
          onClose={() => {
            setBrushSource(null);
            generation.clearFailure();
          }}
          onGenerated={(result) => {
            setBrushSource(null);
            showResult(result);
          }}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          workspacePath={workspace.path}
          modelsPath={modelsPath}
          gpuName={report.gpu?.name ?? null}
          tier={tier}
          locked={generating}
          onClose={() => setSettingsOpen(false)}
          onBinsChanged={() => void refreshBins()}
          onAdvancedSaved={advancedSaved}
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
            <p className="text-sm leading-6 text-stone-600">
              The engine is still working or starting. Stopping it now frees
              its VRAM immediately, but any image being generated will fail.
              You can generate again afterward.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmUnload(false)}
                className="rounded-full border border-stone-300/80 bg-white/70 px-4 py-2 text-xs font-medium text-stone-700 transition-colors hover:border-stone-400 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
              >
                Keep generating
              </button>
              <button
                type="button"
                disabled={engine.busy}
                onClick={() => void unloadNow()}
                className="rounded-full bg-stone-900 px-4 py-2 text-xs font-medium text-stone-50 transition-colors hover:bg-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-60"
              >
                Free VRAM
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
