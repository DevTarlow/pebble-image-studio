# Pebble Image Studio

Pebble Image Studio is a local-first desktop studio for generating and editing
images with Qwen-Image 2.1. It is built with Tauri v2 (Rust) and Vite + React +
TypeScript, and drives a managed local
[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)
`sd-server` instance.

Everything runs on your PC. Images are real PNG files in a workspace folder you
choose, catalogued by a local `studio.db` SQLite database. There are no
accounts, cloud uploads, or telemetry.

## Supported hardware

Pebble v1 supports one hardware profile:

- An NVIDIA GPU with at least **12 GB of dedicated VRAM** and a working driver.
- At least **32 GB of system RAM**.
- Windows 10/11 x64 or Linux x64 with a desktop session.
- Enough free disk space for the model pack and download headroom.

8 GB and 6 GB cards are not supported. More than 12 GB of VRAM uses the same
profile until a different pack has been qualified.

The installed totals are the minimum. Before loading the model, Pebble also
checks live free VRAM, live available system RAM, and disk space. If another
application is holding too much memory, it stops with an explanation rather
than swapping or running out of memory.

Loading the model requires at least **10 GB of free VRAM**: 2 GB is kept as
desktop headroom and the remaining budget must be enough for the Q4 weights and
diffusion working buffers. Close other GPU-heavy applications if Pebble reports
that VRAM is unavailable.

The RAM check allows for firmware-reserved memory, so a machine sold as 32 GB
should pass even when the OS reports slightly less total memory.

## Model profile

The v1 pack is pinned to one tested recipe:

- Qwen-Image 2.1 Turbo diffusion at Q4_K_M.
- Qwen3-VL-8B text encoder at Q4_K_M on the CPU.
- F16 vision projector and BF16 VAE.
- 8 steps, CFG 1.0, Euler, and the official Turbo sigmas.

The Q6 Turbo, base model, and High Quality modes are not part of v1. All
supported cards use this one pack. Model files are pinned by repository,
revision, size, and SHA-256 in `src-tauri/models.json`.

The engine release is pinned. Updating the engine, CUDA runtime, or model pack
requires the qualification tests below to pass again; "release X or newer" is
not treated as supported.

## Features

- First-run onboarding for the hardware check, workspace and models folders,
  resumable SHA-256-verified model download, and a real load-and-generate smoke
  test before setup completes.
- Text-to-image generation, one-reference editing, transparent PNG output, LoRA
  attachments, project buckets, and a masonry gallery with image metadata.
- A View Buckets bar under the header: click a bucket to filter the gallery, or
  drag images (or a whole selection) onto a bucket to file them there. Dropping
  on All images takes them out of their bucket. Cards show their bucket name
  while at rest.
- Gallery and lightbox actions for copying the PNG to the clipboard, reusing a
  prompt, adding an image as a reference, and brush editing.
- A Stop button next to Generate cancels an in-flight generation. The prompt
  bar collapses to a single chat button for more gallery room and expands on
  click, opening itself while a generation runs. Gallery view controls switch
  thumbnail size (small, medium, large) and sort order (newest or oldest
  first), and the choice is remembered between sessions. The gallery shows
  36 images per page (6 x 6) with Prev and Next controls below the grid.
- Focused Brush/Mask editing that creates a linked child image.
- A managed `sd-server` sidecar that starts lazily, keeps the text encoder on
  the CPU, caps VRAM with desktop headroom, sleeps after five minutes idle,
  frees VRAM on demand, and is stopped when the app exits.
- Hidden Advanced settings for a manual VRAM-cap override and a bring-your-own
  local `sd-server` endpoint.

## Measured baseline

On 2026-12-19 the pinned Q4 pack was measured on the baseline RTX 3060 12 GB
with a fresh desktop session. The app's normal 10 GB free-VRAM guard was
active.

