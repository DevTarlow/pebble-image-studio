use crate::workspace::GenerationMode;

pub const SAMPLE_METHOD: &str = "euler";
pub const TURBO_SIGMA_PRESET: &str = "qwen-image-2.1-turbo";
pub const TURBO_STEPS: u32 = 8;
pub const TURBO_CFG_SCALE: f64 = 1.0;

/// The official Qwen-Image 2.1 Turbo schedule, including the terminal zero.
pub const TURBO_SIGMAS: [f64; 9] = [
    1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0.0,
];

pub const QUALITY_STEPS: u32 = 40;
pub const QUALITY_CFG_SCALE: f64 = 4.0;

pub fn steps(mode: GenerationMode) -> u32 {
    match mode {
        GenerationMode::Turbo => TURBO_STEPS,
        GenerationMode::Quality => QUALITY_STEPS,
    }
}

pub fn cfg_scale(mode: GenerationMode) -> f64 {
    match mode {
        GenerationMode::Turbo => TURBO_CFG_SCALE,
        GenerationMode::Quality => QUALITY_CFG_SCALE,
    }
}

pub fn custom_sigmas(mode: GenerationMode) -> Option<Vec<f64>> {
    match mode {
        GenerationMode::Turbo => Some(TURBO_SIGMAS.to_vec()),
        GenerationMode::Quality => None,
    }
}

pub fn sigma_preset(mode: GenerationMode) -> Option<&'static str> {
    match mode {
        GenerationMode::Turbo => Some(TURBO_SIGMA_PRESET),
        GenerationMode::Quality => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turbo_is_locked_to_the_official_eight_step_schedule() {
        assert_eq!(steps(GenerationMode::Turbo), 8);
        assert_eq!(cfg_scale(GenerationMode::Turbo), 1.0);
        assert_eq!(SAMPLE_METHOD, "euler");
        assert_eq!(
            custom_sigmas(GenerationMode::Turbo)
                .expect("turbo sigmas")
                .len(),
            9
        );
        assert_eq!(
            sigma_preset(GenerationMode::Turbo),
            Some("qwen-image-2.1-turbo")
        );
    }

    #[test]
    fn quality_uses_a_longer_plain_euler_run() {
        assert_eq!(steps(GenerationMode::Quality), 40);
        assert_eq!(cfg_scale(GenerationMode::Quality), 4.0);
        assert_eq!(custom_sigmas(GenerationMode::Quality), None);
        assert_eq!(sigma_preset(GenerationMode::Quality), None);
    }
}
