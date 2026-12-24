export interface PromptPhrase {
  id: string;
  label: string;
  text: string;
}

export interface PromptPhraseGroup {
  id: string;
  label: string;
  phrases: readonly PromptPhrase[];
}

export interface PromptStarter {
  id: string;
  label: string;
  description: string;
  text: string;
}

export const REFERENCE_PHRASE_GROUP: PromptPhraseGroup = {
  id: "reference",
  label: "Reference edit",
  phrases: [
    {
      id: "keep-subject",
      label: "Keep subject",
      text: "keep the subject and pose unchanged",
    },
    {
      id: "match-lighting",
      label: "Match lighting",
      text: "match the original lighting and perspective",
    },
    {
      id: "blend-naturally",
      label: "Blend naturally",
      text: "blend the change naturally into the scene",
    },
    {
      id: "preserve-details",
      label: "Preserve details",
      text: "preserve the original facial features and fine textures",
    },
  ],
};

export const TRANSPARENT_PHRASE_GROUP: PromptPhraseGroup = {
  id: "transparent",
  label: "Transparent PNG",
  phrases: [
    {
      id: "isolated-subject",
      label: "Isolated subject",
      text: "isolated subject on a fully transparent background",
    },
    {
      id: "clean-edges",
      label: "Clean edges",
      text: "clean crisp edges with no halo",
    },
    {
      id: "no-shadow",
      label: "No ground shadow",
      text: "no drop shadow or background scenery",
    },
  ],
};

export const DETAIL_PHRASE_GROUPS: readonly PromptPhraseGroup[] = [
  {
    id: "lighting",
    label: "Lighting",
    phrases: [
      {
        id: "window-light",
        label: "Soft window light",
        text: "soft natural window light",
      },
      {
        id: "golden-hour",
        label: "Golden hour",
        text: "warm golden hour sunlight",
      },
      {
        id: "studio-softbox",
        label: "Studio softbox",
        text: "even studio softbox lighting",
      },
      {
        id: "rim-light",
        label: "Rim lighting",
        text: "subtle rim lighting separating the subject",
      },
      {
        id: "overcast",
        label: "Overcast daylight",
        text: "soft overcast diffused daylight",
      },
    ],
  },
  {
    id: "framing",
    label: "Framing",
    phrases: [
      {
        id: "close-up",
        label: "Close-up",
        text: "close-up shot",
      },
      {
        id: "wide-shot",
        label: "Wide shot",
        text: "wide establishing shot",
      },
      {
        id: "centered",
        label: "Centered",
        text: "centered composition",
      },
      {
        id: "shallow-dof",
        label: "Shallow depth",
        text: "shallow depth of field with gentle background blur",
      },
      {
        id: "eye-level",
        label: "Eye-level",
        text: "eye-level angle",
      },
    ],
  },
  {
    id: "style",
    label: "Style",
    phrases: [
      {
        id: "candid-photo",
        label: "Candid photo",
        text: "natural candid photograph",
      },
      {
        id: "editorial-product",
        label: "Product photo",
        text: "clean editorial product photograph",
      },
      {
        id: "watercolor",
        label: "Watercolor",
        text: "hand-painted watercolor illustration",
      },
      {
        id: "isometric-3d",
        label: "Isometric 3D",
        text: "crisp isometric 3D render",
      },
      {
        id: "flat-vector",
        label: "Flat vector",
        text: "minimal flat vector illustration",
      },
    ],
  },
  {
    id: "finish",
    label: "Texture & mood",
    phrases: [
      {
        id: "rich-textures",
        label: "Natural textures",
        text: "rich natural textures and fine detail",
      },
      {
        id: "film-grain",
        label: "Subtle grain",
        text: "subtle natural film grain",
      },
      {
        id: "uncluttered",
        label: "Uncluttered",
        text: "clean uncluttered background",
      },
      {
        id: "calm-mood",
        label: "Calm mood",
        text: "calm understated atmosphere",
      },
      {
        id: "sharp-focus",
        label: "Sharp focus",
        text: "sharp focus on the main subject",
      },
    ],
  },
];

