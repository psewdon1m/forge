import type { DocChapter } from './documentation-types';
import { monitorLabels } from './monitor-labels';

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
            ['Lens', 'Adjust radial distortion, anamorphic squeeze and curvature on each axis. The white grid in the node preview shows the mapping over the source image. Only the image is passed to other nodes. Image out carries the warped image at the input dimensions.'],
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
        ], paragraphs: ['BiRefNet v2 and Depth Anything V2 are included in Forge. A connected depth map can supply depth directly. Running Select Object before installing SAM 3 opens its card in Settings → Components.'] }],
        related: ['settings-components', 'pipeline-compositing', 'diagnostic-logs'],
      },
      {
        id: 'pipeline-monitors', title: 'Monitor a Pipeline stage',
        summary: 'Attach image scopes to processing stages and audio scopes to media inputs.',
        sections: [
          { title: 'Measure an image or video', terms: [
            [monitorLabels.vectorscope, 'Chroma magnitude and hue distribution.'],
            [monitorLabels.histogram, 'Distribution of values across luminance or color channels.'],
            [monitorLabels.rgbParade, 'Channel levels along the source image’s horizontal axis.'],
            [monitorLabels.waveform, 'Luminance levels along the source image’s horizontal axis.'],
            [monitorLabels.wavelength, 'Dominant wavelengths estimated from display RGB.'],
            [monitorLabels.falseColor, 'Color signal zones using fixed, spectrum, custom, RED KOMODO Video IRE or matching ARRI LogC profiles.'],
            [monitorLabels.stopZone, 'Measure stops relative to the configured gray reference. Black and samples outside the editable palette have separate colors.'],
            [monitorLabels.zebra, 'Show two independent threshold or range masks by luma or RGB channel. Configure the stripe direction for each mask.'],
          ], paragraphs: ['Connect Image out to measure a Pipeline stage. Connect Media A or Media B from Import to inspect a media file directly.'] },
          { title: 'Exposure monitors', paragraphs: [
            'On Space, connect a source or Editor’s Files output directly to Media. The monitors see saved photo edits and the latest rendered video. Open Video controls to play or seek to a frame.',
            'The preview and the Plain show a blank monitor when there is no input.',
            'Open the monitor to fit the full image in the workspace. Drag with Analysis area enabled to select a rectangle, or click to select one source pixel. With Analysis area off, click to pin a pixel across exposure monitors on the same source. Monitor settings are saved with the project.',
            'Stop Zone Map starts with anchors from −6 through +6 stops. False Color shows the active profile’s zones. Open Statistics and export for numeric boundaries, unmapped coverage and separate signal, code boundary and known source diagnostics.',
            'Save statistics as JSON, per-pixel maps and flags as FEM1, or the visible overlay as PNG. The statistics and maps include the effective color space and the pixel bounds used for analysis.',
            'For RGB8 frames of at least 65,536 pixels, False Color, Stop Zone Map and Zebra can draw overlays and calculate live statistics with WebGPU. Source precision, adapter limits and the Hardware acceleration preference determine when the monitor uses the CPU. The exported files use the reference CPU calculations.',
            'Use Native RGB for a known unprocessed PNG, TIFF or JPEG. Select its transfer function, primaries, code range and stage. Camera warnings need matching pre-LUT LogC. Playback uses the decoded display frame. For scene-linear RAW and EXR, use Automatic.',
          ] },
          { title: 'Wavelength Preview and Exact', paragraphs: [
            'Preview uses up to 65,536 samples chosen across the image. Exact uses every pixel in the selected area at full resolution, including Pipeline renders, and runs on the CPU. The default sampled Preview can use WebGPU on large frames after Forge compares speed and matching counts with the CPU.',
            'Open Analysis area to draw a rectangle or inspect a source pixel. Plot settings controls neutral distance, minimum luminance and visual smoothing. Pixel count and Luminance weighted answer different questions, and the plot estimates dominant wavelengths from RGB using sRGB, D65 and the CIE 1931 2° observer.',
            'Forge keeps Wavelength preferences on this device for each node. Exposure monitor preferences travel with the project.',
          ] },
          { title: 'Check a known signal', steps: [
            'Add Reference Monitor on Space. Connect its Image output to an exposure monitor or to Pipeline’s Image input.',
            'Open Stop Zone Map with Automatic input and Middle gray set to 0.18. The dedicated gray patch reads about zero stops relative to gray.',
            'Use RGB Parade to inspect the RGB and CMY patches, or Waveform to see the gray steps and ramp. Take measurements on the original branch to avoid changes introduced by adjustments.',
          ] },
          { title: 'Compare two points', paragraphs: [
            'Connect one instance before an adjustment and another after. The scopes render inside their Pipeline cards. On Space, the corresponding standalone scope has a larger Plain with a pointer readout.',
          ] },
          { title: 'Read audio', terms: [
            [monitorLabels.frequencySpectrum, 'Displays levels across frequency at the current playback position.'],
            [monitorLabels.spectrogram, 'Maps changing frequency content across time.'],
            [monitorLabels.audioWaveform, 'Shows the signal envelope across the file.'],
            [monitorLabels.oscilloscope, 'Shows individual audio samples on a millisecond scale.'],
          ], paragraphs: ['Connect Media A or Media B from Import to Audio. The controls are on the card. When the source plays, the monitor follows its playback position.'] },
        ],
        related: ['node-reference-monitor', 'node-vectorscope', 'node-histogram', 'node-rgb-parade', 'node-waveform', 'node-wavelength', 'node-false-color', 'node-stop-zone', 'node-zebra', 'diagnostic-logs'],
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
        id: 'settings-ai', title: 'AI connections', action: 'ai',
        summary: 'Use a profile-wide Codex, Google or local model connection.',
        sections: [{ title: 'Connections', paragraphs: [
          'Initial profile for new AI projects sets the starting resource budget. Change an existing project from Project Settings on Space. Offline component checks show files and caches found on this computer.',
          'Manage agents opens the MCP grants for Local, Codex and Antigravity. Each Agent chat has separate tool switches. View AI logs shows connection checks, indexing and tool activity.',
          'Choose Check to discover an existing ChatGPT or Google session. Sign in only when needed. The client owns credentials. Disconnect prevents new calls in Forge. It keeps the external account signed in.',
          'Local uses a loopback Atomic Engine server. Check its port or start the managed Qwen installation. The displayed window comes from the model server. A cloud budget is an estimate for the context assembled by Forge.',
          'OpenAI and Google are restricted to Agent until isolation of their native tools and account memory can be verified. Research can use Local or Evidence Only. Mind uses an offline Docker image with a separate local inference relay.',
          'A project ZIP includes the research database, copied sources, findings and conversations. Treat it as sensitive. The model weights, client credentials and extra directory grants stay outside it.',
        ] }],
        related: ['agent-ai','node-development','node-rag','node-study','node-agent','node-project-settings'],
      },
      {
        id: 'settings-workspace', title: 'Workspace preferences', action: 'workspace',
        summary: 'Set up canvas navigation and choose when imported file cards update.',
        keywords: 'Project Setup journal SSH AGENTS.md Tab menu Recents drag preview tilt drop pointer address color auto refresh source changes external files live import settings blocked hosts link inspection Indicator signal Framework rulers guides accent panel border schematic export pdf canvas logs clipboard copy image typing practice',
        sections: [{ title: 'Canvas and file options', terms: [
          ['Snap to grid', 'Align supported moves and sizes to the grid. Existing nodes follow the point you grabbed. Dropping a new node or template from the Tab menu places its top-left corner at the exact pointer position. You can also toggle the grid from the canvas.'],
          ['Tab menu', 'Drag from the menu in Space, Schematic or Pipeline. Preview tilt follows movement and scales with item size. In Space and Pipeline, Recents appears after the first insertion. The node list and template library scroll independently.'],
          ['Project Setup', 'Create starter documents or SSH keys on the Space card. View Project Setup logs shows creation results and conflicts. Match successful events to .history by reference.'],
          ['Grid spacing', 'Set the grid in Space and Schematic. Choose 8, 16, 24, 32, 48 or 64 px. The default is 16 px.'],
          ['Show minimap', 'Show the navigable overview in Space, Schematic and Pipeline. It is on by default.'],
          ['Auto-refresh imported files', 'On by default. Space and Schematic files follow changes at the original path, including replacements written by Saver, and publish updated versions to connected nodes. Turning this off pauses that refresh. Directory continues to read its selected folder live.'],
          ['Framework workspace settings', 'Open the Workspace settings panel in Framework to change colors, rulers and snapping for that canvas. Panels dock to the sides or move and scale with the artwork. Forge stores these choices with the project.'],
          ['Framed groups', 'In Space, Schematic and Pipeline, a card belongs to a framed group while its full bounds fit inside. Drawn frames snap outward so the enclosed selection stays inside. View Canvas logs to find recorded membership changes on Space.'],
          ['Link Inspection', 'Under Settings → Workspace → Link Inspection, enter one exact domain per line and choose Save blocked hosts. List subdomains separately. The list applies to this profile across all projects. Web, Sources and Cinema color the address text after a local check. Saving the list cancels active inspections and refreshes open Link Inspection inputs. Green means no local warnings, yellow asks for review and red blocks loading.'],
          ['File → Agents', 'Open the agent guide, copy the configuration for Codex or Antigravity and manage permissions separately. Link Inspection gives agents local checks and saved reports. Approve network operations in the node. Settings → Workspace → Manage agents opens the same page.'],
          ['View Indicator logs', 'Find a flash by its node ID or follow the same signal through the workflow using its reference.'],
          ['Templates', 'Use File → Templates to manage your personal Space and Pipeline libraries. Drag a template from the right of the matching canvas menu to preview its connections and size. View template logs shows saves, insertions and deletions.'],
          ['View import logs', 'See results by dialog, drag and drop or clipboard, including drops rejected before copying starts. For the dialog, processing time starts after file selection and ends before the preview appears.'],
          ['View Schematic logs', 'Find Schematic graph edits, transfers from Space, and PDF and JSON activity.'],
          ['View Copy image logs', 'Check whether Forge wrote the selected image to the system clipboard.'],
          ['Practice nodes', 'Choose exercises in Typing Trainer’s Practice settings. Find creation and save events with View practice logs.'],
          ['View Framework logs', 'See imports, Auto Mask, automatic workspace saves and exports from Framework.'],
        ] }],
        related: ['group-templates', 'space-navigation', 'scheme-canvas', 'live-file-sources', 'node-layout', 'node-typing-trainer', 'diagnostic-logs'],
      },
      {
        id: 'settings-performance', title: 'Performance preferences', action: 'performance',
        summary: 'Control GPU acceleration, the detail used in Pipeline previews, and the resource overlay.',
        keywords: 'gpu fps cpu ram hardware preview fast balanced detail editor render nvenc cuda',
        sections: [{ title: 'Graphics and diagnostics', terms: [
          ['Hardware acceleration', 'Image scopes and new video renders use the preference immediately. Live Editor effects can fall back to software. Restart Forge to apply the preference fully to the interface and other live previews.'],
          ['Editor video render', 'With acceleration enabled, Forge tries NVIDIA NVENC for supported encodes and CUDA decoding where available. It can use CPU encoding, CPU decoding, or both as required. Video filters may still run on the CPU.'],
          ['View render logs', 'Open Logs filtered to Editor video renders to check the request, processing path, fallback and duration.'],
          ['Pipeline preview quality', 'Fast uses smaller working previews. Balanced is the default. Detail uses larger previews where possible. Pipeline can reuse results for unchanged branches. The graph determines the final resolution and Export controls the file format.'],
          ['Show resource indicators', 'Display CPU, RAM, disk and FPS in Space and Pipeline. The dot reflects the canvas rendering rate. Turning this off removes the overlay and stops its sampling.'],
          ['View image scope logs', 'Find failed sample reads, backend decisions and analysis or exposure export failures on Space. Search by the full monitor name.'],
          ['View Pipeline logs', 'Find Pipeline batch results, failed preview reads and monitor events, including Exact wavelength analysis and failed full-frame reads.'],
          ['Monitor analysis', 'Vectorscope, RGB Parade and Waveform can use WebGPU starting at 65,536 pixels per frame. Histogram can share a GPU batch with another monitor. False Color, Stop Zone Map and Zebra can accelerate RGB8 overlays and live statistics. Wavelength uses WebGPU for 4K or larger frames after confirming a speed gain and agreement with the CPU. Audio analysis runs on the CPU.'],
          ['Monitor settings', 'Open False Color Monitor, Stop Zone Map Monitor or Zebra Monitor to change input interpretation, profile or measurement area. Forge saves these choices in the project.'],
        ] }],
        related: ['pipeline-graph', 'pipeline-monitors', 'node-editor', 'diagnostic-logs'],
      },
      {
        id: 'settings-playback', title: 'Playback preferences', action: 'playback',
        summary: 'Set the starting volume and looping for local file players, or open Cinema diagnostics.',
        keywords: 'cinema web mute volume playback fullscreen audio video logs',
        sections: [{ title: 'Audio and video options', terms: [
          ['Default volume', 'The default is 100%. It sets the volume of audio previews and the starting volume of expanded audio and video players. Canvas video stays muted.'],
          ['Loop audio and video', 'On by default. Playback repeats after reaching the end once you have started it. Disable it to stop at the end.'],
          ['Move between views', 'An active file player continues in the same project. Stop playback from the original player or close the project.'],
          ['Cinema and Web', 'Use the speaker button in the node to control browser sound. Expand player in Cinema or use the website’s fullscreen control to fill the display. Press Escape to return.'],
          ['Cinema shortcuts', 'With the player focused, Tab toggles Chat in either view. Ctrl+Shift+J focuses the message field when opening Chat. Ctrl+Tab saves the current frame as PNG and shows a brief confirmation.'],
          ['Cinema outputs', 'Batch supplies the current video’s Markdown and PNG files. Signal or Export ZIP creates one Archive with the chat, captures and palette across videos.'],
          ['View Cinema logs', 'Find frame capture results, ZIP exports, hard reloads and playback failures.'],
        ] }],
        related: ['file-viewer', 'node-cinema-viewer', 'diagnostic-logs'],
      },
      {
        id: 'settings-metadata', title: 'File analysis and the Metadata runtime', action: 'metadata',
        summary: 'Check whether the signed local analysis tools are ready and recover from an interrupted installation.',
        keywords: 'metadata runtime Include private details in Data Dataset c2pa ocr yolox 7zip install retry file analysis',
        sections: [
          { title: 'Tools supplied by Forge', paragraphs: [
            'The standard installation includes ExifTool, FFmpeg and FFprobe for file properties and media streams. The extended runtime adds C2PA verification, YOLOX object detection, OCR and 7-Zip. Search by description, speech transcription and USD processing have separate downloads in Settings → Components.',
            'Use Settings → File analysis to check the signed runtime status. The full Windows installer includes the runtime. An update can prepare it after Forge opens.',
            'Forge renders PDF pages for layer comparison and cleaning. The extended component supplies OCR to help identify text in the compared regions.',
          ] },
          { title: 'Choose what Dataset receives', paragraphs: [
            'Open Metadata Inspection and find Data → Dataset beside the file preview. By default, linked sheets receive a public summary. Select Include private details in Data to include filenames, tags and extracted evidence in those sheets and their exports.',
          ] },
          { title: 'Recover an interrupted installation', steps: [
            'If installation fails, choose View Metadata logs and open Prepare signed Metadata runtime. The event distinguishes a descriptor, download or installation failure.',
            'Choose Retry installation to fetch and verify the component for your current release. The full installer can install the bundled component offline.',
          ] },
        ],
        related: ['node-metadata', 'metadata-evidence', 'metadata-intelligence', 'node-metadata-cleaner', 'node-content-redaction', 'settings-components', 'diagnostic-logs'],
      },
      {
        id: 'settings-components', title: 'Manage local components', action: 'components',
        summary: 'Install, cancel or remove downloadable components.',
        keywords: 'sam 3 select object owl-vit whisper openusd windows cpu memory disk download cancel remove',
        sections: [
          { title: 'Check and install', steps: [
            'Open Settings → Components. Forge checks Windows architecture, system RAM and available disk space. Each card shows the current package size and additional disk space for runtime setup.',
            'Review License, choose Install, then Accept terms and install. Forge downloads pinned files and checks their sizes and checksums.',
            'Use Cancel download on the card to stop that installation. Retry can reuse downloaded files that pass verification. Use Remove on an installed card, or Clear download to discard files retained after a failed or canceled setup. Choose Back to return when you came from a node.',
          ] },
          { title: 'Downloadable features', terms: [
            ['Find objects by description', 'OWL-ViT searches for specified objects in Metadata Inspection.'],
            ['Local speech transcription', 'Whisper transcribes speech in Metadata Inspection and recordings in Research.'],
            ['Binary USD support', 'OpenUSD enables Metadata Cleaner to clean binary layers and verify supported USD scenes.'],
            ['Object masks from text and points', 'SAM 3 powers Select Object in Pipeline.'],
          ], paragraphs: ['Templates reuse installed components. If a required component is missing, follow the link shown after inserting the group.', 'Components run locally. Forge keeps them in the current profile when it updates, so features can reuse them without downloading them again.'] },
          { title: 'Built-in models', terms: [
            ['Foreground separation', 'BiRefNet v2 powers Auto Mask in Pipeline and on imported images in Framework.'],
            ['Depth estimation for parallax', 'Depth Anything V2 estimates relative depth in Pipeline. A connected depth map can also supply depth.'],
          ] },
        ],
        related: ['pipeline-components', 'node-layout', 'node-research', 'node-metadata-cleaner', 'settings-updates', 'diagnostic-logs'],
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
            ['Tab', 'Open the creation menu in Space, Pipeline or Schematic. You can also double-click empty canvas.'],
            ['Left Alt + scroll down', 'Return directly from any File page to the canvas or node you left. Back returns one step through the pages you visited.'],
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
          ['Default project folder', 'Choose where the first-save dialog starts on this device. Forge falls back to Documents if the chosen folder is unavailable. Reset also returns to Documents. Saver cards and Framework exports have their own destinations.'],
          ['Project archives', 'Export the open project, or inspect a backup and restore it as a copy.'],
          ['Application settings', 'Export or restore the profile’s startup, workspace, preview and playback preferences. The default project folder is stored on this device separately from the settings ZIP. Inspect a ZIP before confirming a restore.'],
          ['Editor adjustments', 'Photo settings and video timelines are saved in the project database. Use File → Archive to include the database in a full project ZIP.'],
          ['Framework workspace and jobs', 'Canvas artwork, imported project assets, guides, panels and job settings belong to the project. Use a project archive to back them up. To reuse saved jobs after a move or restore, check whether their destination folders are still available.'],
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
        keywords: 'stable github http 403 429 rate limit retry installed version verified view check event release downloads',
        sections: [
          { title: 'Check and install', steps: [
            'Start Forge through its installed launcher and open Settings → Updates. Check the version and release channel, then choose Check for updates.',
            'Review the signed release’s notes and choose Install. Pick a destination for the settings backup ZIP. Keep the backup until the new version has started successfully.',
            'If the job is prepared but waiting, reopen Updates and choose Continue installation with the original ZIP.',
            'After an update, installed downloads are available under Settings → Components when you open the same Forge profile.',
          ] },
          { title: 'Update service unavailable', paragraphs: [
            'If the installed slot could not be verified, reopen the app through Forge Launcher and retry Check for updates. If it still cannot verify, use Open release downloads to choose the Windows installer from the published releases.',
            'View update logs opens updater events. View check event goes directly to the displayed reference. A full check selects the highest eligible signed Stable release even when GitHub’s Latest label points to an earlier release.',
          ] },
          { title: 'GitHub temporarily limits update checks', paragraphs: [
            'If the Stable release listing is rate-limited, Updates shows when a full check can run again. Checking again during that pause reuses the same result and Logs reference in the current Forge session. Open release downloads is available during the pause.',
            'Installed version verified means the signed public Latest release matches the installed version and package. A full Stable listing check is still pending. Logs records the rate limit as a warning with the HTTP status and host.',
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
            'Save pending edits. Use File → Archive for a full ZIP in the project’s .archive folder. It includes .ssh and its private keys. When Forge asks about research data, confirm to include sources, indexes, findings and chats or cancel the archive. Settings → Storage & backups → Export project uses separate backup rules.',
            'Keep the ZIP in a location you can reach after moving or losing the original project. The archive preserves project references and versions needed by the backed-up state.',
          ] },
          { title: 'Restore to a new location', steps: [
            'Choose File → Restore Archive, select the archive, then select a destination. Forge verifies the archive, restores the project and opens it.',
            'If you want to inspect a backup first, use Inspect archive under Storage & backups. Verify the project name and revision, then choose Restore as copy.',
          ] },
          { title: 'Match the backup to the job', terms: [
            ['Project archive', 'Restores the project, files and history represented by that archive.'],
            ['Documentation Archive', 'Use File → Restore Documentation Revision on a ZIP containing .forge. Forge creates a separate project. It checks original paths and matches files anywhere in the ZIP by size and SHA-256. For an unfamiliar project, you can skip checking saved paths.'],
            ['Missing files', 'Red cards identify unresolved assets. Right-click one and select Locate missing files or Locate missing folder. Forge verifies file size and SHA-256. Reconnect all files before creating a full archive.'],
            ['Settings backup', 'Restores the supported profile preferences through Inspect settings archive.'],
            ['Update backup', 'The ZIP selected during installation. Use the original ZIP when the updater asks for it.'],
          ] },
        ],
        related: ['project-revisions', 'node-documentary', 'settings-updates', 'settings-storage'],
      },
      {
        id: 'diagnostic-logs', title: 'Read and manage Logs', action: 'logs',
        summary: 'Use File → Logs to find warnings, errors and details about what Forge was doing.',
        keywords: 'debug error warning info diagnostics logs retention cleanup export audio analysis oscilloscope waveform trigger settings calendar timer repeat saver destination source refresh editor draft save video render nvenc gpu cpu fallback layout import frames job files svg pipeline model install image scopes exposure false color stop zone zebra reference monitor wavelength exact webgpu group membership templates save insert delete rate limit stable github ai workspace development rag agent mcp qwen research transcription whisper html vless proxy sources typing cinema chat capture frame schematic framework export pdf',
        sections: [
          { title: 'Investigate an event', steps: [
            'Open Logs and filter by level or search by text. Click the filter in the title-bar path to switch components or show all events. A change of filter closes the current event and starts at the newest matching page. Debug and Info help reconstruct what happened. Warning and Error draw attention to failures or recoverable problems.',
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
          { title: 'Files and local components', terms: [
            ['Files shortcut', 'Find imports by dialog, drag and drop or clipboard. A rejected file drop can appear before copying starts. For the dialog, import duration starts after selection and excludes card and preview loading.'],
            ['Copy image to clipboard', 'Find the result and duration of writing a Space image as PNG to the system clipboard. File names and image pixels stay out of Logs.'],
            ['Open HTML preview', 'Find errors while reading a local HTML file to open its isolated preview. The record omits the HTML contents and preview address.'],
            ['Components shortcut', 'Find installation, cancellation and removal events for SAM 3, OWL-ViT, Whisper and OpenUSD. Prepare built-in components records unpacking of the bundled tools on a managed installation.'],
            ['AI Workspace shortcut', 'Use component:ai workspace for profile checks, Live and Snapshot updates, RAG indexing, Research and Agent activity. A project .history record carries the correlation ID in brackets. Input text, file paths, URLs and model replies stay out of these records.'],
            ['Agents shortcut', 'Use component:agents for Local, Codex and Antigravity access decisions, MCP work and Agent tool calls.'],
            ['Research shortcut', 'Find answers, evidence extraction, findings, measurements and earlier audio transcription attempts, including cancellations, a missing component and provider errors. The event stores the result, duration and context IDs. The WAV, transcript and provider address stay out of Logs.'],
            ['Updates shortcut', 'Find verification and preparation failures and temporary GitHub limits. A rate-limit event shows the earliest full check time and whether the installed release was verified. Open the event from Settings → Updates.'],
            ['Link Inspection shortcut', 'Review local checks, navigation decisions, blocklist changes, visits, QR reads, Mozilla catalog checks, GitHub reads and report updates. LINK_WARNING means review, LINK_BLOCKED marks a block, LINK_INCOMPLETE marks missing coverage and LINK_CONSENT_REQUIRED marks a denied request. Search by the reference in .history. Events omit addresses, host lists, page text and screenshots.'],
            ['Web shortcut', 'Find hard reload requests in Web and the result of changing VLESS for a Web card, Sources node or saved link. URLs and proxy credentials stay out of Logs.'],
          ] },
          { title: 'Schematic and Cinema', terms: [
            ['Documentation shortcut', 'Find changes to Include .forge, revision exports, path conflicts, restores and reconnections. A warning gives the number of missing files. Logs omit saved paths and file contents.'],
            ['Templates shortcut', 'Find saves, insertions and deletions in both libraries. A completed drop records the same insertion as a click. Previewing or canceling creates no insertion event. Log entries omit template names, file names and node contents.'],
            ['Canvas shortcut', 'Find committed edits including moves, group changes and transfers between Space and Schematic. To check an insertion from the Tab menu, look for the creation event or use Templates for a group. Search for group membership to see operations that updated framed memberships. One operation can update several groups in the same revision.'],
            ['Schematic shortcut', 'Find graph edits and PDF and JSON activity, including the result and elapsed time. PDF export uses Fit all regardless of the open viewport.'],
            ['Cinema shortcut', 'Find capture results, ZIP exports started by Export ZIP or Signal, hard reload requests, and playback failures. Details omit page addresses, chat text and media.'],
          ] },
          { title: 'Framework imports and exports', terms: [
            ['Framework shortcut', 'Filter to Framework image imports, Auto Mask, workspace saves and exports. Successful automatic saves are Debug events.'],
            ['Export results', 'Quick export, Render frames, individual jobs and active jobs have distinct events. Details include the trigger, duration and file or job counts where available. A batch that writes some files and fails other jobs is a warning. Export Manager shows the failing jobs.'],
            ['Project Setup', 'Filter by Project Setup to find file creation attempts and conflicts. Match the reference of a successful action to .history. Entries omit key names and contents.'],
            ['Project history', 'Actual Framework export runs are also recorded in the project’s .history. Match a history entry’s run UUID to its Logs reference.'],
          ] },
          { title: 'Pipeline models and image scopes', terms: [
            ['Pipeline shortcut', 'Show batch runs, monitor backend decisions and failures preparing previews or reading scope samples. Run on a Select Object node with SAM 3 missing to open its card in Settings → Components.'],
            ['Missing analysis component', 'Metadata Inspection records requests for missing downloads as warnings. Open the affected node to go to the matching component card.'],
            ['Image scopes shortcut', 'Show Reference and Wavelength Monitor creation, failed sample reads and monitor decisions on Space. Exposure events name the monitor and report measurement or export failures. Exact Wavelength analysis records CPU use and a warning if it fails. Routine frame reads are omitted.'],
          ] },
          { title: 'Audio and settings events', terms: [
            ['Analyze audio overview', 'An issue while preparing Spectrum, Spectrogram or Audio Waveform. A connected file missing an audio track is reported as a warning.'],
            ['Read Oscilloscope samples', 'An issue reading the selected portion of a track. Routine playback and repeated background failures are throttled or omitted.'],
            ['Build playback waveform', 'An issue extracting audio for the player timeline. A silent video can play with just its video timeline.'],
            ['Practice shortcut', 'Find creation and save events for Typing Trainer. Prompts, answers and result values stay out of Logs. Open it from Workspace settings with View practice logs.'],
            ['Set or reset the default project folder', 'The result of changing the first-save location. Profile diagnostics omit the folder path.'],
            ['Enable or disable imported file auto-refresh', 'The result of changing the Workspace preference in this profile.'],
          ] },
          { title: 'Source changes and workflow runs', terms: [
            ['Agents shortcut', 'Find grants, denials, resets, revocations, edits and workflow steps. Use the pulse reference to trace a run in .history. Diagnostics omit graph contents, scripts and note text.'],
            ['Terminal shortcut', 'Filter by Python runs, failures and stops. Match the reference to project history. Script contents and console output stay out of Logs.'],
            ['Indicator shortcut', 'Each activation records the receiving node and the signal reference. Use that reference to inspect related workflow steps.'],
            ['Refresh imported files', 'Forge groups the changed sources it processes in one check. Details show counts, the project revision and duration. A rejected replacement is a warning. Unchanged sources and routine checks create no entry.'],
            ['Complete Calendar schedule mark', 'The result of recording completion in Calendar after a scheduled workflow. Search by the reference to find related workflow events. If a workflow task fails, inspect its error and check the Calendar mark.'],
            ['Send Signal Timer pulse', 'Each emitted timer pulse has an event. Trigger shows One-shot timer or Repeating timer. Search by the reference to see the downstream steps from that pulse.'],
            ['Save workflow files', 'Saver failures distinguish an invalid Export path, a destination folder Forge cannot open or create, and a file write or replacement failure. Diagnostic events omit the destination path.'],
          ] },
          { title: 'File analysis events', terms: [
            ['Metadata shortcut', 'Show events from Metadata Inspection, Metadata Cleaner and the signed runtime. Search by an event name or reference when you need a particular step.'],
            ['Metadata Inspection Data mode', 'A log entry records switching the linked Dataset between a public summary and private inspection details. The event omits the report data.'],
            ['Metadata Inspection', 'Logs records completed deep and forensic scans, import observations, content and full-video analyses, and report or asset exports. A canceled analysis or export is shown as canceled.'],
            ['Metadata Cleaner', 'Open the Cleaner workflow step for its mode, completed and failed counts, trigger and duration. A partial batch has a warning and no completion signal. The connected Dataset identifies the failed inputs, including PDFs that could not be flattened.'],
            ['Privacy', 'Search component:Privacy for Content Redaction mask searches, approvals and verified renders. Source excerpts and recognition terms stay out of Logs.'],
            ['Dataset', 'Search component:Dataset for workbook exchanges and Signal runs that publish one CSV per worksheet.'],
            ['Signed Metadata runtime', 'A preparation event identifies a descriptor, download or installation failure. Use File analysis in Settings to check the component and retry. Logs omit metadata values, prompts, extracted text, file names and paths.'],
          ] },
          { title: 'Keep local diagnostics bounded', paragraphs: [
            'Use Log storage in Logs or Settings → Storage & backups. Select how many days to keep, clean expired entries immediately, or clear the diagnostic logs with confirmation.',
            'Forge applies retention and rotates diagnostics at its storage limits. Cleanup applies to this profile’s diagnostics. Project workflow records are available as individual files in the project’s .history folder.',
          ] },
        ],
        related: ['workflow-history', 'workflow-troubleshooting', 'node-editor', 'node-layout', 'node-saver', 'node-signal-timer', 'settings-performance', 'settings-components', 'pipeline-monitors', 'settings-metadata', 'live-file-sources', 'settings-storage'],
      },
    ],
  },
];

export const pipelineNodeHelp = new Map(applicationChapters.find(chapter => chapter.id === 'pipeline-reference')?.articles
  .flatMap(article => article.sections.flatMap(section => section.terms ?? [])));
