# AGENTS.md — pebble-image-studio

## Project Overview
`pebble-image-studio` is an open-source, local-first desktop image generation and editing studio built with **Tauri v2 (Rust)** and **Vite + React + TypeScript + Tailwind CSS**.

It wraps a bundled `stable-diffusion.cpp` (`sd-server` CUDA) sidecar tuned for **Qwen-Image 2.1** on consumer NVIDIA GPUs (6 GB – 12 GB+ VRAM), with hard VRAM guardrails that always preserve **1–2 GB of desktop headroom** so users can keep using their PC normally while generating.

---

## Non-Negotiable Architecture Rules

1. **VRAM Safety First**
   - Always launch `sd-server` with `--auto-fit on`, `--max-vram <tier_cap>`, `--flash-attn auto` (or `--diffusion-fa`), and `--vae-tiling`.
   - Enforce hardware tiers automatically from detected VRAM:
     - **6 GB:** `--max-vram 4.5`–`5.0`, default `Q4_K`, max 2 ref images.
     - **8 GB:** `--max-vram 6.0`–`6.5`, default `Q4_K`, max 4 ref images.
     - **12–15 GB:** `--max-vram 9.5`–`10.0`, default `Q4_K`, max 6 ref images. A 12 GB card cannot hold the Q6 Turbo diffusion model plus the 8 B Qwen3-VL GGUF text encoder; Q6 OOMs during prompt encoding.
     - **16 GB+:** `--max-vram 9.5`–`10.0`, default `Q6_K` (fallback `Q4_K`), max 6 ref images.
   - Never silently remove VRAM caps. Overrides belong only in the hidden **Advanced** settings tab.

2. **Sidecar Lifecycle**
   - Start `sd-server` lazily on first generation and keep it warm between runs.
   - Auto-terminate `sd-server` after **5 minutes of idle** to release VRAM.
   - Always wire the header **"Free VRAM"** pill to `unload_model()` for immediate teardown.
   - Always kill the `sd-server` child process on Tauri app exit (`RunEvent::Exit`). Never leave orphaned GPU processes.

3. **Storage Separation**
   - **Models Folder:** Defaults to OS app-data (`app_data_dir/models`), user-configurable during onboarding. All model URLs, filenames, and SHA-256 hashes must live in a single `models.json` manifest.
   - **Workspace Folder:** User-selected folder containing real `.png` files (preserving RGBA alpha when Transparent PNG is enabled) and a local `studio.db` (SQLite via `rusqlite` bundled). Never trap user images inside opaque app-data blobs.

4. **Progressive Disclosure UI**
   - Keep the main window clean and single-screen (BYOK Studio style): Header (Bins + VRAM/Free VRAM pill + Settings) → Masonry Gallery → Docked Bottom Prompt Bar.
   - Default to **Qwen-Image-2.1-Turbo** (`8` steps, `CFG 1.0`, `Euler`, official Turbo `--sigmas`). Base model is an optional "High Quality / Slow" toggle downloaded on demand.
   - Keep **Brush/Mask Edit** in a focused modal canvas, **`+ LoRA`** in a collapsible drawer, and **BYO Local Endpoint / 10-ref unlock / manual VRAM cap** in the hidden **Advanced** tab. Reveal that tab by clicking the version number five times in Settings. Do not turn the main screen into Automatic1111.

---

## Repo Layout
```text
pebble-image-studio/
├── src/                  # Vite + React + TypeScript + Tailwind frontend
│   ├── components/       # Gallery, PromptBar, BrushModal, Onboarding, Settings
│   ├── lib/              # Tauri invoke wrappers & types
│   └── App.tsx
├── src-tauri/            # Rust backend
│   ├── src/
│   │   ├── hardware.rs   # NVML / nvidia-smi probe & tier assignment
│   │   ├── downloader.rs # Resumable Range downloader + SHA-256 verification
│   │   ├── sidecar.rs    # sd-server spawn, HTTP client, 5m idle timer, teardown
│   │   ├── workspace.rs  # SQLite (studio.db) + PNG file I/O
│   │   └── main.rs / lib.rs
│   ├── models.json       # Centralized HF repos, filenames, and SHA-256 hashes
│   └── tauri.conf.json
└── AGENTS.md
Coding & Verification Standards
Rust: Keep Tauri commands thin; put business logic in dedicated modules (hardware.rs, sidecar.rs, workspace.rs, downloader.rs). Never block the async runtime with long synchronous I/O. Return structured, user-friendly error messages (especially for missing CUDA drivers, OOM, or interrupted downloads).

Frontend: Strict TypeScript (noImplicitAny, no any leaks across Tauri IPC). Keep state minimal and predictable.

Verification before finishing any task:

Frontend: npm run build (must pass TypeScript + Vite build cleanly).

Rust: cargo check --manifest-path src-tauri/Cargo.toml (and cargo test for unit-tested modules).

Never claim a phase is done until both compile without errors.

Scope Guardrails (v1)
In scope: NVIDIA CUDA (Windows & Linux), Qwen-Image 2.1 Turbo + Base, Text-to-Image, Multi-Reference Editing, Brush/Mask Edit, Transparent RGBA PNGs, LoRAs, Project Bins, Local SQLite + real PNGs, Resumable HF downloads, hidden Advanced BYO endpoint.

Out of scope for v1: Video generation, AMD Vulkan / macOS Metal backends, cloud accounts/telemetry, built-in upscalers, or multi-model marketplaces.
