# Pebble Image Studio

Pebble Image Studio is a local-first desktop studio for generating and editing
images with Qwen-Image 2.1 on consumer NVIDIA GPUs. It is built with Tauri v2
(Rust) and Vite + React + TypeScript, and drives a local
[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)
`sd-server` instance.

Everything runs on your PC. Images are real PNG files in a workspace folder you
choose, catalogued by a local `studio.db` SQLite database. There are no
accounts, cloud uploads, or telemetry.

## Features

- Hardware-aware tiers for 6 GB, 8 GB, and 12 GB+ NVIDIA GPUs, with VRAM caps
  that preserve desktop headroom.
- 12–15 GB cards run Qwen-Image 2.1 Turbo at Q4_K because the Q6 diffusion model
  plus the Qwen3-VL-8B text encoder does not fit in 12 GB of VRAM; 16 GB+ cards
  use Q6_K.
- First-run onboarding with folder selection and resumable, SHA-256-verified
  model downloads from pinned Hugging Face sources.
- Qwen-Image 2.1 Turbo by default (8 steps, CFG 1.0, Euler, official sigmas),
  with an on-demand High Quality base model.
- Text-to-image generation, reference-image chips, transparent PNG output,
  project bins, and a masonry gallery with image metadata.
- Focused Brush/Mask editing that creates a linked child image, and a
  collapsible LoRA drawer with per-LoRA weight sliders.
- A managed `sd-server` sidecar that starts lazily, sleeps after five minutes
  idle, frees VRAM on demand, and is stopped when the app exits.
- Hidden Advanced settings for manual VRAM-cap overrides, the 10-reference
  unlock, and a bring-your-own local `sd-server` endpoint.

## Requirements

- Windows 10/11 x64 or Linux x64 with a desktop session.
- An NVIDIA GPU with at least 6 GB VRAM and a CUDA-capable NVIDIA driver.
- Node.js 20 or newer and a current stable Rust toolchain.
- The
  [Tauri v2 system prerequisites](https://v2.tauri.app/start/prerequisites/)
  for your platform.
- A compatible `sd-server` from stable-diffusion.cpp
  `master-1260-4aaf34b` or newer. Qwen-Image 2.1 support and the server API used
  by this app are required.

## Getting started

```bash
npm install
```

Place `sd-server` and its runtime libraries in `src-tauri/engine/` before
packaging. See
[src-tauri/engine/README.md](src-tauri/engine/README.md) for the Windows CUDA
archives and Linux CUDA build steps. Large engine binaries are intentionally
not committed to Git.

For development you can point at an engine outside the repository instead:

```bash
export PEBBLE_SD_SERVER=/absolute/path/to/sd-server
npm run tauri dev
```

On first launch, onboarding checks the GPU, asks for a workspace and models
folder, and downloads the required model files. The model manifest in
`src-tauri/models.json` pins the repositories, revisions, filenames, and
SHA-256 hashes.

## Verification

```bash
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets
```

To create release installers, stage the engine first and then run:

```bash
npm run tauri build
```

The engine folder is bundled as a Tauri resource. The app also accepts
`PEBBLE_SD_SERVER` as a diagnostic override. Engine logs are written to the app
data folder under `engine-runtime/sd-server.log`.

## Hidden Advanced settings

The main studio stays deliberately simple. To reveal the Advanced tab:

1. Open **Settings** with the gear button in the header.
2. Click **Version 0.1.0** at the bottom of the General tab five times.
3. Open the **Advanced** tab.

The tab is hidden again each time Settings is opened.

Advanced controls:

- **VRAM cap override** — replaces the tier's automatic `--max-vram` value.
  The engine still launches with `--auto-fit on`, `--flash-attn auto`,
  `--vae-tiling`, and a hard VRAM cap.
- **10-reference unlock** — raises the app-side reference limit to 10 for
  all tiers. This can use considerably more VRAM.
- **Custom endpoint** — sends generation requests to an `sd-server`-compatible
  endpoint you supply. Local model checks, local model downloads, the app's
  VRAM guardrails, and LoRA attachments do not apply in this mode. The endpoint
  must serve a compatible Qwen-Image 2.1 model and manage its own VRAM.
  Prompts and reference images are sent to the address you enter, so use a
  trusted local endpoint.

Changing the endpoint or VRAM cap stops the built-in engine so the new route or
limit is used on the next generation. Advanced settings are stored in the
app's `settings.json`, alongside workspace and models-folder choices.

## Project guidance

See [AGENTS.md](AGENTS.md) for the architecture rules, VRAM guardrails, and
contribution conventions.
