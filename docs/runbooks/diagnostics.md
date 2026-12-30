# Local diagnostics

Open **File → Logs** for application events. Filter by **Debug**, **Info**, **Warning** or **Error** and search by event name, component, error code or reference. Select a row to see the local time, its UTC equivalent and any available operation details. The latest page updates when new events are recorded. **Refresh latest** appears when the current page is scrolled or an event is selected.

Select **Export ZIP** to save a copy of the currently retained diagnostics. The ZIP contains all retained levels and components. The export outcome is recorded after the ZIP is saved or the operation ends.

## Stored fields

New events can record the application version, duration, project and node UUIDs, revision, workflow trigger and result counts. A workflow pulse shares its reference across the run and its actions. Legacy events show the fields recorded at the time. Forge uses stable error codes and controlled descriptions. Project names, filenames, paths, URLs, user content and raw exception text are excluded.

## Editor

Choose **Project Setup** in Logs for journal guide, README, agent instructions and SSH key pair creation. A conflict produces a warning with `SETUP_EXISTS`. Successful actions write a project `.history` entry with the same reference and the initiator. Search by reference to match the two records. The event omits key names and file contents. Use `agent_logs` with `component: setup` to read these events through MCP.

Choose **Editor** in Logs to find video renders and failed writes of photo or video adjustments. **Save Editor adjustments** records the project ID, node ID and `EDITOR_DRAFT_SAVE`. Repeated failures for the same node are throttled. Successful adjustment saves and preview frames generate no event. The adjustment values stay in the project database.

**Render Editor video** records the initiating action, elapsed time and the final or last attempted encoding and decoding backend. The fallback field appears when the render switches processing paths. **Settings → Performance → View render logs** opens only those render events. Live effects can use a GPU or software path independently of encoding.

## Files and local components

Choose **Files** in Logs or **View import logs** in Workspace settings. Import events identify the dialog, drag and drop, or clipboard. They include file counts, duration and the resulting revision where available. For dialog imports the duration starts after file selection. Canvas publication and preview loading occur after the measured request. A rejected drop can log a warning before any file is copied. Use the import status on the canvas to see whether the drop lacked local paths, landed outside a supported target or arrived while the project was busy. Interactive imports limit the search for unregistered working copies. This keeps a large project tree from delaying the import.

**Copy image to clipboard** records whether Forge wrote the selected Space image as PNG to the system clipboard. Use **Settings → Workspace → View Copy image logs** to open the results. The event omits file names and all image data.

**Open HTML preview** records failures preparing the isolated HTML viewer. It includes the file card ID and a controlled error code. The file contents and preview address are excluded.

## Web and Sources

Choose **Web** in Logs for hard reload requests in Web and the result of explicit VLESS connection or disconnection in Web and Sources. A warning with `WEB_PROXY_NOT_APPLIED` means the browser did not complete that action. The event stores its duration and the owning card ID. URLs, credentials, route configuration and individual thumbnail requests are excluded.

## Schematic and Cinema

Choose **Schematic** in Logs or **View Schematic logs** in **Settings → Workspace** to find graph edits and PDF and JSON activity. The PDF export event reports the result and elapsed time. Schematic writes one Fit all page and leaves the current view in place. **Canvas** also includes Schematic activity. Transfers appear as **Paste from Space into Schematic** and **Paste from Schematic into Space**. Logs omits the contents of the clipboard.

Use **View Canvas logs** in **Settings → Workspace** for canvas diagnostics. Search for **group membership** to find Space moves, resizes, grouping and deletion requests that updated framed memberships. The event contains the number of groups updated and the project revision. Routine successful moves and resizes are Debug events. Schematic and Pipeline save their membership changes as part of their graph edits.

Choose **Cinema** in Logs or **View Cinema logs** in **Settings → Playback** to find ZIP exports, hard reload requests, capture results and failed attempts to play or pause. A ZIP export includes the trigger, its result and a reference for related events from the same Signal. The records omit URLs, chat content and capture data.

## Framework

Choose **Framework** in Logs or **View Framework logs** in **Settings → Workspace**. Framework imports identify the dialog or drag and drop and include the node and file counts. **Apply Framework Auto Mask** records an attempt to create a foreground PNG. Successful workspace autosaves are Debug events. Failed saves retain their error code and reference.

Use the event name to distinguish **Export frames**, **Render frames**, an individual export job and active jobs. Events include the trigger, duration and applicable counts. A partial job batch has a warning, and Export Manager names the failing jobs. The app logs a skipped export when there are no active jobs. Completed or failed export attempts also produce a project `.history` entry. Match its run UUID to the reference in Logs.

## Pipeline and image scopes

Choose **View component logs** in **Settings → Components** to inspect downloads, cancellations and removals for SAM 3, OWL-ViT, Whisper and OpenUSD. This filter also shows preparation of built-in tools from the managed release package when Forge needs to unpack them. Search by component name or choose **View event** on a card after a failure. Choose **Pipeline** in Logs for batch runs, preview failures and monitor backend decisions in Pipeline.

