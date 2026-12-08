import type { DocChapter } from './documentation-types';

export const applicationChapters: DocChapter[] = [
  {
    id: 'pipeline-reference', title: 'Pipeline nodes', group: 'Reference',
    summary: 'Look up the processing stages available within a Pipeline and how to connect them.',
    articles: [
      {
        id: 'pipeline-endpoints', title: 'Import, Viewer and Export',
        summary: 'Route an image into the graph, inspect intermediate results, and publish the chosen branch.',
        sections: [
          { title: 'Image endpoints', terms: [
            ['Import', 'Supplies the image from Pipeline’s Image input on Space. Media A and Media B supply individual image, audio or video files from the corresponding Space inputs.'],
            ['Viewer', 'Connect either input for Single view. With any pair of images or videos, choose Single, Side by side, Horizontal split, Vertical split, or Opacity on the card. Drag a divider to compare split views. Zoom with the wheel, drag to pan, and double-tap Space with the viewer focused to fit. Playback and seeking affect videos and synchronize when both inputs are videos.'],
            ['Viewer Image out', 'Passes the image from A through the graph, or the image from B if A is unconnected. Comparison modes affect the display. Video uses the media inputs.'],
            ['Export', 'Publishes the connected image through Pipeline’s Image output on Space. Auto retains the source file on a pass-through branch. SDR PNG encodes the visible range for standard displays. Linear OpenEXR writes a lossless Float32 master when the branch carries scene-linear RGB. The same format applies to Run batch.'],
          ] },
          { title: 'Run a batch', paragraphs: [
            'Connect a collection with supported images on Space. Run batch applies the graph to the images and exposes the produced files on Batch. To put those files in a project folder, connect Batch to Saver’s Files and trigger Saver after checking the batch result.',
          ] },
        ],
        related: ['pipeline-graph', 'node-pipeline', 'node-saver'],
      },
      {
        id: 'pipeline-compositing', title: 'Generate layers and composite',
        summary: 'Set the frame, make layers and masks, position them and combine them with Merge.',
        sections: [
          { title: 'Frame and generators', terms: [
            ['Frame', 'Sets the dimensions and can supply a transparent image. A Pipeline has one Frame. It can provide dimensions when you build a composition without a linked source.'],
            ['Background', 'Generates a solid fill or gradient at the available frame size. The color controls include alpha.'],
            ['Text', 'Creates an image layer using installed fonts. Adjust size, position, alignment, spacing and color. Place it over a Background with Merge.'],
            ['Rectangle, Ellipse and Polygon masks', 'Create a mask with shape coverage in alpha. Adjust the geometry, feather, opacity or inversion. Connect Mask out to Merge’s Mask input.'],
          ] },
          { title: 'Position and combine', terms: [
            ['Transform', 'Moves, scales, rotates or flips an image within its frame. Center is its placement and Pivot is the origin for geometric operations. Select a Transform to adjust placement in a connected Viewer.'],
            ['Crop', 'Connect an image and choose Crop & rotate. Drag the edges or move the frame. Hold Shift to keep the original ratio or Alt for symmetrical resizing. Type an angle or use the rotation handle. Press Enter or Apply crop to publish the new frame downstream.'],
            ['Merge', 'Connect the base to Background and the layer to Foreground. An optional Mask restricts the foreground. Merge uses alpha in a transparent mask and luminance for an opaque one. Apply Mode controls color blending, and Operator controls alpha combination.'],
            ['Channels', 'Keep selected RGBA components. Alpha alone produces a white mask with the original coverage and can drive Merge’s Mask input.'],
          ] },
        ],
        related: ['pipeline-endpoints', 'pipeline-color'],
      },
      {
        id: 'pipeline-color', title: 'Color, tone and detail',
        summary: 'Use dedicated adjustments in sequence. Connect two stages to a Viewer or measure them with scopes.',
        sections: [
          { title: 'Primary adjustments', terms: [
            ['Tonal Adjustment', 'Set Gain, Lift, Gamma, Contrast, Brightness and input or output levels. Raising a black point changes the tonal range before later nodes run.'],
            ['Chromatic Adjustment', 'Adjust hue, saturation, tint and chroma suppression. Use a Vectorscope or RGB Parade to check the result.'],
            ['Statistical Adjustment', 'Work with the distribution of values. Use the optional Reference image for histogram matching when that mode is selected.'],
            ['Processing Controls', 'Use the Controls connection to share channel selection, range, clipping, reverse or alpha behavior with compatible adjustments. Image connections still carry the pixels.'],
          ] },
          { title: 'Specialized stages', terms: [
            ['Curves', 'Remap values with control points. Choose the color space and channel, and adjust the curve or set precise In and Out values. The diagonal preserves the values.'],
            ['Blur', 'Choose a filter and pixel size. Lock the axes for an even blur or adjust them separately. Channels and Blend control the contribution of the result.'],
            ['Invert', 'Connect an image to invert its RGB values while preserving alpha.'],
            ['Channel Separation', 'The nine individual outputs are opaque RGB images at the input size. R, G and B isolate their colors. Y′ shows BT.709 luma and Alpha shows the original coverage in grayscale. Cr and Cb encode red and blue minus BT.709 luma. V and U use the corresponding normalized BT.601 differences. Constant Luma keeps neutral gray luma across each chroma axis. Complementary uses red–cyan and blue–yellow. Set Input alpha to Premultiplied when the incoming RGB has already been multiplied by alpha. The RGBA toggles affect Image out only.'],
            ['Inverse Matrix', 'Reconnect Y′ and Cb / Cr for YCbCr or Y′ and U / V for YUV. Both operations accept the BT.709 Y′ from Channel Separation and both chroma representations. Connect the grayscale Alpha output to restore transparency. An unconnected Alpha port produces an opaque image. All inputs must have the same pixel dimensions. Direct links preserve Float32 precision until export.'],
            ['RAW Develop', 'Develop camera data to linear Float32 with white balance and exposure. Scene RGB values above display white survive processing. Image scopes report the linear peak and how many sampled pixels lie above white or below black. Select Linear OpenEXR on Export to retain this range in the file.'],
            ['EXR Slicer', 'Choose an available image pass from an OpenEXR source. The layer outputs depend on the passes present in the file.'],
          ] },
          { title: 'Work on an adjustment', paragraphs: [
            'Connect Image in before changing controls. A preview at several points makes it easier to isolate the stage introducing a change. Ctrl + left click resets supported Pipeline parameters to their defaults.',
          ] },
        ],
        related: ['pipeline-monitors', 'pipeline-graph', 'settings-performance'],
      },
      {
        id: 'pipeline-components', title: 'Mask objects and add parallax',
        summary: 'Use local models to isolate an object or estimate depth in a photo.',
        sections: [{ title: 'Image components', terms: [
          ['Auto Mask', 'BiRefNet v2 estimates the foreground. Connect Mask out to Merge, or use Image out for the photo with transparency.'],
          ['Select Object', 'Enter a short object description, choose a match or click to add and remove points on the source. Choose Run to generate a mask with SAM 3.'],
          ['Parallax', 'Connect a grayscale depth map or use Depth Anything V2. Choose Preview depth, move the pointer, and click to save a static viewpoint for Image out.'],
        ] }],
        related: ['settings-components', 'pipeline-compositing'],
      },
      {
        id: 'pipeline-monitors', title: 'Monitor a Pipeline stage',
        summary: 'Attach image scopes to processing stages and audio scopes to media inputs.',
        sections: [
          { title: 'Branch from Image out', terms: [
            ['Vectorscope', 'Chroma magnitude and hue distribution.'],
            ['Histogram', 'Distribution of values across luminance or color channels.'],
            ['RGB Parade', 'Channel levels along the source image’s horizontal axis.'],
            ['Waveform', 'Luminance levels along the source image’s horizontal axis.'],
          ] },
          { title: 'Compare two points', paragraphs: [
            'Connect one instance before an adjustment and another after. The scopes render inside their Pipeline cards. On Space, the corresponding standalone scope has a larger Plain with a pointer readout.',
          ] },
          { title: 'Read audio', terms: [
            ['Frequency Spectrum', 'Displays levels across frequency at the current playback position.'],
            ['Spectrogram', 'Maps changing frequency content across time.'],
            ['Audio Waveform', 'Shows the signal envelope across the file.'],
            ['Oscilloscope', 'Shows individual audio samples on a millisecond scale.'],
          ], paragraphs: ['Connect Media A or Media B from Import to Audio. The controls are on the card. When the source plays, the monitor follows its playback position.'] },
        ],
        related: ['node-vectorscope', 'node-histogram', 'node-rgb-parade', 'node-waveform'],
      },
    ],
  },
  {
    id: 'settings-help', title: 'Settings', group: 'Application',
    summary: 'Find workspace preferences, local tools, storage and updates.',
    articles: [
      {
        id: 'settings-startup', title: 'Startup preferences', action: 'startup',
        summary: 'Select what Forge opens on launch.',
        sections: [{ title: 'At startup', terms: [
          ['Home', 'The default. Show the project picker.'],
          ['Last project', 'Open the most recent available project. If there is no available recent project, Forge opens Home.'],
        ] }, { title: 'Windows tray', terms: [
          ['Open Forge', 'Click the tray icon with either mouse button to open its menu. Choose Open Forge to bring back the window.'],
          ['Quit Forge', 'Close the app and stop background work. Closing the main window sends Forge to the tray.'],
        ] }],
        related: ['project-lifecycle'],
      },
      {
        id: 'settings-workspace', title: 'Workspace preferences', action: 'workspace',
        summary: 'Set up canvas navigation and choose when imported file cards update.',
        keywords: 'auto refresh source changes external files live import settings Layout rulers guides accent panel border',
        sections: [{ title: 'Canvas and file options', terms: [
          ['Snap to grid', 'Off allows free placement. On aligns supported moves and sizes to the grid. You can also toggle it from the canvas.'],
          ['Grid spacing', 'Set the grid in Space and Scheme. Choose 8, 16, 24, 32, 48 or 64 px. The default is 16 px.'],
          ['Show minimap', 'Show the navigable overview in Space, Scheme and Pipeline. It is on by default.'],
          ['Auto-refresh imported files', 'On by default. Space and Scheme files follow changes at the original path, including replacements written by Saver, and publish updated versions to connected nodes. Turning this off pauses that refresh. Directory continues to read its selected folder live.'],
          ['Layout workspace settings', 'Open Layout → Properties → Workspace settings to change colors, rulers and snapping for that canvas. Panels dock to the sides or move and scale with the artwork. Forge stores these choices with the project.'],
          ['View Layout logs', 'See imports, automatic workspace saves and the results of exports from Layout.'],
        ] }],
        related: ['space-navigation', 'live-file-sources', 'node-layout', 'diagnostic-logs'],
      },
      {
        id: 'settings-performance', title: 'Performance preferences', action: 'performance',
        summary: 'Control GPU acceleration, the detail used in Pipeline previews, and the resource overlay.',
        keywords: 'gpu fps cpu ram hardware preview fast balanced detail editor render nvenc cuda',
        sections: [{ title: 'Graphics and diagnostics', terms: [
          ['Hardware acceleration', 'Use the GPU for supported graphics and media work. Live Editor effects can fall back to software. New video renders use the saved encoding preference immediately. Restart Forge to apply the setting fully to the interface and live previews.'],
          ['Editor video render', 'With acceleration enabled, Forge tries NVIDIA NVENC for supported encodes and CUDA decoding where available. It can use CPU encoding, CPU decoding, or both as required. Video filters may still run on the CPU.'],
          ['View render logs', 'Open Logs filtered to Editor video renders to check the request, processing path, fallback and duration.'],
          ['Pipeline preview quality', 'Fast uses smaller working previews. Balanced is the default. Detail uses larger previews where possible. The graph determines the output resolution and Export controls the file format.'],
          ['Show resource indicators', 'Display CPU, RAM, disk and FPS in Space and Pipeline. The dot reflects the canvas rendering rate. Turning this off removes the overlay and stops its sampling.'],
        ] }],
        related: ['pipeline-graph', 'node-editor', 'diagnostic-logs'],
      },
      {
        id: 'settings-playback', title: 'Playback preferences', action: 'playback',
        summary: 'Set the starting volume and loop behavior for file players.',
        sections: [{ title: 'Audio and video options', terms: [
          ['Default volume', 'The default is 100%. It sets the volume of audio previews and the starting volume of expanded audio and video players. Canvas video stays muted.'],
          ['Loop audio and video', 'On by default. Playback repeats after reaching the end once you have started it. Disable it to stop at the end.'],
          ['Move between views', 'An active file player continues in the same project. Stop playback from the original player or close the project.'],
        ] }],
        related: ['file-viewer'],
      },
      {
        id: 'settings-metadata', title: 'File analysis and the Metadata runtime', action: 'metadata',
        summary: 'Check whether the signed local analysis tools are ready and recover from an interrupted installation.',
        keywords: 'metadata runtime c2pa ocr whisper yolox owl-vit openusd 7zip install retry file analysis',
        sections: [
          { title: 'Tools supplied by Forge', paragraphs: [
            'The standard installation includes ExifTool, FFmpeg and FFprobe for file properties and media streams. The extended component adds C2PA verification, object models, OCR, local Whisper, OpenUSD and archive tools.',
            'Use Settings → File analysis to check the installed component. The full Windows installer includes it. An update can prepare the component after Forge opens.',
            'Forge renders PDF pages for layer comparison and cleaning. The extended component supplies OCR to help identify text in the compared regions.',
          ] },
          { title: 'Recover an interrupted installation', steps: [
            'If installation fails, choose View Metadata logs and open Prepare signed Metadata runtime. The event distinguishes a descriptor, download or installation failure.',
            'Choose Retry installation to fetch and verify the component for your current release. The full installer can install the bundled component offline.',
          ] },
        ],
        related: ['node-metadata', 'metadata-evidence', 'metadata-intelligence', 'node-metadata-cleaner', 'diagnostic-logs'],
      },
      {
        id: 'settings-components', title: 'Install Pipeline components', action: 'components',
        summary: 'Install local image models when you need them.',
        sections: [{ title: 'Model installation', steps: [
          'Open Settings → Components. Forge checks system memory and disk space for each CPU package.',
          'Review the model size and license, then choose Accept terms and install. Forge verifies and tests the model before enabling it.',
          'If you opened Settings from a node, choose Back to Pipeline to continue.',
        ] }],
        related: ['pipeline-components'],
      },
      {
        id: 'settings-keyboard', title: 'Keyboard shortcuts', action: 'keyboard',
        summary: 'Remap project, canvas and editing commands for the current profile.',
        sections: [
          { title: 'Change a shortcut', steps: [
            'Open Settings → Keyboard, find the action, and choose Change.',
            'Press the new key combination. If another action uses it, Forge names the conflict. Esc cancels recording.',
            'Use Reset on one changed command, or Reset shortcuts to restore all defaults.',
          ] },
          { title: 'Useful defaults', terms: [
            ['Tab', 'Open the creation menu over the canvas.'],
            ['Ctrl+N', 'Open Web search. Choosing a result creates a Web node and opens it immediately.'],
            ['Ctrl+S and Ctrl+Shift+S', 'Save Project, or Save Project As for a draft and Save Version for a saved project.'],
            ['Ctrl+Z and Ctrl+Shift+Z', 'Undo and Redo.'],
            ['F11', 'Toggle full screen.'],
          ] },
        ],
        related: ['space-navigation', 'project-revisions', 'interface-help'],
      },
      {
        id: 'settings-storage', title: 'Storage & backups preferences', action: 'storage',
        summary: 'Choose the default project folder, manage archives and control log storage.',
        sections: [{ title: 'Available tools', terms: [
          ['Default project folder', 'Choose where the first-save dialog starts on this device. Forge falls back to Documents if the chosen folder is unavailable. Reset also returns to Documents. Saver cards and Layout exports have their own destinations.'],
          ['Project archives', 'Export the open project, or inspect a backup and restore it as a copy.'],
          ['Application settings', 'Export or restore the profile’s startup, workspace, preview and playback preferences. The default project folder is stored on this device separately from the settings ZIP. Inspect a ZIP before confirming a restore.'],
          ['Editor adjustments', 'Photo settings and video timelines are saved in the project database. Use File → Archive to include the database in a full project ZIP.'],
          ['Layout workspace and jobs', 'Canvas artwork, imported project assets, guides, panels and job settings belong to the project. Use a project archive to back them up. To reuse saved jobs after a move or restore, check whether their destination folders are still available.'],
          ['Older settings backups', 'Restoring a settings ZIP from before the auto-refresh preference was added uses the default, with imported file auto-refresh enabled.'],
          ['Diagnostics', 'Open Logs or manage retention and cleanup. Forge defaults to 30 days and offers 7 or 14 days as shorter retention periods.'],
        ] }],
        related: ['backup-restore', 'diagnostic-logs', 'node-saver', 'node-layout'],
      },
      {
        id: 'interface-help', title: 'Use control help',
        summary: 'Read an explanation beside the control you are using.',
        keywords: 'tooltip floating hint question mark hover help',
        sections: [
          { title: 'Read a hint', paragraphs: [
            'Rest the pointer on a button, setting, timeline, or port for about a second. Forge opens a short hint marked with a question mark. The hint closes when you move away or use the control.',
            'For longer explanations, open File → Documentation and search for the node or setting. Section guide in Settings and Logs guide in Logs open the relevant articles directly.',
          ] },
        ],
        related: ['file-viewer', 'typed-connections', 'settings-keyboard'],
      },
      {
        id: 'settings-updates', title: 'Updates and installation', action: 'updates',
        summary: 'Check the installed version, review available releases, and recover from an update.',
        sections: [
          { title: 'Check and install', steps: [
            'Start Forge through its installed launcher and open Settings → Updates. Check the version and release channel, then choose Check for updates.',
            'Review the signed release’s notes and choose Install. Pick a destination for the settings backup ZIP. Keep the backup until the new version has started successfully.',
            'If the job is prepared but waiting, reopen Updates and choose Continue installation with the original ZIP.',
          ] },
          { title: 'Roll back or uninstall', paragraphs: [
            'When Roll back to is available, select it and choose the original update ZIP. Rollback restores the settings captured by that update backup. Export a new settings archive first if you need a copy of your current preferences.',
            'On a managed installation, Uninstall Forge removes the app and its local profile data. Physical project folders and saved backups remain where you placed them.',
          ] },
        ],
        related: ['backup-restore', 'diagnostic-logs'],
      },
    ],
  },
  {
    id: 'recovery', title: 'Backups & diagnostics', group: 'Application',
    summary: 'Protect project files, recover a project from an archive, and investigate problems.',
    articles: [
      {
        id: 'backup-restore', title: 'Archive and restore a project',
        summary: 'Keep a verified copy of the project and its history when moving or protecting work.',
        sections: [
          { title: 'Archive the project', steps: [
            'Save pending edits. Use File → Archive for a full ZIP in the project’s .archive folder, or Settings → Storage & backups → Export project to choose a backup destination.',
            'Keep the ZIP in a location you can reach after moving or losing the original project. The archive preserves project references and versions needed by the backed-up state.',
          ] },
          { title: 'Restore to a new location', steps: [
            'Choose File → Restore Archive, select the archive, then select a destination. Forge verifies the archive, restores the project and opens it.',
            'If you want to inspect a backup first, use Inspect archive under Storage & backups. Verify the project name and revision, then choose Restore as copy.',
          ] },
          { title: 'Match the backup to the job', terms: [
            ['Project archive', 'Restores the project, files and history represented by that archive.'],
            ['Documentary Archive', 'A ZIP of one node’s revision output. Use it to deliver that revision.'],
            ['Settings backup', 'Restores the supported profile preferences through Inspect settings archive.'],
            ['Update backup', 'The ZIP selected during installation. Use the original ZIP when the updater asks for it.'],
          ] },
        ],
        related: ['project-revisions', 'node-documentary', 'settings-updates', 'settings-storage'],
      },
      {
        id: 'diagnostic-logs', title: 'Read and manage Logs', action: 'logs',
        summary: 'Use File → Logs to find warnings, errors and details about what Forge was doing.',
        keywords: 'debug error warning info diagnostics logs retention cleanup export audio analysis oscilloscope waveform trigger settings calendar timer repeat saver destination source refresh editor draft save video render nvenc gpu cpu fallback layout import frames job files svg',
        sections: [
          { title: 'Investigate an event', steps: [
            'Open Logs and filter by level or search by text. Debug and Info help reconstruct what happened. Warning and Error draw attention to failures or recoverable problems.',
            'Select an event to inspect its local and UTC time, component, command, result and context where available.',
            'While you inspect an event or scroll away from the top, Forge keeps your place. Use Refresh latest to load new events.',
            'Use Copy reference for a specific event or export the log archive when you need to share diagnostic evidence.',
          ] },
          { title: 'Editor saves and video rendering', terms: [
            ['Editor shortcut', 'Show failed writes of photo or video adjustments alongside completed video render attempts.'],
            ['Save Editor adjustments', 'Forge could not save the draft to the project database. The event includes the project and node IDs and its reference. Successful saves create no event.'],
            ['Render Editor video', 'One entry per render attempt, with the initiating action, duration and result. Reusing an existing render creates no encoding entry.'],
            ['Video processing and Fallback', 'The details show the final or last attempted encoding and decoding path. A successful fallback remains an Info event. Live preview effects use a separate GPU or software path.'],
            ['Enable or disable hardware acceleration', 'A profile setting change. Use Settings → Performance → View render logs to inspect individual renders.'],
          ] },
          { title: 'Layout imports and exports', terms: [
            ['Layout shortcut', 'Filter to Layout image imports, workspace saves and exports. Successful automatic saves are Debug events.'],
            ['Export results', 'Quick export, Render frames, individual jobs and active jobs have distinct events. Details include the trigger, duration and file or job counts where available. A batch that writes some files and fails other jobs is a warning. Export Manager shows the failing jobs.'],
            ['Project history', 'Actual Layout export runs are also recorded in the project’s .history. Match a history entry’s run UUID to its Logs reference.'],
          ] },
          { title: 'Audio and settings events', terms: [
            ['Analyze audio overview', 'An issue while preparing Spectrum, Spectrogram or Audio Waveform. A connected file missing an audio track is reported as a warning.'],
            ['Read Oscilloscope samples', 'An issue reading the selected portion of a track. Routine playback and repeated background failures are throttled or omitted.'],
            ['Build playback waveform', 'An issue extracting audio for the player timeline. A silent video can play with just its video timeline.'],
            ['Set or reset the default project folder', 'The result of changing the first-save location. Profile diagnostics omit the folder path.'],
            ['Enable or disable imported file auto-refresh', 'The result of changing the Workspace preference in this profile.'],
          ] },
          { title: 'Source changes and workflow runs', terms: [
            ['Refresh imported files', 'Forge groups the changed sources it processes in one check. Details show counts, the project revision and duration. A rejected replacement is a warning. Unchanged sources and routine checks create no entry.'],
            ['Complete Calendar schedule mark', 'The result of recording completion in Calendar after a scheduled workflow. Search by the reference to find related workflow events. If a workflow task fails, inspect its error and check the Calendar mark.'],
            ['Send Signal Timer pulse', 'Each emitted timer pulse has an event. Trigger shows One-shot timer or Repeating timer. Search by the reference to see the downstream steps from that pulse.'],
            ['Save workflow files', 'Saver failures distinguish an invalid Export path, a destination folder Forge cannot open or create, and a file write or replacement failure. Diagnostic events omit the destination path.'],
          ] },
          { title: 'File analysis events', terms: [
            ['Metadata shortcut', 'Show events from Metadata Inspection, Metadata Cleaner and the signed runtime. Search by an event name or reference when you need a particular step.'],
            ['Metadata Inspection', 'Logs records completed deep and forensic scans, import observations, content and full-video analyses, and report or asset exports. A canceled analysis or export is shown as canceled.'],
            ['Metadata Cleaner', 'Open the Cleaner workflow step for its mode, completed and failed counts, trigger and duration. A partial batch has a warning and no completion signal. The connected Dataset identifies the failed inputs, including PDFs that could not be flattened.'],
            ['Signed Metadata runtime', 'A preparation event identifies a descriptor, download or installation failure. Use File analysis in Settings to check the component and retry. Logs omit metadata values, prompts, extracted text, file names and paths.'],
          ] },
          { title: 'Keep local diagnostics bounded', paragraphs: [
            'Use Log storage in Logs or Settings → Storage & backups. Select how many days to keep, clean expired entries immediately, or clear the diagnostic logs with confirmation.',
            'Forge applies retention and rotates diagnostics at its storage limits. Cleanup applies to this profile’s diagnostics. Project workflow records are available as individual files in the project’s .history folder.',
          ] },
        ],
        related: ['workflow-history', 'workflow-troubleshooting', 'node-editor', 'node-layout', 'node-saver', 'node-signal-timer', 'settings-performance', 'settings-metadata', 'live-file-sources', 'settings-storage'],
      },
    ],
  },
];

export const pipelineNodeHelp = new Map(applicationChapters.find(chapter => chapter.id === 'pipeline-reference')?.articles
  .flatMap(article => article.sections.flatMap(section => section.terms ?? [])));
