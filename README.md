<p align="center">
  <img src="src-tauri/icons/128x128.png" alt="Pebble Image Studio icon" width="96" height="96" />
</p>

<h1 align="center">Pebble Image Studio</h1>

> [!WARNING]
> Pebble Image Studio is in its first beta release (**v0.1.0**), so expect rough edges and active changes. Currently only **Linux x64** builds (AppImage and `.deb`) are available on the [Releases](https://github.com/DevTarlow/pebble-image-studio/releases) page — the Windows build has not been finished or tested yet.

Pebble Image Studio is a local desktop app for generating and editing images with Qwen-Image 2.1 Turbo. It is built with Tauri v2 (Rust) and Vite + React + TypeScript, and runs a local [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) `sd-server` process for you.

Everything stays on your PC. Your images are real PNG files in a workspace folder you pick, tracked by a local `studio.db` SQLite database. There are no accounts, cloud uploads, or telemetry. It is a focused v1 build, so the hardware target and model setup are kept tight on purpose.

### Demo video

[![Watch the 3-minute Pebble Image Studio demo on YouTube](docs/screenshots/demo-video-thumb.jpg)](https://youtu.be/QAQ38jlmjeQ)

*Recorded live on an RTX 3060 12 GB — real-time text-to-image generation, Brush/Mask Edit with the before/after slider, single-reference editing, project buckets, and one-click Free VRAM.*

![Pebble Image Studio gallery in dark mode showing generated images, the open View Buckets bar, filters, and the bottom prompt bar](docs/screenshots/gallery.jpg)

![Pebble Image Studio gallery in light mode showing the Prompt Helpers popover with lighting, framing, and style chips](docs/screenshots/gallery-light-helpers.jpg)

## Supported hardware

You need:

- An NVIDIA GPU with at least **12 GB of dedicated VRAM** and a working driver.
- At least **32 GB of system RAM**.
- Linux x64 with a desktop session (Windows 10/11 x64 support is planned, but Windows builds have not been finished or tested yet).
- Enough free disk space for the model pack and download headroom.

Cards with more than 12 GB of VRAM run the same pack. The RAM check leaves room for firmware-reserved memory, so a PC sold as 32 GB should pass even if your OS reports slightly less.

Those totals are the floor. Before loading the model, Pebble also checks live free VRAM, available system RAM, and disk space. Pebble always holds back **2 GB** for your desktop and requires at least **8.5 GB of free VRAM** for text-to-image and transparent PNGs, or **10 GB of free VRAM** for reference edits, brush edits, and onboarding's smoke test. If another app is holding too much memory, Pebble stops and tells you how much is free and how much more to clear so your PC doesn't start swapping or run out of memory. Close other GPU-heavy apps and try again.

## Model profile

Every install uses the same pinned Qwen-Image 2.1 Turbo pack:

- Qwen-Image 2.1 Turbo diffusion at Q4_K_M.
- Qwen3-VL-8B text encoder at Q4_K_M (runs on the CPU).
- F16 vision projector and BF16 VAE.
- 8 steps, CFG 1.0, Euler, and the official Turbo sigmas.

Each file is pinned by repository, revision, size, and SHA-256 hash in `src-tauri/models.json`. The `sd-server` release is pinned too, so any engine, CUDA runtime, or model update has to pass the benchmark and qualification checks again before shipping.

## Sample outputs

Both generated locally on an RTX 3060 12 GB with the pinned Qwen-Image 2.1 Turbo pack (1024×1024, 8 steps):

| Standard text-to-image | Transparent RGBA PNG |
| :---: | :---: |
| ![Crab walking on the beach, close-up view with blurry background](docs/screenshots/sample-crab.jpg) | ![Transparent PNG cutout of a goat standing on a rock](docs/screenshots/sample-goat-transparent.png) |
| *"crab walking on the beach close up view, blurry background"* | *"goat standing on a rock in the desert"* (transparent output) |

## Features

- First-run onboarding walks through the hardware check, workspace and models folder setup (showing free drive space vs the required pack size before downloading), a resumable SHA-256-verified download (with Pause/Resume support), and a live-reported load-and-generate smoke test before marking the app ready.
- Text-to-image generation, single-reference editing, transparent PNG output, persistent LoRA attachments, optional fixed seed locking, 1×/2×/4× sequential variations, and a focused Brush/Mask editor (with a red highlight overlay, scaled brush cursor, undo/redo, zoom/pan, keyboard shortcuts, and a Stop button) that sends an annotated reference alongside the mask, blends edits back over the untouched original pixels, and saves results as linked child images with embedded `pebble` PNG metadata.
- A masonry gallery with image metadata, search (by prompt or seed), and quick filters (Starred, Transparent, Brush edits) with filtered counts (`X of Y`). It shows 36 images per page (6 x 6) with Prev and Next controls below the grid. Starred images always stay at the top of the gallery. You can switch thumbnail size (small, medium, large), switch sort order (newest, oldest, or custom), open the workspace folder directly from the toolbar, right-click any card for quick actions, and drag images (or press Alt+Arrow keys) to reorder them directly; Pebble remembers your layout and saves custom positions in `studio.db`. Multi-select lets you select the page, move images to a bucket, or move them to your Trash / Recycle Bin in bulk using a single database transaction.
- Project buckets via the View Buckets bar under the header. Click a bucket to filter, or drag one image or a whole selection onto a bucket to file it. Drop onto All images to pull it back out. Cards show their bucket name at rest and a star toggle on hover.
- Quick actions in the gallery, context menu, and lightbox to copy the PNG, prompt, or seed, reveal the PNG in your file manager, save a copy elsewhere, star favorites, browse previous/next images with arrow keys, inspect transparent PNGs over Checker/Light/Dark backdrops, compare brush edits before/after with a draggable split slider, jump back to a brush edit's parent image, reuse a prompt (with or without its locked seed), generate again with a fresh random seed, add an image as a reference, move deleted images safely to your Trash / Recycle Bin, or jump into brush editing.
- A collapsible prompt bar that shrinks to a floating chat button when you want more room for the gallery (press `Ctrl+K` / `Cmd+K` or `/` to jump right in, `Esc` to close popovers, clear selection, or collapse drawers). It starts expanded on first launch, remembers your choice and window size/position, saves prompt drafts in local storage, opens automatically when a generation runs or you reuse a prompt, keeps the prompt box editable while generating so you can draft the next prompt, shows color-coded plain-language progress steps with live step-by-step projection previews, pops up a result dialog (with a variation thumbnail strip, quick bucket selector, **Generate again**, and partial-save reporting if a 2×/4× batch stops early) when a generation succeeds or fails, and includes a **Helpers** popover (natural-language detail chips, mode-aware starters, and recent prompts with per-item remove and Clear-all confirmation) plus a Stop button next to Generate. Smooth transitions across drawers, popovers, tabs, dialogs, and gallery browsing respect reduced-motion preferences.
- Automatic memory management for `sd-server`. It starts lazily on your first generation, keeps the text encoder on the CPU, caps VRAM to keep your desktop usable, shuts down after an idle timeout you can configure in Settings (default five minutes, 1–60 minutes), responds to the Free VRAM pill in the header, and closes when you quit the app.
- Settings lets you open another existing workspace or create a new empty one, and change the models folder. Opening or creating a workspace leaves the previous folder on disk with its images, buckets, and `studio.db`; nothing is merged or imported. The models folder can point at a new location, where Pebble shows what is missing and can download and verify the pinned pack without moving or deleting the old files. Settings also lets you switch Appearance between **System**, **Light**, and **Dark**, shows live free VRAM and available RAM alongside **Copy diagnostics** and **Open engine log** buttons, opens either folder, lets you rename or delete buckets, and hides Advanced settings for a manual VRAM cap override or a custom local `sd-server` endpoint (details below).

![Pebble Image Studio image details modal in dark mode showing a transparent PNG over the Checker backdrop, prompt metadata, bucket selector, and quick actions](docs/screenshots/image-details.jpg)

![Pebble Image Studio Brush Edit modal in light mode showing the brush/eraser toolbar, size slider, undo/redo controls, and edit instruction input](docs/screenshots/brush-edit.jpg)

## Measured baseline

The pinned Q4 pack was measured on 2026-12-19 on the baseline RTX 3060 12 GB with a fresh desktop session and the normal 10 GB free-VRAM guard turned on.

| Case | Time | Peak total VRAM |
| --- | ---: | ---: |
| Text-to-image, 1024×1024 | 28.5 s | 7.0 GB |
| Text-to-image, 1344×768 | 26.2 s | 7.0 GB |
| Transparent PNG, 1024×1024 | 27.6 s | 7.0 GB |
| One 1024×1024 reference | 65.6 s | 11.0 GB |
| Mask edit, 1024×1024 | 30.2 s | 6.6 GB |

One 1024×1024 reference already peaks at 11.0 GB on a 12 GB card, which is why v1 keeps reference editing to one image per generation. The benchmark uses synthetic reference and mask images, so treat those numbers as speed and VRAM data, not a test of edit quality.

## Development requirements

- Node.js 20 or newer and a current stable Rust toolchain.
- The [Tauri v2 system prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform.
- `sd-server` from stable-diffusion.cpp `master-1260-4aaf34b` (the pinned release).

## Getting started

```bash
npm install
```

Before packaging, stage `sd-server` and its runtime libraries in `src-tauri/engine/`. See [src-tauri/engine/README.md](src-tauri/engine/README.md) for the Windows CUDA archives and Linux CUDA build steps. Large engine binaries stay out of Git.

During development, you can point straight at an engine binary outside the repo:

```bash
export PEBBLE_SD_SERVER=/absolute/path/to/sd-server
npm run tauri dev
```

On first launch, onboarding checks your hardware, live memory, and disk space. Pick a workspace folder and a models folder, let it download the model pack, and it finishes with a quick smoke test (load the pack, encode a prompt, generate a small image, shut the engine back down). Setup only completes if that smoke test passes.

You can manage both locations later from **Settings → General**. **Open workspace…** loads a folder that already contains `studio.db` and shows its image and bucket counts, including missing files, before switching. **New workspace…** creates a fresh workspace only in an empty folder, so it starts with no images or buckets. The previous workspace stays where it is and can be opened again. To move a workspace yourself, close Pebble, move the whole folder (including `studio.db` and `.thumbs`), then open it from Settings at the new path.

**Change folder…** under Models selects a new models folder. Pebble checks for the required pack there and unloads the built-in engine before switching. If files are missing or need verification, Settings shows the required files and a download button; the download is resumable and checks every file's SHA-256 hash before it counts as ready. Built-in generation waits until the pack is verified. Files in the old models folder are left alone. The custom endpoint is unaffected by the local models folder.

## Developer benchmark

`pebble-bench` runs the same engine, model pack, sidecar, and generation path as the app, writing into an isolated folder with no uploads. You need a working GPU and the model pack already downloaded.

Close other GPU-heavy apps first. The 10 GB free-VRAM guard applies here too.

```bash
cargo run --manifest-path src-tauri/Cargo.toml --bin pebble-bench -- \
  --out ./pebble-benchmark \
  --runs 3
```

Options:

- `--models-dir <path>` overrides the models folder from Pebble Settings (by default it reads `settings.json` from the Pebble app config).
- `--engine <path>` selects `sd-server` (otherwise `PEBBLE_SD_SERVER` or `src-tauri/engine/` is used).
- `--lora <path>` adds one LoRA case at weight 1.0.
- `--runs <n>` sets repetitions per case (1-20).
- `--allow-low-vram` is a diagnostic override for the 10 GB free-VRAM guard. Use it only to test lower VRAM budgets (it can OOM). The studio app never uses it.

Results go to `report.json` alongside the generated images, fixtures, and `engine-runtime/sd-server.log`. The report covers hardware info, model plan, cold and warm run times, progress stages where exposed, peak VRAM, peak system RAM, and any failures. Reference and mask images are synthetic, so use them for timing and memory checks only. Compare changes with fixed prompts and seeds across multiple runs.

## Verification and packaging

```bash
npm run build
npm test
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets
```

GitHub Actions (`.github/workflows/ci.yml`) runs these checks automatically on pushes to `main` and pull requests. Clean builds and tests only get you part of the way. Before a release, the 12 GB / 32 GB pack still needs a run on real hardware with `pebble-bench` and the full feature and stability checklist.

To build release installers, stage the matching OS engine binaries in `src-tauri/engine/` first and run:

```bash
npm run tauri:build:linux   # AppImage + .deb (Linux CUDA engine)
npm run tauri:build:windows # NSIS + MSI (Windows CUDA engine)
```

Tauri bundles `src-tauri/engine/` as a resource. The app still honors `PEBBLE_SD_SERVER` as a diagnostic override, and engine logs go to `engine-runtime/sd-server.log` inside the app data folder.

## Hidden Advanced settings

The main UI stays simple on purpose, with a couple of diagnostic options tucked into a hidden tab:

1. Open **Settings** from the gear button in the header.
2. Click **Version 0.1.0** at the bottom of the General tab five times.
3. Open the **Advanced** tab.

It hides itself again the next time you open Settings.

- **VRAM cap override** replaces the default `--max-vram` limit. The engine still launches with `--auto-fit on`, `--flash-attn auto`, `--vae-tiling`, and a hard cap, clamped to live free VRAM minus a 2 GiB safety reserve on every launch.
- **Custom endpoint** sends generation requests to an `sd-server`-compatible endpoint you provide. Local model checks, downloads, VRAM guardrails, and LoRA attachments are skipped in this mode. The server needs to run a compatible Qwen-Image 2.1 model and handle its own VRAM. Prompts and reference images go to the address you enter, so stick to a trusted local endpoint.
- **Reset app** returns Pebble to first-run onboarding as a new user for dev testing. It clears saved workspace selection, advanced overrides, the idle timeout, and UI preferences while keeping your workspace PNGs, `studio.db`, models folder path, and downloaded model files untouched. Onboarding simulates the model download step (including Pause/Resume) so you don't have to download models again, then runs the normal startup check when you finish.

Changing either stops the built-in engine so the new setting applies on your next generation. Both are saved in `settings.json` with your workspace and models folder choices.

## Project guidance

See [AGENTS.md](AGENTS.md) for architecture rules, memory guardrails, benchmark policy, and contribution conventions.

## License

MIT. See [LICENSE](LICENSE) for the full text.
