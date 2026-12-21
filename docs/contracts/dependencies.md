# Desktop dependencies and data boundaries

The checked-in npm and Cargo lockfiles constrain development builds. The Windows host uses Node.js 24.14.0, npm 11.9.0 and Rust 1.94.1. The alternative Windows development build uses the Rust image digest recorded in the developer Dockerfile. The release pipeline will have its own native Windows qualification.

| Dependency | Locked release | License | Use |
| --- | --- | --- | --- |
| Electron | 45.4.1 | MIT, with separate Chromium and bundled third-party notices | Windows shell, local renderer and isolated Site process |
| React / React DOM | 19.3.1 | MIT | Application UI |
| React Flow | 12.12.1 | MIT | Space and Schematic geometry and interaction |
| Three.js | 0.187.0 | MIT | Read-only 3D viewport, materials, cameras, lighting and animation |
| pdf-lib | 1.17.1 | MIT | Assemble edited PDF results in Editor |
| EigenPal DOCX Editor Core / React | 2.42.0 | Apache-2.0 | Local DOCX editing and serialization |
| occt-import-js | 0.0.23 | LGPL-2.1 with separate Open CASCADE notices | Local STEP triangulation in a bounded Node worker |
| Lucide React | 1.77.0 | ISC as declared by package, with bundled notices | Interface icons |
| Space Grotesk Variable / IBM Plex Mono | 5.3.0 wrappers | OFL-1.1 | Locally packaged fonts |
| TypeScript / Vite | 6.0.3 / 8.3.8 | Apache-2.0 / MIT | Type checking and local UI build |
| Playwright test | 1.65.1 | Apache-2.0 | Development qualification |
| rusqlite / libsqlite3-sys | 0.43.0 / 0.40.0 | MIT | Local project transactions and reads |
| Bundled SQLite | 3.54.1 | Public domain | Project database engine |
| git2 / bundled libgit2 | 0.21.0 / 1.9.7 | MIT OR Apache-2.0 for the bindings, GPL-2.0 with the libgit2 linking exception for the native library | Local Git reads and writes. HTTP, SSH and credential features are disabled. [Native license](https://github.com/libgit2/libgit2/blob/v1.9.7/COPYING) |
| cap-std / cap-fs-ext | 4.0.3 | Apache-2.0 with LLVM exception, Apache-2.0 or MIT | Capability handles for project staging and asset storage |
| image | 0.25.10 | MIT OR Apache-2.0 | Bounded PNG, JPEG, WebP and GIF decoding |
| cosmic-text / unicode-segmentation | 0.19.0 / 1.13.2 | MIT OR Apache-2.0 | Local font discovery, text shaping, glyph rasterization and grapheme segmentation for Editor Text |
| tiny-skia / tiny-skia-path | 0.12.0 | BSD-3-Clause | Anti-aliased vector rasterization for Editor shape masks |
| kamadak-exif | 0.6.2 | BSD-2-Clause | Parse bounded EXIF blocks for Metadata |
| lopdf | 0.47.0 | MIT | Read local PDF text layers in a separate constrained Core worker. Default features are disabled. |
| moxcms | 0.8.1 | BSD-3-Clause OR Apache-2.0 | ICC conversion to sRGB for Palette |
| png | 0.18.1 | MIT OR Apache-2.0 | Inspect PNG color chunks for Palette using the same pinned codec as image |
| zip / quick-xml | 9.8.1 / 0.42.0 | MIT | Bounded DOCX and XLSX package and XML validation |
| calamine / rust_xlsxwriter | 0.38.0 / 0.104.0 | MIT / MIT OR Apache-2.0 | Read and write local Dataset XLSX workbooks |
| serde / serde_json | 1.0.228 / 1.0.149 | MIT OR Apache-2.0 | Project data and protocol |
| url | 2.5.9 | MIT OR Apache-2.0 | Canonical HTTPS reference validation in Core, with IDNA and ICU data pinned in Cargo.lock |
| ed25519-dalek / semver | 2.2.0 / 1.0.27 | BSD-3-Clause / MIT OR Apache-2.0 | Native release signature verification and ordering of signed Stable versions |
| ureq / rustls | 3.5.2 / 0.23.46 | MIT OR Apache-2.0 / Apache-2.0 OR ISC OR MIT | Bounded HTTPS in the update helper, with WebPKI roots and locked TLS dependencies |
| httpdate | 1.0.3 | MIT OR Apache-2.0 | Parse the standard HTTP-date form of Retry-After in the native updater |
| sha2 / uuid | 0.10.9 / 1.23.0 | MIT OR Apache-2.0 | Revision digests and stable identities |
| windows-sys | 0.61.2 | MIT OR Apache-2.0 | Windows COM and Shell bindings and Job Object limits for the PDF worker |

The build downloads dependencies from the pinned registries. Run the recorded license and provenance checks, including transitive dependencies and Electron notices, against the final distributable. Supplied image rights require qualification before public distribution. [SQLite 3.54.1 release notes](https://sqlite.org/releaselog/3_54_1.html)

## Windows runtime tools

| Function | Dependency and availability |
| --- | --- |
| Video playback fallback, video scope and palette sources, conversion, media compression | Bundled FFmpeg 9.1 Essentials. FFprobe from the same build reads stream and color properties. The Electron Chromium FFmpeg DLL serves a separate purpose. [Pinned FFmpeg build](https://www.gyan.dev/ffmpeg/builds/) |
| Extended Metadata, including camera tags, RAW and embedded previews | Bundled ExifTool 13.64 with its Strawberry Perl runtime. Forge verifies the vendor archive and extracts it into the user profile. The archive layout is compatible with earlier Forge launchers. |
| Site proxy | Electron supports HTTP, HTTPS and SOCKS proxy routes. Bundled Xray-core 26.11.9 handles VLESS. [Site profiles and VLESS](site-profile.md) |
| Archives | The Rust ZIP implementation covers project archives and ZIP workflows. 7z creation uses installed 7-Zip or Windows tar. Extended 7z metadata needs the 7-Zip CLI. RAR creation uses a separately installed WinRAR CLI. [7-Zip](https://www.7-zip.org/) [WinRAR](https://www.rarlab.com/rar_archiver.htm) |
| Pipeline and image color | Forge Core includes `flashraw` (RAW), `exr` (OpenEXR), `moxcms` (ICC) and `wgpu` (Pipeline compute on DirectX 12). The four scopes can use Electron WebGPU. Both compute paths fall back to CPU. |
| Video GPU | Chromium hardware decode depends on Windows and the GPU driver. The Compressor NVENC trial encodes a frame to check driver compatibility before using it. FFmpeg 9.1 Essentials requires NVIDIA driver 610.00 or newer for NVENC. |
| Documents and graphics | PDF.js renders PDFs and Core uses lopdf for embedded text. Metadata Inspection includes offline English and Russian OCR in the Windows Metadata Runtime. Windows OCR can use additional installed language packs. LibreOffice optionally renders Office layouts. Ghostscript enables rasterization of EPS files that lack an embedded preview. |
| Alembic | The viewer uses an installed Blender executable or the absolute path configured in `FORGE_BLENDER`. It displays baked meshes in a temporary geometry cache of up to 240 frames and 256 MiB. |
| Local AI | Intelligent uses a separately configured Ollama server and automatic transcription uses a separately configured whisper.cpp server. |

The package records tool versions and digests in the SBOM and build provenance. The archive includes upstream license and build notices for Xray, FFmpeg and ExifTool. Public redistribution of the GPL Gyan build also requires a corresponding-source publication plan for that exact build, including its linked dependencies. [FFmpeg licensing](https://ffmpeg.org/legal.html)

## Optional Pipeline models

Settings → Components installs a private Python 3.12.12 environment on Windows x64 when the first component needs it. Forge pins the Astral uv bootstrap by digest and the PyPI wheels by SHA-256 in the Windows requirements files. The base environment uses ONNX Runtime, NumPy and Pillow. SAM 3 uses the separately pinned osam adapter and shares the managed Python interpreter. Forge owns the installed model directories and runs inference on the CPU.

| Package | Artifact and license |
| --- | --- |
| BiRefNet v2 | ZhengPeng7 Lite DIS5K Q8 ONNX from the pinned Hugging Face revision. The author supplies MIT and the DINOv3 terms together. [Model](https://huggingface.co/ZhengPeng7/BiRefNet-V2_lite-DIS5K) |
| SAM 3 | wkentaro image encoder, language encoder, image decoder and point decoder from SAM 3 ONNX v0.7.0. The downloadable model includes Meta’s SAM License. [Model](https://huggingface.co/wkentaro/sam3-onnx-models-v0.7.0) |
| Parallax | Depth Anything V2 Small Q4 ONNX from ONNX Community. Apache-2.0. [Model](https://huggingface.co/onnx-community/depth-anything-v2-small) |

## Data recipients

| Recipient | Data and isolation |
| --- | --- |
| Forge Core | Explicitly opened project folder, active project operations, local SQLite. No external connectivity is needed. |
| PDF text worker | The verified bytes of a single linked PDF over a private pipe. Its text response is capped and the worker exits after the request. |
| Trusted main process | OS folder picker and recent-project locations. The renderer gets titles and IDs for the recent list. |
| Local app renderer | Canonical project data delivered by the checked preload. Bundled UI assets and fonts load locally. |
| Selected Windows viewer or editor | Explicitly opened, verified copy of the selected asset. The editor receives its writable copy under Forge app data. |
| Site WebContents | Browser origin and profile data within a segregated context. Its qualification certificate exception targets a per-run loopback fixture. |
| Pipeline installer | GitHub, PyPI and Hugging Face receive requests for the fixed component artifacts. The local worker receives the selected Pipeline image and node settings through local files. |
| Release service | Future package/index fetches and corresponding metadata. |
| Optional local Ollama server | Installed model ID during capability checks. The exact user-approved request and material text are sent after review to loopback port 11434. [Context and provider contract](model-context.md) |
| Optional local whisper.cpp server | Exact approved PCM WAV bytes and transcription options over IPv4 loopback port 8080. The file is sent under a fixed name. [Automatic transcription contract](source-provenance.md#automatic-transcription) |
