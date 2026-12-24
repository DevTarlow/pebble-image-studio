# AGENTS.md — pebble-image-studio

## Project Overview
`pebble-image-studio` is an open-source, local-first desktop image generation and editing studio built with **Tauri v2 (Rust)** and **Vite + React + TypeScript + Tailwind CSS**.

It wraps a bundled `stable-diffusion.cpp` (`sd-server` CUDA) sidecar tuned for **Qwen-Image 2.1 Turbo** on one supported hardware profile: **NVIDIA GPUs with at least 12 GB of VRAM and PCs with at least 32 GB of system RAM**. It is not a broad hardware-compatibility matrix. The profile preserves desktop VRAM and RAM headroom so the PC stays usable while generating.

## Non-Negotiable Architecture Rules

1. **One Hardware Profile**
   - Require at least **12 GiB of dedicated VRAM** and a PC advertised with **32 GB of system RAM** before model downloads and generation. The probe accepts 30 GiB of reported total RAM to allow for firmware reservations on 32 GB machines. Reject 6 GB and 8 GB cards. Cards with more than 12 GB run the same pack.
   - Check live free VRAM before every engine launch. Require at least **8.5 GiB free** for non-reference jobs (text-to-image and transparent PNG) and **10 GiB free** for reference edits, brush/mask edits (which pass an annotated red-highlight reference alongside the dilated mask and feathered pixel-space composite), and the onboarding smoke test: 2 GiB is reserved for the desktop and the remaining budget holds the Q4 weights and diffusion working buffers. Non-reference jobs were measured at `--max-vram 6.5` (8.5 GiB free minus the 2 GiB reserve) on the RTX 3060 12 GB baseline with zero warnings (text-to-image peaked at 7.87–7.96 GB total); one 1024×1024 reference peaks near 10–11 GB total (annotated brush edits measured 9.75–9.94 GiB / 9,983–10,176 MiB total). The launch budget is `min(profile cap or Advanced override, live free VRAM - 2 GiB)`. A manual cap below 8 GiB is allowed only as a diagnostic choice and may still fail. Never remove or silently widen a cap.
   - `pebble-bench --allow-low-vram` may bypass the free-VRAM gate to measure a lower budget. That override belongs only in the developer benchmark; the studio must enforce the gate.
   - Check available system RAM before starting the engine. The current guard requires at least 12 GiB available because the text encoder and offload path run in system RAM; tune this only from benchmark evidence.
   - Keep the 8B Qwen3-VL text encoder on the CPU with `--backend te=cpu`. sd.cpp does not reliably release its GPU residency before the diffusion model loads, and a 12 GB card cannot hold both comfortably.
   - Always launch with `--auto-fit on`, `--max-vram <launch_budget>`, `--flash-attn auto`, `--vae-tiling`, and `--offload-to-cpu`.
   - The default profile cap is 10 GiB, the reference limit is 1, and the supported size presets are the ones in `src/lib/studio.ts`. One 1024×1024 reference already peaks near 11 GiB and takes about 66 s on the baseline; six references took 453 s, triggered engine VRAM-pressure warnings, and are not supported. Change these only after benchmark evidence and a qualification run.
   - Do not expose more than one full-resolution reference without a measured reference-downscaling or token-budget design and a fresh qualification run.
   - Manual cap overrides belong only in the hidden **Advanced** settings tab.

2. **One Model Pack**
   - Ship one pinned pack: Qwen-Image 2.1 Turbo Q4_K_M diffusion, Qwen3-VL-8B Q4_K_M text encoder on the CPU, F16 vision projector, and BF16 VAE.
   - Do not add a Q6, base, or “High Quality” model path without a new hardware qualification and a deliberate product decision. Older `quality` database rows remain readable for history only.
   - Keep Turbo sampling locked to 8 steps, CFG 1.0, Euler, and the official sigmas unless a benchmark and quality review approve a change.
   - Pin the `sd-server` release and CUDA runtime. “Release X or newer” is not a support policy. Every engine or model update must pass the qualification and benchmark checks again.

