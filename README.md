# Forge

Forge is an autonomous Windows desktop workspace. A project owns a local directory, a Space canvas and optional Plains. The current development build supports local projects, file analysis, research, backup and recovery.

[Production plan](.docs/Forge_Production_Plan_v0.1.md) · [Concept](.docs/Forge_Concept_v0.1.md) · [Platform verification](docs/contracts/platform-matrix.md)

## Local development

Prerequisites: Windows x64, Node.js 24.14.0, npm 11.9.0, Git for Windows and Rust 1.94.1 with a native Windows toolchain. The Web fixture uses the OpenSSL installed with Git for Windows. Set `FORGE_TEST_OPENSSL` if it lives at a different absolute path.

1. Run `./scripts/setup.ps1` in PowerShell.
2. Build Core using `cargo build --locked --release -p forge-core` and copy `target/release/forge-core.exe` to `.local/bin/`. On a development machine with Docker Desktop and no native Rust compiler, run `./scripts/build-core-windows-dev.ps1` instead.
3. Run `./scripts/dev.ps1`. Go to **Projects**, enter a name, and choose an empty local directory. Add a note or a Checklist from **Space**. Use **Recent projects** to reopen it or **Open project** to find it after moving the folder. Open **File → Logs** to inspect application events and workflow results.
4. Run `./scripts/verify.ps1 -Suite All` and `node tests/project-desktop.mjs` for verification of the current scope. The performance harness runs separately via `node tests/space-benchmark.mjs` after building the UI. Evidence stays under `.local/qualification/`.

The development runtime starts from local packaged UI files. Use **Load sample** in the blank workspace to view the synthetic Space. The installed launcher provides the update workflow.

Shift-click to select multiple Space objects, then use **Group** to keep their positions together. The arrow keys move a selection when a card or its actions have focus. **Copy** and **Paste** duplicate a selection inside Forge. **Undo** and **Redo** append revisions, and **Archive** in the object actions removes a selection from Space while keeping its snapshots in history.

Press Tab or double-click empty canvas to open the node menu. Drag an entry to preview it at the current zoom and place its top-left corner at the pointer. Space and Pipeline show Recents on the left after the first insertion. Open a card to see its working panel. Press **Esc**, choose **Back**, or hold **left Alt** and scroll down to return to Space. Use **Fit all** to fit the Space canvas.

Choose **New node → Framework** to compose on a free canvas with frames, layers and linked media. Use **Export frames** to save files to a folder or **Export Manager** to configure reusable jobs and publish results on **Files**. The **Framework** article in **File → Documentation** covers shortcuts, workspace settings, import and export.

Use **Import files** or drop files onto an open Space to add PNG, JPEG, WebP, WebM, MP4, TXT, Markdown, PDF, DOCX or PCM WAV. Check the per-file report and open a committed card to inspect its type, size and SHA-256. Run `node tests/asset-desktop.mjs` after building the desktop and Core to verify the picker and drop workflow. [File lifecycle](docs/contracts/file-lifecycle.md)

For DOCX and PDF, **Open file** sends a read-only copy to the default app. Use **Edit copy** to open a writable copy and **Import changes** to save it as a new version. If the Windows chooser fails, use **Replace file** for a separately edited file or **Open copy folder** to recover an existing working copy. [Document editor matrix](docs/contracts/document-editor-matrix.md)

