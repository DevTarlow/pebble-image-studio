use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use nvml_wrapper::Nvml;
use serde::Serialize;
use sysinfo::System;
use wait_timeout::ChildExt;

const GIB: u64 = 1024 * 1024 * 1024;
const MIB: u64 = 1024 * 1024;

/// v1 supports one hardware profile. Larger cards run the same pack.
const MINIMUM_VRAM_BYTES: u64 = 12 * GIB;
// A PC advertised as 32 GB commonly exposes a little under 32 GiB after
// firmware and integrated-device reservations. Accept those machines while
// still rejecting 16 GB and 24 GB systems.
const MINIMUM_RAM_BYTES: u64 = 30 * GIB;

/// The launch cap keeps desktop headroom outside the generation budget.
const VRAM_CAP_BYTES: u64 = 10 * GIB;
// Measured on the RTX 3060 12 GB baseline: one full-resolution reference
// already peaks near 11 GiB and takes ~66 s. Six references took 453 s and
// exhausted the engine's VRAM budget. Only the validated single reference is
// exposed until reference downscaling has been qualified.
const MAX_REFERENCES: u8 = 1;

/// Prompt encoding runs on the CPU. Keep enough memory free for the encoder,
/// the offload path, and the rest of the desktop before starting the engine.
pub const MINIMUM_AVAILABLE_ENGINE_RAM_BYTES: u64 = 12 * GIB;

const NVIDIA_SMI_TIMEOUT: Duration = Duration::from_secs(5);

/// The benchmark samples memory several times per second. Reinitializing NVML
/// and sysinfo on every sample is unnecessary and can exhaust process file
/// descriptors. Keep one instance of each for the process lifetime.
static SHARED_NVML: OnceLock<Option<Nvml>> = OnceLock::new();
static RAM_SYSTEM: OnceLock<Option<Mutex<System>>> = OnceLock::new();

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareProfile {
    pub id: &'static str,
    pub label: &'static str,
    pub max_vram_bytes: u64,
    pub headroom_bytes: u64,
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
    InsufficientRam,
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
    pub available_ram_bytes: Option<u64>,
    pub profile: Option<HardwareProfile>,
    pub blocking: Option<BlockingReason>,
}

fn profile_for(vram_bytes: u64) -> Option<HardwareProfile> {
    if vram_bytes < MINIMUM_VRAM_BYTES {
        return None;
    }

    Some(HardwareProfile {
        id: "baseline12",
        label: "12 GB",
        max_vram_bytes: VRAM_CAP_BYTES,
        headroom_bytes: vram_bytes.saturating_sub(VRAM_CAP_BYTES),
        max_references: MAX_REFERENCES,
    })
}

pub fn probe() -> HardwareReport {
    let ram_bytes = total_ram_bytes();
    let available_ram = available_ram_bytes();

    let mut report = match detect_gpu() {
        Some(gpu) => report_for_gpu(gpu, ram_bytes),
        None => unsupported(
            None,
            ram_bytes,
            BlockingCode::NoNvidiaGpu,
            "We couldn't find an NVIDIA GPU with a working driver. Pebble Image Studio needs an \
             NVIDIA GPU with at least 12 GB of VRAM and a PC with at least 32 GB of system RAM."
                .to_string(),
        ),
    };
    report.available_ram_bytes = available_ram;
    report
}

fn report_for_gpu(gpu: GpuInfo, ram_bytes: Option<u64>) -> HardwareReport {
    let Some(profile) = profile_for(gpu.vram_bytes) else {
        let message = format!(
            "The {} reports {} of VRAM. Pebble requires at least 12 GB of VRAM for the Qwen-Image \
             2.1 Turbo pack.",
            gpu.name,
            format_gigabytes(gpu.vram_bytes)
        );
        return unsupported(
            Some(gpu),
            ram_bytes,
            BlockingCode::InsufficientVram,
            message,
        );
    };

    let Some(ram) = ram_bytes else {
        return unsupported(
            Some(gpu),
            None,
            BlockingCode::InsufficientRam,
            "Pebble couldn't confirm this PC has the required 32 GB of system RAM.".to_string(),
        );
    };

    if ram < MINIMUM_RAM_BYTES {
        let message = format!(
            "This PC reports {} of system RAM. Pebble requires at least 32 GB of system RAM to \
             keep the Qwen text encoder and the desktop responsive.",
            format_gigabytes(ram)
        );
        return unsupported(Some(gpu), Some(ram), BlockingCode::InsufficientRam, message);
    }

    HardwareReport {
        supported: true,
        profile: Some(profile),
        gpu: Some(gpu),
        ram_bytes: Some(ram),
        available_ram_bytes: None,
        blocking: None,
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
        available_ram_bytes: None,
        profile: None,
        blocking: Some(BlockingReason { code, message }),
    }
}

fn total_ram_bytes() -> Option<u64> {
    with_ram_system(|system| {
        let total = system.total_memory();
        (total > 0).then_some(total)
    })
    .flatten()
}