3. **Sidecar Lifecycle**
   - Start `sd-server` lazily on first generation and keep it warm between runs.
   - Auto-terminate `sd-server` after idle (default **5 minutes**, user-configurable 1–60 minutes in Settings) to release memory.
   - Always wire the header **“Free VRAM”** pill to `unload_model()` for immediate teardown.
   - Always kill the `sd-server` child process on Tauri app exit (`RunEvent::Exit`). Never leave orphaned GPU processes.
   - Run a load-and-generate smoke test before onboarding completes. A machine that cannot load the pack and produce a small valid PNG must not be marked ready.
   - Refuse to start when available RAM or free VRAM is below the guard. Do not take over the user's desktop memory or ignore swap risk.

4. **Storage Separation**
   - **Models Folder:** Defaults to OS app-data (`app_data_dir/models`), user-configurable during onboarding. All model URLs, filenames, sizes, and SHA-256 hashes live in one `models.json` manifest.
   - **Workspace Folder:** User-selected folder containing real `.png` files (preserving RGBA alpha when Transparent PNG is enabled) and a local `studio.db` (SQLite via `rusqlite` bundled). Deleting images moves PNGs to the OS Trash / Recycle Bin via `trash` (falling back to permanent removal only if Trash is unavailable; tests remain isolated in temp dirs). Never trap user images inside opaque app-data blobs.
   - Never delete old model files automatically when the supported pack changes. Tell users which files are no longer used and leave the cleanup decision to them.

5. **Progressive Disclosure UI**
   - Keep the main window clean and single-screen: Header (New Bucket / View Buckets + VRAM/Free VRAM pill + Settings) → Masonry Gallery → Docked Bottom Prompt Bar (collapses to a single chat button; expands on click and while a generation runs).
   - One model, no tier picker, no quantization picker, no Fast/High Quality toggle, and no 6/8 GB messaging.
   - Keep **Brush/Mask Edit** in a focused modal canvas and **`+ LoRA`** in a collapsible drawer.
   - Hidden **Advanced** controls are limited to the manual VRAM cap and a bring-your-own local `sd-server` endpoint. Reveal the tab by clicking the version number five times in Settings. Do not turn the main screen into Automatic1111.
   - Unsupported hardware gets the exact 12 GB / 32 GB requirement and the failing check, not a degraded mode.

6. **Performance And Quality Must Be Measured**
   - Use the developer-only `pebble-bench` binary for speed and memory claims. It must use the real generation path, an isolated workspace, and the same pinned pack.
   - Keep cold and warm runs separate. Compare fixed prompts and seeds. Reference and mask fixtures are synthetic, so they are evidence for memory and engine speed, not for image quality.
   - Adopt a tuning change only when it is repeatable beyond run-to-run variation, preserves the guardrails, and does not visibly hurt output. Never trade desktop safety for a benchmark win.
   - Hardware qualification on a physical 12 GB / 32 GB machine is a release gate. A successful compile or mock-backed test suite does not satisfy it.