export const TEXT_TO_IMAGE_STARTERS: readonly PromptStarter[] = [
  {
    id: "product",
    label: "Product photo",
    description: "Natural tabletop setup",
    text: "A ceramic coffee mug on a warm oak table beside a linen napkin, soft natural window light from the left, shallow depth of field, clean editorial product photograph.",
  },
  {
    id: "portrait",
    label: "Natural portrait",
    description: "Relaxed candid light",
    text: "A candid head-and-shoulders portrait of a person in a knit sweater near a sunny window, relaxed expression, warm natural skin tones, soft background blur, eye-level angle.",
  },
  {
    id: "scene",
    label: "Cozy interior",
    description: "Warm lived-in room",
    text: "A quiet reading nook with a worn leather armchair, a wooden floor lamp, and shelves of books by a rain-streaked window, warm evening lamp light against cool blue dusk outside.",
  },
  {
    id: "landscape",
    label: "Landscape",
    description: "Wide outdoor scene",
    text: "A winding coastal trail overlooking calm ocean water at golden hour, wild grass swaying in the foreground, gentle mist along distant cliffs, wide establishing shot.",
  },
  {
    id: "illustration",
    label: "Illustration",
    description: "Hand-painted feel",
    text: "A small bakery storefront on a quiet cobblestone street with potted herbs and a warm glowing window, hand-painted watercolor illustration with soft washes and crisp ink lines.",
  },
];

export const REFERENCE_STARTERS: readonly PromptStarter[] = [
  {
    id: "ref-background",
    label: "Swap background",
    description: "Keep the subject intact",
    text: "Keep the subject and pose unchanged, and replace the background with a bright sunlit cafe interior. Match the original lighting and perspective.",
  },
  {
    id: "ref-lighting",
    label: "Change lighting",
    description: "Shift the time of day",
    text: "Keep the scene and subjects the same, but change the lighting to warm late-afternoon golden hour sunlight casting soft long shadows.",
  },
  {
    id: "ref-recolor",
    label: "Recolor an object",
    description: "Targeted color change",
    text: "Keep everything else identical, and change the color of the main object to muted forest green with natural shading and realistic surface texture.",
  },
  {
    id: "ref-cleanup",
    label: "Clean up backdrop",
    description: "Remove visual clutter",
    text: "Keep the main subject unchanged and simplify the background into a clean, uncluttered soft neutral backdrop matching the existing light.",
  },
];

export const TRANSPARENT_STARTERS: readonly PromptStarter[] = [
  {
    id: "alpha-sticker",
    label: "Sticker / mascot",
    description: "Centered with clean edges",
    text: "A friendly potted succulent in a terracotta planter, illustrated in a clean semi-flat style with soft shading, isolated subject on a fully transparent background, crisp edges.",
  },
  {
    id: "alpha-object",
    label: "Cutout object",
    description: "Ready for compositing",
    text: "A vintage brass desk lamp photographed straight-on with even studio softbox lighting, isolated subject on a fully transparent background, no drop shadow or background scenery.",
  },
  {
    id: "alpha-icon",
    label: "Minimal icon",
    description: "Simple geometric mark",
    text: "A clean rounded compass badge icon with warm amber and slate accents, minimal flat vector illustration, centered with crisp edges on a fully transparent background.",
  },
];

export function promptPhraseGroupsForMode({
  hasReference,
  isRgba,
}: {
  hasReference: boolean;
  isRgba: boolean;
}): PromptPhraseGroup[] {
  const groups: PromptPhraseGroup[] = [];
  if (hasReference) {
    groups.push(REFERENCE_PHRASE_GROUP);
  }
  if (isRgba) {
    groups.push(TRANSPARENT_PHRASE_GROUP);
  }
  groups.push(...DETAIL_PHRASE_GROUPS);
  return groups;
}

export function promptStartersForMode({
  hasReference,
  isRgba,
}: {
  hasReference: boolean;
  isRgba: boolean;
}): readonly PromptStarter[] {
  if (hasReference) {
    return REFERENCE_STARTERS;
  }
  if (isRgba) {
    return TRANSPARENT_STARTERS;
  }
  return TEXT_TO_IMAGE_STARTERS;
}

