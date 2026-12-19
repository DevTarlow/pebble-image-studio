import { invoke } from "@tauri-apps/api/core";

export type HardwareTierId = "vram6" | "vram8" | "vram12Plus";
export type TurboQuant = "Q4_K" | "Q6_K";
export type BlockingCode = "noNvidiaGpu" | "insufficientVram";

export interface GpuInfo {
  name: string;
  vramBytes: number;
}

export interface TierPolicy {
  id: HardwareTierId;
  label: string;
  maxVramBytes: number;
  headroomBytes: number;
  turboQuant: TurboQuant;
  maxReferences: number;
}

export interface BlockingReason {
  code: BlockingCode;
  message: string;
}

export interface HardwareReport {
  supported: boolean;
  gpu: GpuInfo | null;
  ramBytes: number | null;
  tier: TierPolicy | null;
  blocking: BlockingReason | null;
}

export async function probeHardware(): Promise<HardwareReport> {
  return invoke<HardwareReport>("probe_hardware");
}