Choose **Image scopes** in Logs or **View image scope logs** in **Settings → Performance** for Space. Use **View Pipeline logs** for the Pipeline equivalents. Search by monitor name or open an event to see the monitor and its node ID. Exposure events distinguish WebGPU from CPU use when the frame is small, the source needs higher precision, acceleration is off, or the adapter cannot run the calculation. Separate warnings identify rendering or statistics fallback, measurement failure and export failure. Wavelength records calibrated WebGPU preview use and Exact CPU analysis. Exact analysis failures and failed full-resolution Pipeline reads have distinct events. Routine successful sample reads and transient failures are omitted. Repeated backend events and background errors are rate-limited.

Events use controlled operation names and error codes. Model prompts, clicked coordinates, media, local paths and model download URLs are excluded from the audit export.

## AI Workspace and Agents

Use **Settings → AI → View AI logs** or search for `component:ai workspace`. Model checks, sign-in, disconnection, managed engine changes and setup belong to the profile. Project events include Development revisions, RAG updates, findings, tool requests and policy changes. A canceled confirmation leaves the setting unchanged. A completed revision with gaps requires a coverage check in Inspect.

**Agents** includes Local, Codex and Antigravity permission decisions and agent-initiated operations. **Research** includes answers, extracts, findings, measurements and earlier transcription events. The MCP tool `agent_logs` accepts `agents` (default), `ai` or `research` as its component.

Match the correlation ID in Logs to the ID in brackets in the project’s `.history` files. A tool call shares its parent turn’s ID. A Snapshot uses its Signal pulse. AI entries use fixed action labels and outcomes. They omit prompts, source bodies, URLs, paths, command output and client error text. Routine status polling writes no event. Profile changes and read-only file listings stay outside the project journal. Check write permissions if an AI_HISTORY error appears. Verify the current state before retrying a change.

## Research and practice nodes

Choose **Research** in Logs to find audio transcription attempts. Use the result, duration and event reference to follow up. The diagnostic record omits the recording, transcript and provider address. A canceled run has the canceled outcome. Missing local Whisper and a run with no detected speech are warnings.

Choose **Practice** in Logs or **View practice logs** in **Settings → Workspace** to find creation and save events for Typing Trainer. The diagnostics omit passages, answers and result values.

## File analysis

Use **Metadata** in Logs or **View Metadata logs** in **Settings → File analysis** to filter those events. Metadata Inspection records the result and duration of extended scans and exports. Search **component:Privacy** for redaction mask searches and verified render results. Search **component:Dataset** for worksheet export from Signal. Progress polls and preview reads are omitted. Metadata Cleaner records Safe or Uncompromising along with the completed and failed file counts. Historical and compatibility runs can show Balance or Full. A partial batch is logged as a warning. Open the linked Dataset for per-file details, including PDFs withheld because page rendering failed, and the field groups removed from successful files.

**Prepare signed Metadata runtime** records the result of an installation attempt and identifies descriptor, download or installer failures. Settings shows the current state and lets the user retry. The event payload omits metadata values, source or destination paths, recognition prompts and reports.

## Storage and cleanup

**Log storage** shows retained events and actual space used by SQLite and the runtime segments. Choose 7, 14 or 30 days and apply the policy. **Clean now** removes expired events and compacts SQLite when the drive has space for compaction. **Clear logs…** asks for confirmation and removes the local diagnostics entries and runtime segments for the profile.

| Limit | Value |
| --- | --- |
| Retention | 10,000 events and up to 30 days by default |
| Runtime segments | Six files, up to 5 MiB each |
| Diagnostics directory | 64 MiB budget, including SQLite and its journal |
| Application page | 50 events |
| Export | Up to ten ZIP members, 96 MiB of output and 120 seconds of generation |

Retention runs when Forge starts, on the first read or write of a new UTC day and during periodic idle checks. The recorder has a queue of up to 64 requests and a 1 MiB SQLite page cache. The view loads one page at a time. Forge indicates suppressed writes when the queue reaches capacity or the store fails. Repeated background preview failures are rate limited.

The archive contains a manifest, an audit JSONL stream, a separate error array, a README and the retained lifecycle JSONL segments. Schema 3 uses archive-local aliases for event, project and node UUIDs. An alias can join records within the same ZIP. Each export assigns fresh aliases. The on-screen `correlationId` remains available to match a support reference from the desktop. Timestamps in the archive are UTC Unix milliseconds. The desktop list renders them in local time.

From a verified managed install, `manifest.json` also records the installed package SHA-256 and the last native update job, when present. The job includes its ID, phase, source and target versions, and target package SHA-256. Match `update.job.id` to the `correlationId` of the `update-stage` event. This links the package and durable job to the UTC time at which Settings recorded preparation. The snapshot comes from the local updater without a network request. Export still works when the updater is unavailable or the app runs outside a managed install. In those cases the manifest omits `update`.

Use **Updates** in Logs or **View update logs** in Settings. Copy the Logs reference shown in Updates and match it to an `update-check` or `update-stage` event. Release-channel failures record a controlled reason. HTTP failures also record the numeric status and an approved host. A selection rejected during verification has an audit reference before any update job or ZIP exists. A package HTTP failure uses its durable job ID and records the download stage. These events exclude URLs, response bodies and transport exception text.

**View check event** opens Logs filtered by the reference shown in Updates. A Stable listing limit produces the Warning `UPDATE_CHECK_RATE_LIMITED`. Its details show the HTTP status and host, the wait until a full check and whether the signed public release verified the installed package. Repeated checks during the same pause reuse that reference and add no new event. An ordinary HTTP denial without a rate-limit signal remains an error.