pub fn available_ram_bytes() -> Option<u64> {
    with_ram_system(|system| {
        let available = system.available_memory();
        (available > 0).then_some(available)
    })
    .flatten()
}

fn with_ram_system<T>(read: impl FnOnce(&mut System) -> T) -> Option<T> {
    let system = RAM_SYSTEM
        .get_or_init(|| System::new().ok().map(Mutex::new))
        .as_ref()?;
    let mut system = system.lock().ok()?;
    system.refresh_memory();
    Some(read(&mut system))
}

fn shared_nvml() -> Option<&'static Nvml> {
    SHARED_NVML.get_or_init(|| Nvml::init().ok()).as_ref()
}

pub fn engine_ram_is_available(available_ram_bytes: Option<u64>) -> bool {
    available_ram_bytes.is_some_and(|available| available >= MINIMUM_AVAILABLE_ENGINE_RAM_BYTES)
}

fn detect_gpu() -> Option<GpuInfo> {
    probe_nvml().or_else(probe_nvidia_smi)
}

/// Live free VRAM on the same GPU that `probe` selects. The launch budget uses
/// this instead of the GPU's total so desktop and other processes are excluded
/// from the engine's managed budget.
pub fn free_vram_bytes() -> Option<u64> {
    probe_nvml_free().or_else(probe_nvidia_smi_free)
}