## Repo Layout
```text
pebble-image-studio/
├── .github/workflows/    # ci.yml (frontend build/tests + Rust check/test/clippy)
├── public/               # theme-init.js (CSP-safe pre-paint theme sync)
├── src/                  # Vite + React + TypeScript + Tailwind frontend
│   ├── components/       # Gallery, PromptBar, BrushModal, Onboarding, Settings
│   ├── hooks/            # Workspace, generation, engine, model, presence hooks
│   ├── lib/              # Tauri invoke wrappers, types, helpers & Vitest tests
│   └── App.tsx
├── src-tauri/            # Rust backend
│   ├── src/
│   │   ├── hardware.rs   # NVML / nvidia-smi probe, one profile, RAM/VRAM checks
│   │   ├── downloader.rs # Resumable Range downloader + SHA-256 verification
│   │   ├── models.rs     # One pinned pack, disk checks, verified downloads
│   │   ├── sidecar.rs    # sd-server spawn, HTTP client, idle timer, teardown
│   │   ├── generation.rs # Generation path, smoke test, provider request
│   │   ├── benchmark.rs  # Developer-only hardware benchmark harness
│   │   ├── workspace.rs  # SQLite (studio.db), settings/window state + PNG/Trash I/O
│   │   └── main.rs / lib.rs
│   ├── src/bin/pebble-bench.rs
│   ├── models.json       # The pinned Q4 Turbo pack
│   ├── tauri.conf.json
│   ├── tauri.linux.conf.json   # Linux AppImage + deb targets
│   └── tauri.windows.conf.json # Windows NSIS + MSI targets
├── README.md             # User-facing docs, kept current with the build
└── AGENTS.md
```

## Coding And Verification Standards
Rust: Keep Tauri commands thin; put business logic in dedicated modules (`hardware.rs`, `sidecar.rs`, `workspace.rs`, `downloader.rs`, `models.rs`, `generation.rs`). Never block the async runtime with long synchronous I/O. Return structured, user-friendly error messages (missing CUDA driver, OOM, insufficient RAM, insufficient disk, interrupted downloads).

Frontend: Strict TypeScript (no `any` leaks across Tauri IPC). Keep state minimal and predictable.

Verification before finishing any task:

```bash
npm run build
npm test
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
```

Do not claim a phase is done until the builds, tests, and any required hardware qualification for that phase are done.

## Development Flow
- The canonical remote is `origin` at `https://github.com/DevTarlow/pebble-image-studio.git`; work happens on `main`.
- Commit locally after each completed task once the verification commands above pass, using the repo's conventional style (`feat:`, `fix:`, `perf:`, `docs:`) with a body that says what changed and why. Commits are authored as the user; do not add AI attribution or co-author trailers.
- **Never push without being told.** The user pushes, or says "push", when they want local commits on the remote. Committing is always in scope; pushing is not.
- Keep `README.md` current with the build: any change that alters user-facing behavior, requirements, or documented workflows updates the README in the same task. Weave edits into the existing structure and voice instead of rewriting accurate sections. If `README.md` or this file is missing, create it following best practice.
- When adding files that hold local data (workspaces, SQLite catalogs, thumbnail caches, benchmark output, engine binaries, env files), extend `.gitignore` in the same task. Nothing local or secret belongs in the repo.

## Frontend & UI Standards
- Always invoke and follow the `modern-web-guidance` skill whenever creating, modifying, or reviewing HTML, CSS, or frontend UI components; run its `search`/`retrieve` flow before writing ad-hoc UI code. The skill is a local checkout at `.agents/skills/modern-web-guidance/`, which is gitignored and not present in a fresh clone; if it is missing, install it with `npx modern-web-guidance@latest install` or run the same `search`/`retrieve` flow with `npx -y modern-web-guidance@latest`.
- Prioritize native HTML/CSS platform capabilities, semantic markup, and built-in accessibility patterns (e.g. `<dialog>`, popover, landmarks, live regions) before adding custom JavaScript or third-party UI workarounds.

## Scope Guardrails (v1)
In scope: NVIDIA CUDA (Windows & Linux), 12 GB+ VRAM and 32 GB+ RAM, Qwen-Image 2.1 Turbo Q4_K_M, Text-to-Image, single-reference editing, Brush/Mask Edit, Transparent RGBA PNGs, LoRAs, Project Buckets, Local SQLite + real PNGs, resumable HF downloads, one developer benchmark.

Out of scope for v1: 6/8 GB cards, more than one reference image, Q6 or base-model quality modes, AMD Vulkan / macOS Metal, video generation, cloud accounts/telemetry, a built-in upscaler, or a multi-model marketplace.