| Case | Time | Peak total VRAM |
| --- | ---: | ---: |
| Text-to-image, 1024×1024 | 28.5 s | 7.0 GB |
| Text-to-image, 1344×768 | 26.2 s | 7.0 GB |
| Transparent PNG, 1024×1024 | 27.6 s | 7.0 GB |
| One 1024×1024 reference | 65.6 s | 11.0 GB |
| Mask edit, 1024×1024 | 30.2 s | 6.6 GB |

Six 1024×1024 references took **453 s**, peaked at **11.3 GB**, and logged
engine VRAM-pressure failures before eventually returning an image. That is
not a supported experience on this profile, so v1 accepts one reference image
per generation. Supporting more references needs reference downscaling or a
token-budget design followed by a new run of this benchmark. The benchmark's
synthetic reference images are useful for this memory and time evidence, not
for judging edit quality.

## Development requirements

- Node.js 20 or newer and a current stable Rust toolchain.
- The [Tauri v2 system prerequisites](https://v2.tauri.app/start/prerequisites/)
  for your platform.
- `sd-server` from stable-diffusion.cpp
  `master-1260-4aaf34b` (the pinned release), including the server API used by
  this app.

## Getting started

```bash
npm install
```

Stage `sd-server` and its runtime libraries in `src-tauri/engine/` before
packaging. See
[src-tauri/engine/README.md](src-tauri/engine/README.md) for the Windows CUDA
archives and Linux CUDA build steps. Large engine binaries are intentionally
not committed to Git.

For development you can point at an engine outside the repository instead:

```bash
export PEBBLE_SD_SERVER=/absolute/path/to/sd-server
npm run tauri dev
```

On first launch, onboarding checks hardware, live memory, and disk space,
asks for a workspace and models folder, downloads the one model pack, and then
runs a smoke test. The smoke test loads the pack, encodes a prompt, generates
a small image, and shuts the engine down. If it fails, setup does not report
success.

## Developer benchmark

The benchmark binary uses the same engine, model pack, sidecar, and generation
path as the studio. It writes into an isolated folder and never uploads
anything. It requires a working GPU and an already-downloaded model pack.
Reference and mask images are synthetic, so use those cases for memory and
speed evidence, not for judging image quality.

Close other GPU-heavy applications first. The studio's 10 GB free-VRAM launch
guard applies to the benchmark too.

```bash
cargo run --manifest-path src-tauri/Cargo.toml --bin pebble-bench -- \
  --out ./pebble-benchmark \
  --runs 3
```

Useful options:

- `--models-dir <path>` overrides the models folder saved in Pebble Settings.
  Without it, the harness reads `settings.json` from the Pebble app config.
- `--engine <path>` selects `sd-server`; otherwise `PEBBLE_SD_SERVER` or
  `src-tauri/engine/` is used.
- `--lora <path>` adds one LoRA case at weight 1.0.
- `--runs <n>` controls repetitions (1–20).
- `--allow-low-vram` is a diagnostic override for the 10 GB free-VRAM guard.
  It is only for characterizing a lower budget and may end in OOM. The studio
  never uses it.

The harness writes `report.json` plus the generated images and fixtures. It
records hardware, the model plan, cold and warm durations, engine progress
stages where exposed, peak VRAM, peak system RAM, failures, and the engine log
under `engine-runtime/sd-server.log`. Use fixed prompts and seeds to compare a
change. Do not change the profile on the strength of a single run.

## Verification

```bash
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets
```

Compilation and mock-backed tests are not hardware qualification. The 12 GB /
32 GB pack must also be measured on a real machine with the benchmark and the
full feature and stability checklist before a release.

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

- **VRAM cap override** — replaces the profile's automatic `--max-vram` value.
  The engine still launches with `--auto-fit on`, `--flash-attn auto`,
  `--vae-tiling`, and a hard VRAM cap. On every launch the app caps that value
  at live free VRAM minus a 2 GiB safety reserve, so the engine streams and
  offloads weights when the desktop or other apps are already using VRAM.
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

See [AGENTS.md](AGENTS.md) for the architecture rules, memory guardrails,
benchmark policy, development flow, and contribution conventions.
