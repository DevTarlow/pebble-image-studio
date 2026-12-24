export type ThemePreference = "system" | "light" | "dark";

const THEME_STORAGE_KEY = "color-scheme";

export function loadThemePreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") {
      return stored;
    }
  } catch {
    // Storage may be unavailable; default to system preference.
  }
  return "system";
}

export function applyThemePreference(preference: ThemePreference): void {
  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="color-scheme"]',
  );
  const content = preference === "system" ? "light dark" : preference;
  if (meta !== null) {
    meta.content = content;
  }
  if (typeof document !== "undefined") {
    document.documentElement.style.backgroundColor = "";
  }
  try {
    if (preference === "system") {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    }
  } catch {
    // In-memory theme still applies when storage is blocked.
  }
}

export function initializeTheme(): void {
  applyThemePreference(loadThemePreference());
}
