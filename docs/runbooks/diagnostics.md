# Local diagnostics

Open **File → Logs** for application events. Filter by **Debug**, **Info**, **Warning** or **Error** and search by event name, component, error code or reference. Select a row to see the local time, its UTC equivalent and any available operation details. The latest page updates when new events are recorded. **Refresh latest** appears when the current page is scrolled or an event is selected.

Select **Export ZIP** to save a copy of the currently retained diagnostics. The ZIP contains all retained levels and components. The export outcome is recorded after the ZIP is saved or the operation ends.

## Stored fields

New events can record the application version, duration, project and node UUIDs, revision, workflow trigger and result counts. A workflow pulse shares its reference across the run and its actions. Legacy events show the fields recorded at the time. Forge uses stable error codes and controlled descriptions. Project names, filenames, paths, URLs, user content and raw exception text are excluded.

## Editor

Choose **Editor** in Logs to find video renders and failed writes of photo or video adjustments. **Save Editor adjustments** records the project ID, node ID and `EDITOR_DRAFT_SAVE`. Repeated failures for the same node are throttled. Successful adjustment saves and preview frames generate no event. The adjustment values stay in the project database.

**Render Editor video** records the initiating action, elapsed time and the final or last attempted encoding and decoding backend. The fallback field appears when the render switches processing paths. **Settings → Performance → View render logs** opens only those render events. Live effects can use a GPU or software path independently of encoding.

## Layout

Choose **Layout** in Logs or **View Layout logs** in **Settings → Workspace**. Layout imports include the node and file counts. Successful workspace autosaves are Debug events. Failed saves retain their error code and reference.

Use the event name to distinguish **Export frames**, **Render frames**, an individual export job and active jobs. Events include the trigger, duration and applicable counts. A partial job batch has a warning, and Export Manager names the failing jobs. The app logs a skipped export when there are no active jobs. Completed or failed export attempts also produce a project `.history` entry. Match its run UUID to the reference in Logs.

## File analysis

Use **Metadata** in Logs or **View Metadata logs** in **Settings → File analysis** to filter those events. Metadata Inspection records the result and duration of extended scans and exports. Progress polls and preview reads are omitted. Metadata Cleaner records Safe or Uncompromising along with the completed and failed file counts. Historical and compatibility runs can show Balance or Full. A partial batch is logged as a warning. Open the linked Dataset for per-file details, including PDFs withheld because page rendering failed, and the field groups removed from successful files.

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

Copy the Logs reference shown in Updates and match it to an `update-check` or `update-stage` event. Release-channel failures record a controlled reason. HTTP failures also record the numeric status and an approved host. A selection rejected during verification has an audit reference before any update job or ZIP exists. A package HTTP failure uses its durable job ID and records the download stage. These events exclude URLs, response bodies and transport exception text.
