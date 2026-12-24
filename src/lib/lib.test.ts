import { describe, expect, it } from "vitest";

import { describeCommandFailure } from "./errors";
import { formatBytes, formatEta, formatSpeed, progressPercent } from "./format";
import { toSimulatedModelPlan, type ModelPlan } from "./models";
import {
  emptyPromptHistoryPrefs,
  promptHasPhrase,
  promptPhraseGroupsForMode,
  promptStartersForMode,
  togglePromptPhrase,
  uniqueRecentPrompts,
  visibleRecentPrompts,
} from "./promptHelpers";
import {
  aspectRatioById,
  aspectRatioForSize,
  fileNameFromPath,
  isSupportedImagePath,
  joinPath,
} from "./studio";

describe("format helpers", () => {
  it("formats byte sizes human-readably", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-10)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(10 * 1024 * 1024 * 1024)).toBe("10 GB");
  });

  it("formats speeds, ETAs, and clamped percentages", () => {
    expect(formatSpeed(0)).toBeNull();
    expect(formatSpeed(1024 * 1024)).toBe("1 MB/s");
    expect(formatEta(null)).toBeNull();
    expect(formatEta(42)).toBe("42s");
    expect(formatEta(120)).toBe("2m");
    expect(formatEta(125)).toBe("2m 5s");
    expect(formatEta(3660)).toBe("1h 1m");
    expect(progressPercent(5, 10)).toBe(50);
    expect(progressPercent(15, 10)).toBe(100);
    expect(progressPercent(-1, 10)).toBe(0);
    expect(progressPercent(5, 0)).toBe(0);
  });
});

describe("error normalization", () => {
  it("normalizes string, structured, and unknown errors", () => {
    expect(describeCommandFailure("boom")).toEqual({
      message: "boom",
      hint: null,
      code: null,
    });
    expect(
      describeCommandFailure({
        message: "Out of VRAM",
        hint: "Close apps",
        code: "lowVram",
      }),
    ).toEqual({
      message: "Out of VRAM",
      hint: "Close apps",
      code: "lowVram",
    });
    expect(describeCommandFailure({})).toEqual({
      message: "The operation could not be completed.",
      hint: null,
      code: null,
    });
  });
});

describe("studio helpers", () => {
  it("resolves aspect ratios and file paths across OS separators", () => {
    expect(aspectRatioById("16:9")).toMatchObject({ width: 1344, height: 768 });
    expect(aspectRatioForSize(1024, 1024)).toBe("1:1");
    expect(aspectRatioForSize(100, 100)).toBeNull();
    expect(joinPath("/home/me/pics", "a.png")).toBe("/home/me/pics/a.png");
    expect(joinPath("C:\\pics", "a.png")).toBe("C:\\pics\\a.png");
    expect(fileNameFromPath("C:\\pics\\sub\\cat.png")).toBe("cat.png");
    expect(fileNameFromPath("/tmp/cat.webp")).toBe("cat.webp");
    expect(isSupportedImagePath("photo.PNG")).toBe(true);
    expect(isSupportedImagePath("photo.jpeg")).toBe(true);
    expect(isSupportedImagePath("photo.txt")).toBe(false);
  });
});

describe("prompt helpers", () => {
  it("toggles phrases without leaving stray punctuation", () => {
    const added = togglePromptPhrase("A cat on a sofa", "warm golden hour sunlight");
    expect(added).toBe("A cat on a sofa, warm golden hour sunlight");
    expect(promptHasPhrase(added, "warm golden hour sunlight")).toBe(true);
    const removed = togglePromptPhrase(added, "warm golden hour sunlight");
    expect(removed).toBe("A cat on a sofa");
  });

  it("capitalizes when toggling onto an empty prompt", () => {
    expect(togglePromptPhrase("", "soft natural window light")).toBe(
      "Soft natural window light",
    );
  });

  it("selects mode-aware phrase groups and starters", () => {
    const refGroups = promptPhraseGroupsForMode({ hasReference: true, isRgba: false });
    expect(refGroups[0]?.id).toBe("reference");
    const alphaGroups = promptPhraseGroupsForMode({ hasReference: false, isRgba: true });
    expect(alphaGroups[0]?.id).toBe("transparent");
    expect(promptStartersForMode({ hasReference: true, isRgba: false })[0]?.id).toBe(
      "ref-background",
    );
  });

  it("deduplicates and respects dismissed/cleared history", () => {
    expect(uniqueRecentPrompts(["Cat", "  cat ", "Dog"], 5)).toEqual(["Cat", "Dog"]);

    const entries = [
      { prompt: "Old prompt", createdAt: "2026-01-01T10:00:00Z" },
      { prompt: "New prompt", createdAt: "2026-01-02T10:00:00Z" },
      { prompt: "new prompt", createdAt: "2026-01-03T10:00:00Z" },
    ];
    expect(visibleRecentPrompts(entries, emptyPromptHistoryPrefs())).toEqual([
      "new prompt",
      "Old prompt",
    ]);
    expect(
      visibleRecentPrompts(entries, {
        clearedAt: Date.parse("2026-01-01T12:00:00Z"),
        dismissed: {},
      }),
    ).toEqual(["new prompt"]);
    expect(
      visibleRecentPrompts(entries, {
        clearedAt: null,
        dismissed: { "new prompt": Date.parse("2026-01-03T10:00:00Z") },
      }),
    ).toEqual(["Old prompt"]);
  });
});

describe("simulated model plan", () => {
  it("resets every file to missing and zero bytes without mutating the source plan", () => {
    const original: ModelPlan = {
      modelsDir: "/models",
      legacyFiles: ["old.gguf"],
      allReady: true,
      files: [
        {
          id: "turbo",
          role: "turbo",
          label: "Turbo",
          fileName: "turbo.gguf",
          sizeBytes: 1000,
          status: "ready",
          availableBytes: 1000,
        },
        {
          id: "vae",
          role: "vae",
          label: "VAE",
          fileName: "vae.safetensors",
          sizeBytes: 500,
          status: "unverified",
          availableBytes: 500,
        },
      ],
    };

    const simulated = toSimulatedModelPlan(original);
    expect(simulated.allReady).toBe(false);
    expect(simulated.modelsDir).toBe("/models");
    expect(simulated.legacyFiles).toEqual(["old.gguf"]);
    expect(simulated.files).toEqual([
      {
        id: "turbo",
        role: "turbo",
        label: "Turbo",
        fileName: "turbo.gguf",
        sizeBytes: 1000,
        status: "missing",
        availableBytes: 0,
      },
      {
        id: "vae",
        role: "vae",
        label: "VAE",
        fileName: "vae.safetensors",
        sizeBytes: 500,
        status: "missing",
        availableBytes: 0,
      },
    ]);
    expect(original.allReady).toBe(true);
    expect(original.files[0]?.status).toBe("ready");
  });
});