export function promptHasPhrase(prompt: string, phrase: string): boolean {
  return prompt.toLowerCase().includes(phrase.toLowerCase());
}

/**
 * Appends or removes a natural-language phrase without leaving stray commas
 * or extra whitespace.
 */
export function togglePromptPhrase(prompt: string, phrase: string): string {
  const trimmed = prompt.trim();
  if (trimmed.length === 0) {
    return phrase.charAt(0).toUpperCase() + phrase.slice(1);
  }

  const lower = trimmed.toLowerCase();
  const target = phrase.toLowerCase();
  const index = lower.indexOf(target);

  if (index !== -1) {
    const before = trimmed.slice(0, index);
    const after = trimmed.slice(index + phrase.length);
    const joined = `${before.replace(/[\s,.;]+$/, "")} ${after.replace(/^[\s,.;]+/, "")}`
      .replace(/\s{2,}/g, " ")
      .trim();
    return joined;
  }

  const needsSeparator = !/[,.;:!?]$/.test(trimmed);
  return needsSeparator ? `${trimmed}, ${phrase}` : `${trimmed} ${phrase}`;
}

export interface RecentPromptEntry {
  prompt: string;
  createdAt: string;
}

export interface PromptHistoryPrefs {
  clearedAt: number | null;
  dismissed: Record<string, number>;
}

const PROMPT_HISTORY_STORAGE_KEY = "pebble:prompt-history";

export function emptyPromptHistoryPrefs(): PromptHistoryPrefs {
  return { clearedAt: null, dismissed: {} };
}

export function loadPromptHistoryPrefs(): PromptHistoryPrefs {
  try {
    const raw = window.localStorage.getItem(PROMPT_HISTORY_STORAGE_KEY);
    if (raw === null) {
      return emptyPromptHistoryPrefs();
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return emptyPromptHistoryPrefs();
    }
    const obj = parsed as Record<string, unknown>;
    const clearedAt =
      typeof obj.clearedAt === "number" && Number.isFinite(obj.clearedAt)
        ? obj.clearedAt
        : null;
    const dismissed: Record<string, number> = {};
    if (typeof obj.dismissed === "object" && obj.dismissed !== null) {
      for (const [key, value] of Object.entries(obj.dismissed)) {
        if (typeof value === "number" && Number.isFinite(value)) {
          dismissed[key] = value;
        }
      }
    }
    return { clearedAt, dismissed };
  } catch {
    return emptyPromptHistoryPrefs();
  }
}

export function savePromptHistoryPrefs(prefs: PromptHistoryPrefs): void {
  try {
    window.localStorage.setItem(
      PROMPT_HISTORY_STORAGE_KEY,
      JSON.stringify(prefs),
    );
  } catch {
    // Storage can be unavailable; in-memory state still updates.
  }
}

export function promptHistoryKey(prompt: string): string {
  return prompt.trim().toLowerCase();
}

function parseTimestamp(value: string): number {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function visibleRecentPrompts(
  entries: readonly RecentPromptEntry[],
  prefs: PromptHistoryPrefs,
  limit = 10,
): string[] {
  const newestByKey = new Map<string, { prompt: string; timestamp: number }>();

  for (const entry of entries) {
    const trimmed = entry.prompt.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const key = promptHistoryKey(trimmed);
    const timestamp = parseTimestamp(entry.createdAt);
    const existing = newestByKey.get(key);
    if (existing === undefined || timestamp > existing.timestamp) {
      newestByKey.set(key, { prompt: trimmed, timestamp });
    }
  }

  return [...newestByKey.entries()]
    .filter(([key, value]) => {
      if (prefs.clearedAt !== null && value.timestamp <= prefs.clearedAt) {
        return false;
      }
      const dismissedAt = prefs.dismissed[key];
      if (dismissedAt !== undefined && value.timestamp <= dismissedAt) {
        return false;
      }
      return true;
    })
    .sort((a, b) => b[1].timestamp - a[1].timestamp)
    .slice(0, limit)
    .map(([, value]) => value.prompt);
}

export function uniqueRecentPrompts(
  prompts: readonly string[],
  limit = 10,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of prompts) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(trimmed);
    if (result.length >= limit) {
      break;
    }
  }

  return result;
}
