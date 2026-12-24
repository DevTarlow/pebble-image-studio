import { useEffect, useRef, useState } from "react";

import type { GenerationResultNotice } from "../components/GenerationResultDialog";
import { useAdvancedSettings } from "./useAdvancedSettings";
import { useEngineStatus } from "./useEngineStatus";
import { useImageGeneration } from "./useImageGeneration";
import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import type { GenerateImageInput } from "../lib/generation";
import type { HardwareProfile } from "../lib/hardware";
import type { AdvancedSettings } from "../lib/advanced";
import {
  ASPECT_RATIOS,
  aspectRatioById,
  aspectRatioForSize,
  isSupportedImagePath,
  joinPath,
  type AspectRatioId,
  type LoraAttachment,
} from "../lib/studio";
import {
  allowMediaFiles,
  getGeneration,
  listBins,
  listGenerations,
  type Bin,
  type Generation,
  type WorkspaceInfo,
} from "../lib/workspace";

const PROMPT_BAR_STORAGE_KEY = "pebble:promptbar-open";
const DRAFT_STORAGE_KEY = "pebble:draft";

interface PromptDraft {
  prompt: string;
  aspectRatio: AspectRatioId;
  isRgba: boolean;
  seedInput: string;
  variationCount: 1 | 2 | 4;
}

const DEFAULT_DRAFT: PromptDraft = {
  prompt: "",
  aspectRatio: "1:1",
  isRgba: false,
  seedInput: "",
  variationCount: 1,
};

function loadPromptDraft(): PromptDraft {
  try {
    const raw = window.localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_DRAFT;
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return DEFAULT_DRAFT;
    }
    const data = parsed as Record<string, unknown>;
    const validRatio = ASPECT_RATIOS.some((r) => r.id === data.aspectRatio)
      ? (data.aspectRatio as AspectRatioId)
      : "1:1";
    const validCount =
      data.variationCount === 2 || data.variationCount === 4
        ? data.variationCount
        : 1;
    return {
      prompt: typeof data.prompt === "string" ? data.prompt : "",
      aspectRatio: validRatio,
      isRgba: data.isRgba === true,
      seedInput:
        typeof data.seedInput === "string"
          ? data.seedInput.replace(/\D/g, "")
          : "",
      variationCount: validCount,
    };
  } catch {
    return DEFAULT_DRAFT;
  }
}

function loadPromptBarOpen(): boolean {
  try {
    const stored = window.localStorage.getItem(PROMPT_BAR_STORAGE_KEY);
    if (stored === "0") {
      return false;
    }
    if (stored === "1") {
      return true;
    }
  } catch {
    // Storage can be unavailable; default to expanded on first launch.
  }
  return true;
}

