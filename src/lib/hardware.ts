import { invoke } from "@tauri-apps/api/core";

export type HardwareProfileId = "baseline12";
export type BlockingCode =
  | "noNvidiaGpu"
  | "insufficientVram"
  | "insufficientRam";

export interface GpuInfo {
  name: string;
  vramBytes: number;
}

export interface HardwareProfile {
  id: HardwareProfileId;
  label: string;
  maxVramBytes: number;
  headroomBytes: number;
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
  availableRamBytes: number | null;
  profile: HardwareProfile | null;
  blocking: BlockingReason | null;
}

export async function probeHardware(): Promise<HardwareReport> {
  return invoke<HardwareReport>("probe_hardware");
}
