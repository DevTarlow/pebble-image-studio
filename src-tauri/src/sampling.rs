pub const SAMPLE_METHOD: &str = "euler";
pub const TURBO_SIGMA_PRESET: &str = "qwen-image-2.1-turbo";
pub const TURBO_STEPS: u32 = 8;
pub const TURBO_CFG_SCALE: f64 = 1.0;

/// The official Qwen-Image 2.1 Turbo schedule, including the terminal zero.
pub const TURBO_SIGMAS: [f64; 9] = [
    1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0.0,
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_profile_is_locked_to_the_official_eight_step_schedule() {
        assert_eq!(TURBO_STEPS, 8);
        assert_eq!(TURBO_CFG_SCALE, 1.0);
        assert_eq!(SAMPLE_METHOD, "euler");
        assert_eq!(TURBO_SIGMAS.len(), TURBO_STEPS as usize + 1);
        assert_eq!(TURBO_SIGMAS[0], 1.0);
        assert_eq!(*TURBO_SIGMAS.last().expect("terminal sigma"), 0.0);
    }
}