export function useStudioWorkspace({
  workspace,
  profile,
}: {
  workspace: WorkspaceInfo;
  profile: HardwareProfile;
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

  const initialDraftRef = useRef<PromptDraft | null>(null);
  if (initialDraftRef.current === null) {
    initialDraftRef.current = loadPromptDraft();
  }
  const initialDraft = initialDraftRef.current;

  const [prompt, setPrompt] = useState(initialDraft.prompt);
  const [aspectRatio, setAspectRatio] = useState<AspectRatioId>(
    initialDraft.aspectRatio,
  );
  const [isRgba, setIsRgba] = useState(initialDraft.isRgba);
  const [seedInput, setSeedInput] = useState(initialDraft.seedInput);
  const [variationCount, setVariationCount] = useState<1 | 2 | 4>(
    initialDraft.variationCount,
  );

  useEffect(() => {
    try {
      const payload: PromptDraft = {
        prompt,
        aspectRatio,
        isRgba,
        seedInput,
        variationCount,
      };
      window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Storage may be unavailable; in-memory draft still works.
    }
  }, [prompt, aspectRatio, isRgba, seedInput, variationCount]);
  const [references, setReferences] = useState<string[]>([]);
  const [referenceNotice, setReferenceNotice] = useState<string | null>(null);
  const [loras, setLoras] = useState<LoraAttachment[]>([]);
  const [batchProgress, setBatchProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const batchCancelled = useRef(false);
  const batchCreatedRef = useRef<Generation[]>([]);
  const batchTotalRef = useRef(1);

  const [selectedGeneration, setSelectedGeneration] =
    useState<Generation | null>(null);
  const [brushSource, setBrushSource] = useState<Generation | null>(null);
  const [bucketsOpen, setBucketsOpen] = useState(false);
  const [promptBarOpen, setPromptBarOpenState] = useState<boolean>(
    loadPromptBarOpen,
  );
  const [promptFocusTick, setPromptFocusTick] = useState(0);
  const [lastGeneratedTick, setLastGeneratedTick] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newBinOpen, setNewBinOpen] = useState(false);
  const [confirmUnload, setConfirmUnload] = useState(false);
  const [generationResult, setGenerationResult] =
    useState<GenerationResultNotice | null>(null);

  function setPromptBarOpen(next: boolean, focusPrompt = false) {
    setPromptBarOpenState(next);
    if (next && focusPrompt) {
      setPromptFocusTick((current) => current + 1);
    }
    try {
      window.localStorage.setItem(PROMPT_BAR_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // Storage can be unavailable; the in-memory state still applies.
    }
  }

  const generation = useImageGeneration({
    onFailure: (failure) => {
      if (batchTotalRef.current > 1 && batchCreatedRef.current.length > 0) {
        setGenerationResult({
          kind: "failure",
          failure,
          created: [...batchCreatedRef.current],
          totalRequested: batchTotalRef.current,
        });
      } else {
        setGenerationResult({ kind: "failure", failure });
      }
    },
  });
  const engine = useEngineStatus();
  const advanced = useAdvancedSettings();
  const generating = generation.state.status === "generating";
  const endpointActive = advanced.settings.endpointUrl !== null;
  const referenceLimit = profile.maxReferences;
  const referenceLimitReached = references.length >= referenceLimit;
  const brushDisabled = generating;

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
    const binChanged = previousBin.current !== activeBinId;
    if (binChanged) {
      previousBin.current = activeBinId;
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
          if (binChanged) {
            setGenerations([]);
          }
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
    setBucketsOpen(true);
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
      setPromptBarOpen(true);
      setReferenceNotice(
        `This setup supports up to ${referenceLimit} reference ${
          referenceLimit === 1 ? "image" : "images"
        }. Remove the current reference to swap it.`,
      );
      return;
    }
    setSelectedGeneration(null);
    setPromptBarOpen(true);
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
    if (target.loras.length > 0 && !endpointActive) {
      setLoras(target.loras.map((lora) => ({ path: lora.path, weight: lora.weight })));
    }
    setSelectedGeneration(null);
    setPromptBarOpen(true, true);
    generation.clearFailure();
  }

  function reusePromptAndSeed(target: Generation) {
    if (generating) {
      return;
    }
    setSeedInput(String(target.seed));
    reusePrompt(target);
  }

  async function openGenerationById(id: number) {
    const existing = generations.find((entry) => entry.id === id);
    if (existing !== undefined) {
      setSelectedGeneration(existing);
      return;
    }
    try {
      const fetched = await getGeneration(id);
      setSelectedGeneration(fetched);
    } catch {
      // The parent may have been deleted; ignore quietly.
    }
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
      setLastGeneratedTick((current) => current + 1);
    } else {
      refreshGallery();
    }
    void engine.refresh();
  }

  async function generateFromBrush(input: GenerateImageInput): Promise<Generation | null> {
    const result = await generation.generate(input);
    if (result !== null) {
      setBrushSource(null);
      showResult(result);
      setGenerationResult({
        kind: "success",
        generation: result,
        count: 1,
        ids: [result.id],
      });
    }
    return result;
  }

  function parseSeed(): number | null {
    const trimmed = seedInput.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 0) {
      return null;
    }
    return parsed;
  }

  async function generateFromPrompt() {
    if (generating || prompt.trim().length === 0) {
      return;
    }
    const dimensions = aspectRatioById(aspectRatio);
    const baseSeed = parseSeed();
    const total = variationCount;
    const created: Generation[] = [];
    let stoppedWithFailure = false;
    batchCancelled.current = false;
    batchCreatedRef.current = [];
    batchTotalRef.current = total;

    try {
      for (let i = 0; i < total; i++) {
        if (batchCancelled.current) {
          break;
        }
        if (total > 1) {
          setBatchProgress({ current: i + 1, total });
        }
        const input: GenerateImageInput = {
          prompt: prompt.trim(),
          width: dimensions.width,
          height: dimensions.height,
          seed: baseSeed !== null ? baseSeed + i : null,
          isRgba,
          binId: activeBinId,
          referencePaths: references,
          loras,
        };
        const result = await generation.generate(input);
        if (result === null) {
          stoppedWithFailure = !batchCancelled.current;
          break;
        }
        created.push(result);
        batchCreatedRef.current = [...created];
        showResult(result);
      }
      if (created.length > 0 && !stoppedWithFailure) {
        setGenerationResult({
          kind: "success",
          generation: created[created.length - 1]!,
          count: created.length,
          ids: created.map((entry) => entry.id),
          generations: created,
          stoppedEarly: batchCancelled.current && created.length < total,
          totalRequested: total,
        });
      }
    } finally {
      setBatchProgress(null);
      batchCancelled.current = false;
      batchCreatedRef.current = [];
      batchTotalRef.current = 1;
    }
  }

  async function generateAgain(target: Generation) {
    if (generating) {
      return;
    }
    const nextRatio = aspectRatioForSize(target.width, target.height);
    if (nextRatio !== null) {
      setAspectRatio(nextRatio);
    }
    setPrompt(target.prompt);
    setIsRgba(target.isRgba);
    setSeedInput("");
    const nextLoras =
      target.loras.length > 0 && !endpointActive
        ? target.loras.map((lora) => ({ path: lora.path, weight: lora.weight }))
        : loras;
    if (target.loras.length > 0 && !endpointActive) {
      setLoras(nextLoras);
    }
    setSelectedGeneration(null);
    setGenerationResult(null);
    setPromptBarOpen(true);
    generation.clearFailure();

    const result = await generation.generate({
      prompt: target.prompt.trim(),
      width: target.width,
      height: target.height,
      seed: null,
      isRgba: target.isRgba,
      binId: activeBinId,
      referencePaths: references,
      loras: nextLoras,
    });
    if (result !== null) {
      showResult(result);
      setGenerationResult({
        kind: "success",
        generation: result,
        count: 1,
        ids: [result.id],
        generations: [result],
      });
    }
  }

  async function stopGeneration() {
    batchCancelled.current = true;
    await generation.cancel();
  }

  async function unloadNow() {
    setConfirmUnload(false);
    if (generating) {
      generation.markUserAborted();
    }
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
    if (next.endpointUrl !== null && loras.length > 0) {
      setLoras([]);
    }
    void engine.refresh();
  }

  return {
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
    showResult,
    generateFromBrush,
    generateFromPrompt,
    generateAgain,
    stopGeneration,
    unloadNow,
    requestFreeVram,
    advancedSaved,
  };
}
