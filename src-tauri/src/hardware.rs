use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::Duration;

use nvml_wrapper::Nvml;
use serde::Serialize;
use sysinfo::System;
use wait_timeout::ChildExt;

const GIB: u64 = 1024 * 1024 * 1024;
const MIB: u64 = 1024 * 1024;

/// v1 supports NVIDIA GPUs with at least 6 GiB of total VRAM.
const MINIMUM_VRAM_BYTES: u64 = 6 * GIB;
const VRAM_8_THRESHOLD_BYTES: u64 = 8 * GIB;
const VRAM_12_THRESHOLD_BYTES: u64 = 12 * GIB;
const VRAM_16_THRESHOLD_BYTES: u64 = 16 * GIB;

/// Caps keep desktop headroom outside the generation budget.
const VRAM_6_CAP_BYTES: u64 = (9 * GIB) / 2;
const VRAM_8_CAP_BYTES: u64 = 6 * GIB;
const VRAM_12_CAP_BYTES: u64 = 10 * GIB;

const NVIDIA_SMI_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum HardwareTier {
    #[serde(rename = "vram6")]
    Vram6,
    #[serde(rename = "vram8")]
    Vram8,
    #[serde(rename = "vram12Plus")]
    Vram12Plus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum TurboQuant {
    #[serde(rename = "Q4_K")]
    Q4K,
    #[serde(rename = "Q6_K")]
    Q6K,
}

impl TurboQuant {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Q4K => "Q4_K",
            Self::Q6K => "Q6_K",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TierPolicy {
    pub id: HardwareTier,
    pub label: &'static str,
    pub max_vram_bytes: u64,
    pub headroom_bytes: u64,
    pub turbo_quant: TurboQuant,
    pub max_references: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuInfo {
    pub name: String,
    pub vram_bytes: u64,
}

impl GpuInfo {
    fn new(name: String, vram_bytes: u64) -> Option<Self> {
        let name = name.trim();
        if name.is_empty() || vram_bytes == 0 {
            return None;
        }

        Some(Self {
            name: name.to_string(),
            vram_bytes,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BlockingCode {
    NoNvidiaGpu,
    InsufficientVram,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockingReason {
    pub code: BlockingCode,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReport {
    pub supported: bool,
    pub gpu: Option<GpuInfo>,
    pub ram_bytes: Option<u64>,
    pub tier: Option<TierPolicy>,
    pub blocking: Option<BlockingReason>,
}

impl HardwareTier {
    fn policy(self, vram_bytes: u64) -> TierPolicy {
        let (label, max_vram_bytes, turbo_quant, max_references) = match self {
            Self::Vram6 => ("6 GB", VRAM_6_CAP_BYTES, TurboQuant::Q4K, 2),
            Self::Vram8 => ("8 GB", VRAM_8_CAP_BYTES, TurboQuant::Q4K, 4),
            Self::Vram12Plus => (
                "12 GB+",
                VRAM_12_CAP_BYTES,
                if vram_bytes >= VRAM_16_THRESHOLD_BYTES {
                    TurboQuant::Q6K
                } else {
                    TurboQuant::Q4K
                },
                6,
            ),
        };

        TierPolicy {
            id: self,
            label,
            max_vram_bytes,
            headroom_bytes: vram_bytes.saturating_sub(max_vram_bytes),
            turbo_quant,
            max_references,
        }
    }
}

/// The only place where a VRAM reading becomes a hardware tier.
fn classify(vram_bytes: u64) -> Option<HardwareTier> {
    if vram_bytes < MINIMUM_VRAM_BYTES {
        None
    } else if vram_bytes < VRAM_8_THRESHOLD_BYTES {
        Some(HardwareTier::Vram6)
    } else if vram_bytes < VRAM_12_THRESHOLD_BYTES {
        Some(HardwareTier::Vram8)
    } else {
        Some(HardwareTier::Vram12Plus)
    }
}

pub fn probe() -> HardwareReport {
    let ram_bytes = total_ram_bytes();

    match detect_gpu() {
        Some(gpu) => report_for_gpu(gpu, ram_bytes),
        None => unsupported(
            None,
            ram_bytes,
            BlockingCode::NoNvidiaGpu,
            "We couldn't find an NVIDIA GPU with a working driver. Pebble Image Studio needs an \
             NVIDIA GPU with at least 6 GB of VRAM."
                .to_string(),
        ),
    }
}

fn report_for_gpu(gpu: GpuInfo, ram_bytes: Option<u64>) -> HardwareReport {
    match classify(gpu.vram_bytes) {
        Some(tier) => HardwareReport {
            supported: true,
            tier: Some(tier.policy(gpu.vram_bytes)),
            gpu: Some(gpu),
            ram_bytes,
            blocking: None,
        },
        None => {
            let message = format!(
                "The {} reports {} of VRAM. At least 6 GB is required, with extra memory kept \
                 outside the generation budget so your desktop stays responsive.",
                gpu.name,
                format_gigabytes(gpu.vram_bytes)
            );
            unsupported(
                Some(gpu),
                ram_bytes,
                BlockingCode::InsufficientVram,
                message,
            )
        }
    }
}

fn unsupported(
    gpu: Option<GpuInfo>,
    ram_bytes: Option<u64>,
    code: BlockingCode,
    message: String,
) -> HardwareReport {
    HardwareReport {
        supported: false,
        gpu,
        ram_bytes,
        tier: None,
        blocking: Some(BlockingReason { code, message }),
    }
}

fn total_ram_bytes() -> Option<u64> {
    let mut system = System::new().ok()?;
    system.refresh_memory();
    let total = system.total_memory();
    (total > 0).then_some(total)
}

fn detect_gpu() -> Option<GpuInfo> {
    probe_nvml().or_else(probe_nvidia_smi)
}

fn probe_nvml() -> Option<GpuInfo> {
    let nvml = Nvml::init().ok()?;
    let device_count = nvml.device_count().ok()?;
    let mut best: Option<GpuInfo> = None;

    for index in 0..device_count {
        let Ok(device) = nvml.device_by_index(index) else {
            continue;
        };
        let (Ok(name), Ok(memory)) = (device.name(), device.memory_info()) else {
            continue;
        };

        consider_gpu(&mut best, GpuInfo::new(name, memory.total));
    }

    best
}

fn probe_nvidia_smi() -> Option<GpuInfo> {
    let candidates = nvidia_smi_candidates();
    candidates
        .iter()
        .find_map(|candidate| run_nvidia_smi(candidate))
}

fn nvidia_smi_candidates() -> Vec<PathBuf> {
    let mut candidates = vec![PathBuf::from("nvidia-smi")];

    #[cfg(windows)]
    {
        if let Some(system_root) = std::env::var_os("SystemRoot") {
            candidates.push(
                PathBuf::from(system_root)
                    .join("System32")
                    .join("nvidia-smi.exe"),
            );
        }
        if let Some(program_files) = std::env::var_os("ProgramFiles") {
            candidates.push(
                PathBuf::from(program_files)
                    .join("NVIDIA Corporation")
                    .join("NVSMI")
                    .join("nvidia-smi.exe"),
            );
        }
    }

    #[cfg(target_os = "linux")]
    {
        candidates.push(PathBuf::from("/usr/bin/nvidia-smi"));
        candidates.push(PathBuf::from("/usr/local/nvidia/bin/nvidia-smi"));
    }

    candidates
}

fn run_nvidia_smi(program: &Path) -> Option<GpuInfo> {
    let mut command = Command::new(program);
    command
        .args([
            "--query-gpu=name,memory.total",
            "--format=csv,noheader,nounits",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    // Avoid a console flash when the GUI app probes the CLI on Windows.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command.spawn().ok()?;
    let mut stdout = child.stdout.take()?;

    // Drain stdout independently so a hung process cannot deadlock on its pipe.
    let reader = thread::spawn(move || -> Option<Vec<u8>> {
        let mut bytes = Vec::new();
        stdout.read_to_end(&mut bytes).ok()?;
        Some(bytes)
    });

    let status = match child.wait_timeout(NVIDIA_SMI_TIMEOUT) {
        Ok(Some(status)) => status,
        Ok(None) | Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            let _ = reader.join();
            return None;
        }
    };

    let output = reader.join().ok()??;
    if !status.success() {
        return None;
    }

    parse_nvidia_smi_output(&String::from_utf8_lossy(&output))
}

fn parse_nvidia_smi_output(output: &str) -> Option<GpuInfo> {
    output
        .lines()
        .filter_map(parse_nvidia_smi_line)
        .max_by_key(|gpu| gpu.vram_bytes)
}

fn parse_nvidia_smi_line(line: &str) -> Option<GpuInfo> {
    let (name, memory) = line.split_once(',')?;
    let memory_mib = memory.trim().parse::<u64>().ok()?;
    let vram_bytes = memory_mib.checked_mul(MIB)?;

    GpuInfo::new(name.to_string(), vram_bytes)
}

fn consider_gpu(best: &mut Option<GpuInfo>, candidate: Option<GpuInfo>) {
    let Some(candidate) = candidate else {
        return;
    };

    let is_larger = best
        .as_ref()
        .is_none_or(|current| candidate.vram_bytes > current.vram_bytes);
    if is_larger {
        *best = Some(candidate);
    }
}

fn format_gigabytes(bytes: u64) -> String {
    let gib = bytes as f64 / GIB as f64;
    let rounded = (gib * 10.0).round() / 10.0;

    if (rounded - rounded.round()).abs() < f64::EPSILON {
        format!("{rounded:.0} GB")
    } else {
        format!("{rounded:.1} GB")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_vram_below_six_gib() {
        assert_eq!(classify(MINIMUM_VRAM_BYTES - 1), None);
        assert_eq!(classify(4 * GIB), None);
        assert_eq!(classify(0), None);
    }

    #[test]
    fn assigns_each_tier_at_its_boundary() {
        assert_eq!(classify(6 * GIB), Some(HardwareTier::Vram6));
        assert_eq!(classify(8 * GIB - 1), Some(HardwareTier::Vram6));
        assert_eq!(classify(8 * GIB), Some(HardwareTier::Vram8));
        assert_eq!(classify(12 * GIB - 1), Some(HardwareTier::Vram8));
        assert_eq!(classify(12 * GIB), Some(HardwareTier::Vram12Plus));
        assert_eq!(classify(24 * GIB), Some(HardwareTier::Vram12Plus));
    }

    #[test]
    fn policies_match_the_vram_guardrails() {
        let six = HardwareTier::Vram6.policy(6 * GIB);
        assert_eq!(six.max_vram_bytes, (9 * GIB) / 2);
        assert_eq!(six.headroom_bytes, 3 * GIB / 2);
        assert_eq!(six.turbo_quant, TurboQuant::Q4K);
        assert_eq!(six.max_references, 2);

        let eight = HardwareTier::Vram8.policy(8 * GIB);
        assert_eq!(eight.max_vram_bytes, 6 * GIB);
        assert_eq!(eight.headroom_bytes, 2 * GIB);
        assert_eq!(eight.turbo_quant, TurboQuant::Q4K);
        assert_eq!(eight.max_references, 4);

        let twelve = HardwareTier::Vram12Plus.policy(12 * GIB);
        assert_eq!(twelve.max_vram_bytes, 10 * GIB);
        assert_eq!(twelve.headroom_bytes, 2 * GIB);
        assert_eq!(twelve.turbo_quant, TurboQuant::Q4K);
        assert_eq!(twelve.max_references, 6);

        let large = HardwareTier::Vram12Plus.policy(24 * GIB);
        assert_eq!(large.max_vram_bytes, 10 * GIB);
        assert_eq!(large.turbo_quant, TurboQuant::Q6K);
        assert_eq!(large.max_references, 6);
    }

    #[test]
    fn caps_leave_desktop_headroom_for_every_tier() {
        for vram in [6 * GIB, 8 * GIB, 12 * GIB, 24 * GIB] {
            let tier = classify(vram).expect("supported VRAM");
            let policy = tier.policy(vram);

            assert_eq!(policy.max_vram_bytes + policy.headroom_bytes, vram);
            assert!(policy.headroom_bytes >= 1_500 * MIB);
        }
    }

    #[test]
    fn parses_the_largest_gpu_from_nvidia_smi() {
        let output = "NVIDIA GeForce RTX 3060, 12288\r\n\
                      NVIDIA GeForce RTX 4090, 24564\n";

        let gpu = parse_nvidia_smi_output(output).expect("one or more GPUs");
        assert_eq!(gpu.name, "NVIDIA GeForce RTX 4090");
        assert_eq!(gpu.vram_bytes, 24_564 * MIB);
    }

    #[test]
    fn skips_malformed_nvidia_smi_rows() {
        let output = "NVIDIA GeForce RTX 3060, 12288\n\
                      not a CSV row\n\
                      , 4096\n\
                      NVIDIA Broken, not-a-number\n";

        let gpu = parse_nvidia_smi_output(output).expect("valid row");
        assert_eq!(gpu.name, "NVIDIA GeForce RTX 3060");
        assert_eq!(gpu.vram_bytes, 12_288 * MIB);
    }

    #[test]
    fn rejects_empty_or_impossible_output() {
        assert_eq!(parse_nvidia_smi_output(""), None);
        assert_eq!(parse_nvidia_smi_output("  \n\n"), None);
        assert_eq!(
            parse_nvidia_smi_line("NVIDIA GPU, 18446744073709551615"),
            None
        );
    }

    #[test]
    fn keeps_the_larger_gpu_when_choosing() {
        let mut best = None;
        consider_gpu(
            &mut best,
            GpuInfo::new("NVIDIA GeForce RTX 3060".to_string(), 12 * GIB),
        );
        consider_gpu(
            &mut best,
            GpuInfo::new("NVIDIA GeForce RTX 4090".to_string(), 24 * GIB),
        );
        consider_gpu(
            &mut best,
            GpuInfo::new("NVIDIA GeForce RTX 3080".to_string(), 10 * GIB),
        );

        assert_eq!(best.expect("selected GPU").name, "NVIDIA GeForce RTX 4090");
    }

    #[test]
    fn reports_insufficient_vram_without_a_tier() {
        let gpu = GpuInfo::new("NVIDIA GeForce GTX 1650".to_string(), 4 * GIB).expect("valid GPU");
        let report = report_for_gpu(gpu, Some(16 * GIB));

        assert!(!report.supported);
        assert_eq!(report.tier, None);
        assert_eq!(
            report.blocking.expect("blocking reason").code,
            BlockingCode::InsufficientVram
        );
    }

    #[test]
    fn reports_supported_gpus_with_their_policy() {
        let gpu = GpuInfo::new("NVIDIA GeForce RTX 4070".to_string(), 12 * GIB).expect("valid GPU");
        let report = report_for_gpu(gpu, Some(32 * GIB));

        assert!(report.supported);
        assert_eq!(report.blocking, None);
        assert_eq!(
            report.tier.expect("tier policy").id,
            HardwareTier::Vram12Plus
        );
    }

    #[test]
    fn live_probe_result_is_internally_consistent() {
        let report = probe();

        if report.supported {
            assert!(report.gpu.is_some());
            assert!(report.tier.is_some());
            assert!(report.blocking.is_none());
        } else {
            assert!(report.tier.is_none());
            assert!(report.blocking.is_some());
        }

        if let Some(ram) = report.ram_bytes {
            assert!(ram > 0);
        }
    }

    #[test]
    fn serializes_the_contract_expected_by_the_frontend() {
        let gpu = GpuInfo::new("NVIDIA GeForce RTX 4070".to_string(), 12 * GIB).expect("valid GPU");
        let report = report_for_gpu(gpu, Some(32 * GIB));
        let value = serde_json::to_value(&report).expect("serializable report");

        assert_eq!(value["supported"], true);
        assert_eq!(value["gpu"]["name"], "NVIDIA GeForce RTX 4070");
        assert_eq!(value["gpu"]["vramBytes"], serde_json::json!(12 * GIB));
        assert!(value["gpu"].get("vram_bytes").is_none());
        assert_eq!(value["ramBytes"], serde_json::json!(32 * GIB));
        assert_eq!(value["tier"]["id"], "vram12Plus");
        assert_eq!(value["tier"]["maxVramBytes"], serde_json::json!(10 * GIB));
        assert_eq!(value["tier"]["headroomBytes"], serde_json::json!(2 * GIB));
        assert_eq!(value["tier"]["turboQuant"], "Q4_K");
        assert_eq!(value["tier"]["maxReferences"], 6);
        assert!(value["blocking"].is_null());
    }

    #[test]
    fn serializes_insufficient_vram_as_a_blocking_result() {
        let gpu = GpuInfo::new("NVIDIA GeForce GTX 1650".to_string(), 4 * GIB).expect("valid GPU");
        let report = report_for_gpu(gpu, None);
        let value = serde_json::to_value(&report).expect("serializable report");

        assert_eq!(value["supported"], false);
        assert!(value["tier"].is_null());
        assert!(value["ramBytes"].is_null());
        assert_eq!(value["blocking"]["code"], "insufficientVram");
        assert!(value["blocking"]["message"].is_string());
    }
}
