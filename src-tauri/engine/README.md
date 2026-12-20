# Bundled engine sidecar

Pebble launches `stable-diffusion.cpp`'s `sd-server` as a local child process.
The executable and any runtime libraries it needs belong in this folder.

The app looks for the engine in this order:

1. The path in `PEBBLE_SD_SERVER` (development and diagnostic override).
2. `engine/sd-server` or `engine/sd-server.exe` next to the installed app's
   resources.
3. In debug builds only, this folder or `src-tauri/binaries/`.

Large engine binaries are intentionally not checked into this repository.
Release packaging must stage them here before running the Tauri build:

This integration is pinned to `stable-diffusion.cpp` release
`master-1260-4aaf34b` (December 2026). Qwen-Image 2.1 support is required;
older builds do not expose the reported server API and model flags. A newer
engine is not supported automatically: run the studio and `pebble-bench`
qualification before changing this pin.

- **Windows x64 CUDA:** the official `sd-server` CUDA 12 archive plus the
  companion CUDA runtime archive from the
  [stable-diffusion.cpp releases](https://github.com/leejet/stable-diffusion.cpp/releases).
  Keep `sd-server.exe` and the CUDA DLLs together in this folder.
- **Linux x64 CUDA:** the upstream project publishes CPU, Vulkan, and ROCm
  archives but not a CUDA archive. Build `sd-server` with `-DSD_CUDA=ON` using
  the [build guide](https://github.com/leejet/stable-diffusion.cpp/blob/master/docs/build.md)
  and copy the executable plus its shared libraries into this folder.

The app prepends this folder to the engine's library search path (`PATH` on
Windows, `LD_LIBRARY_PATH` on Linux), so bundled CUDA and ggml libraries are
found without changing system settings.

The engine receives the profile guardrails on every launch:

```text
--backend te=cpu --auto-fit on --max-vram <profile cap in GiB> --flash-attn auto --vae-tiling --offload-to-cpu
```

Attached LoRAs are staged into `<models folder>/loras` and the engine is launched
with `--lora-model-dir` pointing there. It accepts only the catalog IDs reported
for that directory, so the app copies selected `.safetensors` files into it and
sends the staged filename in the structured LoRA request.

It listens only on `127.0.0.1` on an ephemeral port and is stopped after five
minutes of idleness, by the Free VRAM command, or when the app exits.