Use **Add Directory** in Space to browse the project tree. Right-click to create, copy, move, rename or delete entries and choose which folder appears on the card. Run `node tests/directory-core-windows.mjs` and `node tests/directory-desktop.mjs` to verify filesystem isolation and the desktop workflow. [Directory Plain](docs/contracts/file-lifecycle.md#directory-plain)

Use **Add Gallery** to import images and videos or select media already in Space. Video tiles show a poster and open a local player. Connect Gallery's Images port to **Palette** and choose an even color count from 2 to 20. Palette updates automatically and displays the color shares on Space. [Gallery playback](docs/contracts/file-lifecycle.md#gallery-and-file-video) · [Data Links contract](docs/contracts/data-links-v1.md)

Connect a visual source to **False Color**, **Stop Zone Map** or **Zebra** to measure exposure. **Reference Monitor** supplies a 16-bit sRGB test chart for checking the readings. [Exposure monitors](docs/contracts/data-links-v1.md#exposure-monitors)

Connect File, Gallery, Directory, Pool or a compatible Editor output to **Metadata Inspection**. Open the node to inspect technical fields, tags, file structure and reports for the selected version. Connect Metadata to Dataset for tabular results. Use **Metadata Cleaner** with a Signal to create cleaned copies and a per-file report. [Metadata Inspection and Cleaner](docs/contracts/data-links-v1.md#metadata-inspection)

Connect visual sources to **Comparison** to review two photos, two videos, or a photo and a video. An Editor output can supply the edited version alongside the original. [Comparison contract](docs/contracts/data-links-v1.md#comparison)

Connect the **Directory** Files output to Metadata Inspection to inspect files in the selected tree, or route its visual files through Pool to Comparison. [Directory source contract](docs/contracts/data-links-v1.md#directory)

Choose **New node → Schematic** to draw a diagram, connect shapes and save it with the project. **Save canvas** and **Import canvas** exchange the editable diagram using the open v1 format. Connect **Data** to Documentation to include a PDF of the diagram or use **Export PDF** to save it directly. [Schematic contract](docs/contracts/scheme-v1.md)

Use **Add Editor** to edit one imported file. For photos and videos, move a slider or type its value. Video renders start from Render, an incoming Signal, or a Saver request. Use **Saver** to write Files to a writable folder inside or outside the project. It creates missing folders and replaces files with matching names.

Use **Add Pipeline** to build a processing graph with Viewer, Crop, Channel Separation, Inverse Matrix, Invert and RAW Develop. Export publishes the graph result, with SDR PNG or linear OpenEXR available as explicit formats. [Pipeline contract](docs/contracts/editor-v1.md)

In **Pipeline**, add **Auto Mask**, **Select Object**, or **Parallax** from New node. Install their models in **Settings → Components**. A Parallax node with a connected depth map can run without a model. [Optional Pipeline components](docs/contracts/editor-v1.md#optional-pipeline-components)

In a saved project, add **Project Setup** on Space to create a journal guide, README.md or AGENTS.md. The SSH button creates a named key pair in .ssh. Full project archives include private keys and research data. Review the contents before sharing.

Open **File → Agents** to connect a client, review permissions or revoke access. **Settings → AI** manages the model connections. Use **Development** to prepare evidence, **RAG** to index it and **Research** or **Agent** to work with it. [AI Workspace guide](docs/AI_WORKSPACE_RU.md)

Use **Link Inspection** to check an address locally and review the report before approving network checks. Connect the report to Dataset to export it. [Web profile](docs/contracts/site-profile.md)

Use **Add Web** to browse an HTTPS source in an isolated profile. Its URL updates as you browse, and the card shows a live, silent preview. [Web profile](docs/contracts/site-profile.md)

Existing legacy Research cards still open saved sources and citations. Research captures selected material, preserves old versions and lets you cite a selection from a saved version. For PDFs with no readable text layer, **Enter PDF text** saves your excerpt with the exact attachment. Search covers titles and text in saved versions. Project backups include the research and its managed attachments. [Research source provenance](docs/contracts/source-provenance.md)

Connect a PCM WAV file to legacy Research to listen to the saved recording and add a versioned transcript. Enter start and end times in seconds. Select a time range to seek in the recording, or select text to cite the transcript. [Research audio and transcripts](docs/contracts/source-provenance.md#local-audio-and-transcripts)

In legacy Research, if whisper.cpp is running locally, choose **Transcribe automatically** to review the exact WAV and approve sending it to the local provider. Review the proposed segments before saving them as a new Research version. [Automatic transcription setup](docs/contracts/source-provenance.md#automatic-transcription)

Use **Add Intelligent** to review material from linked Palette, Research, Dataset, saved Web quotes and text. Choose the local test provider or an installed Ollama model on this computer. Review exact inputs before sending and save responses explicitly to the project. [Model context and provider workflow](docs/contracts/model-context.md)

For a new Windows installation, download `Forge-Installer-<version>.exe` from a release that includes the wizard. Double-click it and choose a per-user folder and Start menu group. The desktop shortcut is optional. The installer works offline and keeps the application profile in the chosen Forge folder when you uninstall. [Release runbook](docs/runbooks/release.md)

Open **Settings → Updates** from the installed launcher to check the signed Stable channel. Select the exact version and save a new backup ZIP to verify, stage and start the release. Settings shows the startup result after restart. [Discovery](docs/contracts/update-discovery-v1.md) · [Update preparation](docs/contracts/update-staging-v1.md) · [Startup and recovery](docs/contracts/update-activation-v1.md)

A completed update with a verified previous slot offers **Roll back to** in Settings. Select the original ZIP that Forge saved for that update. The launcher verifies the previous version and restores the archived settings. [Recovery guide](docs/runbooks/recovery.md#roll-back-from-settings)

Open **Settings → Storage & backups** to export a project, inspect a ZIP and restore a copy. **File → Logs** shows retained operations and can export a sanitized diagnostics ZIP. [Recovery guide](docs/runbooks/recovery.md) · [Diagnostics guide](docs/runbooks/diagnostics.md)