fn probe_nvml() -> Option<GpuInfo> {
    let nvml = shared_nvml()?;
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

fn probe_nvml_free() -> Option<u64> {
    let nvml = shared_nvml()?;
    let device_count = nvml.device_count().ok()?;
    let mut best: Option<(u64, u64)> = None;

    for index in 0..device_count {
        let Ok(device) = nvml.device_by_index(index) else {
            continue;
        };
        let (Ok(name), Ok(memory)) = (device.name(), device.memory_info()) else {
            continue;
        };
        if name.trim().is_empty() || memory.total == 0 {
            continue;
        }

        if best.is_none_or(|(total, _)| memory.total > total) {
            best = Some((memory.total, memory.free));
        }
    }

    best.map(|(_, free)| free)
}

fn probe_nvidia_smi() -> Option<GpuInfo> {
    let candidates = nvidia_smi_candidates();
    candidates
        .iter()
        .find_map(|candidate| run_nvidia_smi(candidate))
}

fn probe_nvidia_smi_free() -> Option<u64> {
    let candidates = nvidia_smi_candidates();
    candidates
        .iter()
        .find_map(|candidate| run_nvidia_smi_free(candidate))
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
    let output = run_nvidia_smi_output(program, "name,memory.total")?;
    parse_nvidia_smi_output(&output)
}

fn run_nvidia_smi_free(program: &Path) -> Option<u64> {
    let output = run_nvidia_smi_output(program, "name,memory.total,memory.free")?;
    parse_nvidia_smi_free_output(&output)
}

fn run_nvidia_smi_output(program: &Path, query: &str) -> Option<String> {
    let mut command = Command::new(program);
    command
        .arg(format!("--query-gpu={query}"))
        .args(["--format=csv,noheader,nounits"])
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

    Some(String::from_utf8_lossy(&output).into_owned())
}

fn parse_nvidia_smi_output(output: &str) -> Option<GpuInfo> {
    output
        .lines()
        .filter_map(parse_nvidia_smi_line)
        .max_by_key(|gpu| gpu.vram_bytes)
}

fn parse_nvidia_smi_free_output(output: &str) -> Option<u64> {
    output
        .lines()
        .filter_map(parse_nvidia_smi_free_line)
        .max_by_key(|(total, _)| *total)
        .map(|(_, free)| free)
}

fn parse_nvidia_smi_line(line: &str) -> Option<GpuInfo> {
    let (name, memory) = line.split_once(',')?;
    let memory_mib = memory.trim().parse::<u64>().ok()?;
    let vram_bytes = memory_mib.checked_mul(MIB)?;

    GpuInfo::new(name.to_string(), vram_bytes)
}

fn parse_nvidia_smi_free_line(line: &str) -> Option<(u64, u64)> {
    let (name, rest) = line.split_once(',')?;
    let (total, free) = rest.split_once(',')?;
    let total_mib = total.trim().parse::<u64>().ok()?;
    let total_bytes = total_mib.checked_mul(MIB)?;
    GpuInfo::new(name.to_string(), total_bytes)?;

    let free_mib = free.trim().parse::<u64>().ok()?;
    let free_bytes = free_mib.checked_mul(MIB)?;
    Some((total_bytes, free_bytes))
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
    fn requires_twelve_gib_of_vram() {
        assert_eq!(profile_for(MINIMUM_VRAM_BYTES - 1), None);
        assert_eq!(profile_for(8 * GIB), None);
        assert_eq!(profile_for(0), None);
        assert!(profile_for(12 * GIB).is_some());
    }

    #[test]
    fn one_profile_covers_every_supported_card() {
        let twelve = profile_for(12 * GIB).expect("baseline profile");
        assert_eq!(twelve.id, "baseline12");
        assert_eq!(twelve.max_vram_bytes, 10 * GIB);
        assert_eq!(twelve.headroom_bytes, 2 * GIB);
        assert_eq!(twelve.max_references, 1);

        let large = profile_for(24 * GIB).expect("baseline profile");
        assert_eq!(large.id, "baseline12");
        assert_eq!(large.max_vram_bytes, 10 * GIB);
        assert_eq!(large.headroom_bytes, 14 * GIB);
        assert_eq!(large.max_references, 1);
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
    fn parses_free_vram_for_the_largest_gpu() {
        let output = "NVIDIA GeForce RTX 3060, 12288, 9000\r\n\
                      NVIDIA GeForce RTX 4090, 24564, 20000\n";

        assert_eq!(parse_nvidia_smi_free_output(output), Some(20_000 * MIB));
    }

    #[test]
    fn skips_malformed_free_vram_rows() {
        let output = "NVIDIA GeForce RTX 3060, 12288, 9000\n\
                      not a CSV row\n\
                      , 4096, 3000\n\
                      NVIDIA Broken, 1024, not-a-number\n";

        assert_eq!(parse_nvidia_smi_free_output(output), Some(9_000 * MIB));
        assert_eq!(parse_nvidia_smi_free_output(""), None);
        assert_eq!(
            parse_nvidia_smi_free_line("NVIDIA GPU, 18446744073709551615, 0"),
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
    fn rejects_less_than_twelve_gib_before_checking_ram() {
        let gpu = GpuInfo::new("NVIDIA GeForce GTX 1650".to_string(), 4 * GIB).expect("valid GPU");
        let report = report_for_gpu(gpu, Some(32 * GIB));

        assert!(!report.supported);
        assert_eq!(report.profile, None);
        assert_eq!(
            report.blocking.expect("blocking reason").code,
            BlockingCode::InsufficientVram
        );
    }

    #[test]
    fn requires_thirty_two_gib_of_system_ram() {
        let gpu = GpuInfo::new("NVIDIA GeForce RTX 4070".to_string(), 12 * GIB).expect("valid GPU");
        let report = report_for_gpu(gpu.clone(), Some(MINIMUM_RAM_BYTES - 1));

        assert!(!report.supported);
        assert_eq!(report.profile, None);
        assert_eq!(
            report.blocking.expect("blocking reason").code,
            BlockingCode::InsufficientRam
        );

        let unknown = report_for_gpu(gpu, None);
        assert!(!unknown.supported);
        assert_eq!(
            unknown.blocking.expect("blocking reason").code,
            BlockingCode::InsufficientRam
        );
    }

    #[test]
    fn accepts_the_baseline_boundary() {
        let gpu = GpuInfo::new("NVIDIA GeForce RTX 4070".to_string(), 12 * GIB).expect("valid GPU");
        let report = report_for_gpu(gpu, Some(32 * GIB));

        assert!(report.supported);
        assert_eq!(report.blocking, None);
        assert_eq!(report.profile.expect("profile").id, "baseline12");
    }

    #[test]
    fn engine_launch_requires_twelve_gib_of_available_ram() {
        assert!(!engine_ram_is_available(None));
        assert!(!engine_ram_is_available(Some(
            MINIMUM_AVAILABLE_ENGINE_RAM_BYTES - 1
        )));
        assert!(engine_ram_is_available(Some(
            MINIMUM_AVAILABLE_ENGINE_RAM_BYTES
        )));
    }

    #[test]
    fn live_probe_result_is_internally_consistent() {
        let report = probe();

        if report.supported {
            assert!(report.gpu.is_some());
            assert!(report.profile.is_some());
            assert!(report.blocking.is_none());
        } else {
            assert!(report.profile.is_none());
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
        assert_eq!(value["ramBytes"], serde_json::json!(32 * GIB));
        assert!(value["availableRamBytes"].is_null());
        assert_eq!(value["profile"]["id"], "baseline12");
        assert_eq!(value["profile"]["label"], "12 GB");
        assert_eq!(
            value["profile"]["maxVramBytes"],
            serde_json::json!(10 * GIB)
        );
        assert_eq!(
            value["profile"]["headroomBytes"],
            serde_json::json!(2 * GIB)
        );
        assert_eq!(value["profile"]["maxReferences"], 1);
        assert!(value["blocking"].is_null());
    }

    #[test]
    fn serializes_insufficient_vram_as_a_blocking_result() {
        let gpu = GpuInfo::new("NVIDIA GeForce GTX 1650".to_string(), 4 * GIB).expect("valid GPU");
        let report = report_for_gpu(gpu, None);
        let value = serde_json::to_value(&report).expect("serializable report");

        assert_eq!(value["supported"], false);
        assert!(value["profile"].is_null());
        assert!(value["ramBytes"].is_null());
        assert_eq!(value["blocking"]["code"], "insufficientVram");
        assert!(value["blocking"]["message"].is_string());
    }
}
