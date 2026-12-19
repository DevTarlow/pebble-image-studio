import { invoke } from "@tauri-apps/api/core";

export const MIN_VRAM_CAP_GIB = 2;
export const MAX_VRAM_CAP_GIB = 24;
export const UNLOCKED_REFERENCE_LIMIT = 10;

export interface AdvancedSettings {
  vramCapGib: number | null;
  unlockTenReferences: boolean;
  endpointUrl: string | null;
}

export const DEFAULT_ADVANCED_SETTINGS: AdvancedSettings = {
  vramCapGib: null,
  unlockTenReferences: false,
  endpointUrl: null,
};

export async function getAdvancedSettings(): Promise<AdvancedSettings> {
  return invoke<AdvancedSettings>("get_advanced_settings");
}

export async function updateAdvancedSettings(
  settings: AdvancedSettings,
): Promise<AdvancedSettings> {
  return invoke<AdvancedSettings>("update_advanced_settings", { settings });
}

export async function testEndpoint(url: string): Promise<void> {
  return invoke<void>("test_endpoint", { url });
}
