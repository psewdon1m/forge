import { monitorLabels } from './monitor-labels';

const descriptions = new Map(Object.entries({
  'file': 'Create, open, save or archive a project. This menu also opens Settings, Logs, Documentation, Agents and Templates. Use the title-bar path to switch sections.',
  'edit': 'Undo and redo changes, manage the selection, or view project information.',
  'agents': 'Review MCP grants for Codex, Antigravity and Local. The guide covers Project Setup, journals and workflow approvals. Use the title-bar path to choose a section.',
  'view': 'Change the canvas view, open Data Links or control the application window.',
  'undo': 'Revert the latest undoable project change.',
  'redo': 'Reapply the last change that was undone.',
  'undo (action)': 'Revert the latest undoable project change.',
  'new project': 'Start a draft. Save it to choose a project name and folder.',
  'open project': 'Choose the folder of an existing Forge project.',
  'open recent': 'Hover or click to show recent projects. Ctrl-click a project to open it in the background. Opening normally reuses an empty draft tab.',
  'save project': 'Commit pending edits. If this is a draft, choose its name and folder.',
  'save version': 'Record the current state as a saved project revision.',
  'save project as': 'Choose a name and permanent folder for this draft.',
  'revert to saved project': 'Restore the project to its last saved state.',
  'merge project': 'Bring another Forge project into the current project.',
  'archive': 'Create a full project ZIP in .archive, including private keys in .ssh. Review research data before confirming.',
  'include .forge': 'Save the canvas and its file references for restoration. Connect files to Assets to include their contents.',
  'restore documentation revision': 'Open a revision containing .forge as a new project. Forge checks saved file locations and matches contents by SHA-256.',
  'locate missing files': 'Select one or more files. Forge reconnects matching contents even if the filenames changed.',
  'locate missing folder': 'Search this folder and its subfolders for files matching the saved checksums.',
  'restore archive': 'Choose a project ZIP and a destination. Forge restores and opens the copy.',
  'remove from recent projects': 'Remove this project from the recent list. You can reopen its folder later.',
  'delete project': 'Remove this project from the list and delete its folder after confirmation.',
  'close project': 'Close this project tab. Forge prompts if there are unsaved changes.',
  'close all projects': 'Close all open project tabs. Forge prompts if there are unsaved changes.',
  'close without saving': 'Discard changes that have not been saved and continue closing.',
  'save and close': 'Save the current changes before closing.',
  'project settings': 'Open the project management screen.',
  'project info': 'Show the current project’s location, revision and details.',
  'project name': 'Enter the name displayed on the project tab and in Recent projects.',
  'settings': 'Open application preferences.',
  'logs': 'Inspect local diagnostics and copy references for individual warnings or errors.',
  'logs guide': 'Open the guide to log events, filtering, export and retention.',
  'documentation': 'Open the Forge guide and the reference for nodes, ports and settings.',
  'back': 'Return one step. From a File page, hold Left Alt and scroll down to return directly to the canvas or node you left.',
  'back to links': 'Return to the list of links in this Sources node.',
  'new node': 'Press Tab or double-click empty canvas to open the node menu. Click to insert at the menu position. Drag to preview the item at this zoom. It tilts with motion and levels out at rest. Drop to place its top-left corner at the pointer. Space and Pipeline show Recents after first use.',
  'templates': 'Manage your personal Space and Pipeline libraries. Open the matching canvas and press Tab to insert a template.',
  'save as template': 'Save this group, its settings, internal connections and files in your personal library.',
  'template name': 'Choose a name to find this group in the Tab menu and File → Templates.',
  'view project setup logs': 'Check starter document and key pair creation. Match the reference to the project’s .history entry.',
  'view template logs': 'Find saves, insertions and deletions for both template libraries.',
  'note': 'Place a text note on this canvas.',
  'checklist': 'Place a checklist on this canvas to track tasks.',
  'search objects': 'Filter the available objects by name.',
  'junction': 'Route one input to several compatible destinations. A visual junction can temporarily pass a video and still accept a still image later.',
  'reference monitor': 'Place a 16-bit sRGB reference chart with RGB and CMY patches, a gray wedge and a ramp. Connect Image to a scope or Pipeline.',
  'import files': 'Add one card per local file. If auto-refresh is enabled, the cards follow changes at their original paths.',
  'import media': 'Add supported images, videos or artwork to this Gallery.',
  'import canvas': 'Load the Schematic from a Forge canvas JSON file.',
  'save canvas': 'Export this Schematic and its connections to a JSON file.',
  'data links': 'Inspect typed connections or connect an output to an input by name.',
  'snap to grid': 'Align supported moves and resizes to the grid. Existing nodes follow the point you grabbed. Drops from the node menu use the exact pointer position.',
  'fit all': 'Adjust the view so all content fits in the available area.',
  'reset view': 'Return to the default position and scale.',
  'pan canvas': 'Toggle the hand tool. Hold Space for temporary panning. Drag with the mouse or use two fingers on the touchpad. Escape exits the hand tool.',
  'zoom in': 'Increase the scale of the current view.',
  'zoom out': 'Decrease the scale of the current view.',
  'full screen': 'Expand Forge to fill the display or return to the previous window mode.',
  'minimize': 'Keep Forge running and minimize its window.',
  'maximize / restore': 'Maximize the Forge window or restore its previous size.',
  'close window': 'On Windows, move Forge to the tray. Click its tray icon with either mouse button to reopen the window from the menu.',
  'select all': 'Select all applicable items in the current view.',
  'copy': 'Copy the current selection to the clipboard.',
  'save': 'Apply and store the current changes.',
  'apply': 'Apply the current values.',
  'done': 'Close the current dialog.',
  'cancel': 'Dismiss the current action.',
  'cut': 'Copy the selection to the clipboard and remove it from its current location.',
  'paste': 'Insert the supported contents of the clipboard.',
  'delete': 'Remove the selected item or items.',
  'group': 'Place the selected objects in a shared frame.',
  'group selection': 'Create a group frame around the selection. Objects that fit entirely inside the frame belong to the group.',
  'ungroup': 'Remove the group frame and leave its members on the canvas.',
  'resize group': 'Change the frame boundary. An object belongs to the frame when its entire bounds fit inside.',
  'rename group': 'Edit the label shown on the group frame.',
  'reset color': 'Restore the default color for the selected item or group.',
  'remove link': 'Disconnect these ports.',
  'delete link': 'Disconnect these ports.',
  'at startup': 'Choose whether Forge opens the project picker or the last available project.',
  'grid spacing': 'Set the distance between snap points on the canvases.',
  'show minimap': 'Display the navigable canvas overview.',
  'hardware acceleration': 'Use supported GPU paths for live effects and video encoding. New renders use the saved preference. Restart Forge to apply it fully to the interface.',
  'pipeline preview quality': 'Choose the image detail used in Pipeline Viewer previews while editing.',
  'viewer mode': 'Compare any pair of images or videos. Single shows the selected input.',
  'viewer input': 'Select A or B when the Viewer is in Single mode.',
  'fit viewer': 'Reset zoom and pan in this Viewer.',
  'apply crop': 'Commit the crop and rotation to the output of this Pipeline node.',
  'show resource indicators': 'Show CPU, RAM, disk usage and FPS on Space and Pipeline.',
  'default volume': 'Set the audio preview volume and the starting volume of the expanded player. Canvas video stays muted.',
  'loop audio and video': 'Replay a file from the beginning when it reaches the end.',
  'reset shortcuts': 'Restore the default bindings for all customized shortcuts.',
  'manage log storage': 'Change log retention or clean up the profile’s diagnostic logs.',
  'log storage': 'Review disk usage and choose how long Forge keeps diagnostic events.',
  'export zip': 'Save a diagnostic archive with the retained events and their references.',
  'refresh latest': 'Return to the newest events and include new entries without changing the filter.',
  'latest events': 'Return to the first page of matching diagnostic events.',
  'newer': 'Read the previous page of matching events.',
  'older': 'Read the next page of older matching events.',
  'keep logs': 'Choose how many days to keep local diagnostic events.',
  'clean now': 'Prune expired diagnostics and reclaim unused space.',
  'clear logs': 'Remove the profile’s diagnostic events after confirmation.',
  'copy reference': 'Copy this event’s reference ID for troubleshooting.',
  'open logs': 'Open the application’s diagnostic event list.',
  'search events': 'Find events by text or paste a reference to find related workflow actions. Use levels to narrow results.',
  'file analysis': 'Check or repair the signed component for local analysis and format support.',
  're-run deep': 'Read the original tags and format structures again for this file version.',
  'read deep result again': 'Reload the Deep scan report for the selected file version.',
  'export inspection summary': 'Save a JSON summary with coverage, issue codes and counts. Original tag values and identifying fields stay in the Inspector.',
  'show import source': 'Read the original file dates, sidecars and Windows download zone observed during import and refresh.',
  'hide import source': 'Collapse the recorded source observations.',
  'export evidence summary': 'Save Forensic finding types and coverage. Open the findings in the Inspector to see the underlying evidence.',
  'compare before and after': 'Open a full image or page comparison with the selected earlier version, recovered PDF revision, embedded image or EXIF thumbnail.',
  'review forensic evidence': 'Open the Forensic tab for the evidence behind this risk.',
  'export embedded asset': 'Save the selected resource stored inside this file.',
  'show file structure': 'Return to the top-level structure of the selected file.',
  'analyze content': 'Read a bounded sample using local text, object and media analyzers.',
  'analyze again': 'Run local content analysis for the selected version and current options.',
  'cancel analysis': 'Stop this Intelligence run. Start it again to produce a new report.',
  'export content analysis summary': 'Save analyzer coverage and result counts as JSON. Read the original evidence text inside the Inspector.',
  'analyze full video': 'Inspect the complete clip and report the analyzed video, audio and subtitle tracks.',
  'export video coverage timeline': 'Save time ranges, coverage and result counts as JSONL. Transcripts and exact file identifiers stay in the Inspector.',
  'transcribe with local whisper': 'Run local speech recognition on the standard audio sample.',
  'show all text': 'Clear the current evidence selection and show all matching extracts.',
  'show more text': 'Load more text excerpts from this result.',
  'export project': 'Write the open project and its history to a verified backup ZIP.',
  'inspect archive': 'Read the project name, revision and contents of a backup before restoring it.',
  'restore as copy': 'Extract the verified backup into a separate project folder.',
  'export settings': 'Write the supported profile preferences to a settings ZIP.',
  'inspect settings archive': 'Review a settings ZIP before deciding whether to restore it.',
  'restore settings': 'Apply the preferences in the inspected settings ZIP after confirmation.',
  'check for updates': 'Check for eligible signed Stable releases. During a GitHub request limit, Forge reuses the result until the retry time shown here.',
  'open release downloads': 'Open the published Forge releases in your browser to choose a Windows installer.',
  'view update logs': 'Find GitHub request limits, updater availability, signature checks and preparation results. Use View check event to open a particular result.',
  'view component logs': 'Show the results of optional model installation. Open a failed event for its reference.',
  'view import logs': 'Search imports by dialog, drag and drop or clipboard. The event shows counts and processing time after file selection.',
  'accept terms and install': 'Accept this component’s license, download the local model, and verify that it runs on this computer.',
  'continue installation': 'Resume a prepared update using its original backup ZIP.',
  'uninstall forge': 'Remove Forge and its local profile data after confirmation. Project folders and backups stay on disk.',
  'search settings': 'Find preferences by section or setting name.',
  'search documentation': 'Find topics by title, text or port name. Enter opens the first result.',
  'clear documentation search': 'Clear the query and return to the current documentation topic.',
  'documentation section': 'Choose a chapter of the Forge guide.',
  'open this section in settings': 'Go directly to the preferences explained on this page.',
  'export path': 'Set the destination for this node.',
  'prefix': 'Add text before the original file stem, separated by an underscore.',
  'suffix': 'Add text after the original file stem and before the extension.',
  'compression': 'Choose whether to prioritize quality, file size or a balance of the two.',
  'container': 'Choose ZIP, 7z or RAR for the archive.',
  'archive name': 'Set the filename stem of the resulting archive.',
  'terminal': 'Connect a Python file and a Signal. Only exit code 0 sends a Signal onward.',
  'view terminal logs': 'Trace script runs, errors and stops by pulse. Read console output in Terminal.',
  'send signal': 'Send one pulse. A connected task forwards it after completing successfully.',
  'save signal settings': 'Store the date, Calendar mark, or interval. Save an empty value to clear it.',
  'date and time': 'Enter local date and time in YYYY-MM-DD HH:mm format, or use the date picker. Press Save to activate it.',
  'open date picker': 'Pick a day from the calendar and enter a local time for the pulse.',
  'add schedule mark': 'Create a Calendar entry with a date and time for a connected Signal Schedule.',
  'delay (seconds)': 'Set a whole number from 1 to 86400. The countdown starts when a signal arrives.',
  'delay (minutes)': 'Enter a whole number of minutes and press Save to start the countdown. Check Repeat to use the same delay between pulses.',
  'time until next pulse': 'Shows the remaining time for the saved interval.',
  'repeat': 'Send a pulse at every saved timer interval. Uncheck to stop after the next pulse.',
  'save workflow settings': 'Apply the settings shown on this node.',
  'select (a)': 'Select a clip or drag it to another time or track. Click the ruler to move the playhead.',
  'trim (t)': 'Drag either edge of a clip to trim the source.',
  'blade (b)': 'Click a clip to split it at that point. Ctrl+B splits the video at the playhead.',
  'snapping (n)': 'Snap edits to nearby boundaries or the playhead.',
  'linked selection': 'Edit linked video and audio together. Turn this off to move, trim or delete one independently.',
  'mute selected clip': 'Toggle sound for the selected segment.',
  'remove selection (delete)': 'Delete the selected clip. Turn off Linked selection to delete only the selected audio or video.',
  'fit timeline (shift+z)': 'Fit the edited timeline. Hold Ctrl while scrolling to zoom under the cursor. Hold Shift while scrolling to pan.',
  'crop & rotate': 'Drag inside the crop frame to move it, or drag a handle to resize it. Hold Shift to keep the original aspect ratio and Alt to crop symmetrically. Hold Shift while rotating to snap the angle. Press Enter to apply. Scroll to zoom. Press Space twice to fit the view.',
  'rotate image': 'Drag to rotate. Hold Shift to snap to 15 degrees. Ctrl + click resets the angle.',
  'render': 'Render the current video edit. When Files is ready, Editor updates the card preview and sends Signal. Watch progress here or on Space.',
  'last render': 'Open the last completed render in this session. Use Edit clips to return to the timeline saved with the project.',
  'play preview': 'Play the timeline from the playhead. Space does the same when the timeline is focused.',
  'pause preview': 'Pause the timeline and keep the playhead in place.',
  'undo timeline edit': 'Undo the most recent edit to these tracks.',
  'redo timeline edit': 'Restore the most recently undone timeline edit.',
  'zoom out timeline': 'Show a wider time range. Zoom out past Fit to make room for clips after the current end.',
  'zoom in timeline': 'Magnify the timeline around the middle of the viewport. Ctrl + wheel zooms under the pointer.',
  'view render logs': 'Show Editor video encodes in Logs. Open an event to see its duration, encoding and decoding backend, and any fallback.',
  'sheet': 'Choose the worksheet to show in this file.',
  'edit clips': 'Return to the editable video and audio tracks.',
  'run batch': 'Apply the Pipeline graph to the connected images and publish the resulting files on Batch.',
  'run': 'Start this node with its saved settings and current inputs.',
  'download original': 'Save a copy of the file’s stored original bytes.',
  'replace file': 'Choose a new version for this card and its outputs. It stops following the previous import source.',
  'open file': 'Open this file in the available viewer.',
  'note text': 'Edit the text stored in this Note.',
  'table name': 'Rename the Dataset workbook.',
  'add worksheet': 'Create an editable sheet in this workbook.',
  'save table name': 'Save the new workbook name.',
  'delimiter': 'Choose the character that separates columns in this text file.',
  'https address': 'Enter an HTTPS address. Forge colors the text after checking it. Green allows loading, yellow asks for approval and red blocks loading.',
  'link address': 'Enter an address for Sources. Forge checks it before requesting a preview. Green allows loading, yellow asks for approval and red blocks loading.',
  'open address': 'Check the address locally before opening it. Yellow requires confirmation. Red blocks navigation.',
  'vless proxy': 'Open the proxy settings for this Web card or saved Sources link. If a required route becomes unavailable, Forge blocks the connection.',
  'vless link': 'Enter a vless:// link for this Web card or the currently open Sources link.',
  'sources vless proxy': 'Require VLESS for all pages and previews opened through Sources. A connected Web keeps its proxy as the next hop.',
  'sources vless link': 'Enter the first VLESS hop for this Sources node.',
  'copy image': 'Copy the full-resolution image as PNG to the system clipboard. Forge confirms after the write completes.',
  'copy node': 'Copy this Forge file card. Paste it in Space or in a Schematic in the same project.',
  'export pdf': 'Export the whole Schematic in Fit all on one PDF page, with vector geometry and full-resolution raster images.',
  'save blocked hosts': 'Apply exact domains across this profile. Forge stops active inspections and checks open links locally again.',
  'check address': 'Inspect the address locally without contacting the destination.',
  'expected host': 'Compare the exact domain with the host parsed from the link.',
  'inspect page': 'Confirm a single isolated visit. Forge allows up to 80 requests, 8 redirects and 12 seconds.',
  'inspect add-on': 'Approve a Mozilla catalog request for the public add-on name. Compare the package link, version and declared permissions.',
  'inspect repository': 'Approve a GitHub API request for the public project and revision. Review the README, declarations and selected files at the resolved commit.',
  'read qr locally': 'Decode QR targets in the current capture without opening them.',
  'open once': 'Approve this exact address for one navigation. Redirects are checked separately.',
  'open in link inspection': 'Review this address without loading the website.',
  'view link inspection logs': 'Find checks and decisions by node or reference. LINK_INCOMPLETE marks missing coverage. LINK_CONSENT_REQUIRED marks a denied network operation.',
  'clear site data': 'Clear the browser data stored for this Web card after confirmation.',
  'cleaning mode': 'Choose the verification profile. Safe can retain a private partial ZIP. Uncompromising requires every ZIP member and can remove supported timecode tracks.',
  'review migration': 'See how migrating this legacy Cleaner changes its output formats and verification requirements.',
  'apply profile': 'Switch this Cleaner to the selected verification profile. Run it again before publishing the rebuilt files.',
  'rebuild zip contents': 'Rebuild supported members and give them neutral filenames. A partial Safe result stays private and prevents the completion Signal.',
  'preserve animation': 'Publish supported animations as verified APNG with playback timing and loop count.',
  'save in subfolder': 'Create a subfolder under Export path. Use slashes for nested folders, for example final/v2.',
  'verified export': 'Check the selected formats, source lineage and verification records before saving the complete batch with neutral filenames.',
  'search all pages with full ocr': 'Run local OCR across the visible PDF pages, including text in images. Review the resulting mask suggestions.',
  'previous month': 'Show the previous month and its entries.',
  'next month': 'Show the next month and its entries.',
  'capture source': 'Save the selected linked material as a source version for this research.',
  'capture latest version': 'Save a new source version while retaining the earlier versions and citations.',
  'search saved sources': 'Search captured material by title or text.',
  'save selected text as citation': 'Attach the selected excerpt to the source version it came from.',
  'review context': 'Inspect the exact source material and model before approving a request.',
  'save result to project': 'Keep the response and a record of its sources in the project.',
  'choose file a': 'Select which source will fill slot A. Slot B stays as it is.',
  'choose file b': 'Select which source will fill slot B. Slot A stays as it is.',
  'side by side': 'Display files A and B next to one another.',
  'horizontal split': 'Compare the files above and below a movable divider.',
  'vertical split': 'Compare the files on either side of a movable divider.',
  'opacity': 'Adjust transparency.',
  'top file opacity': 'Change how much file B covers file A.',
  'horizontal divider': 'Drag or use the arrow keys to change the visible area above and below the divider.',
  'vertical divider': 'Drag or use the arrow keys to change the visible area on either side.',
  'comparison playback position': 'Seek through the video inputs. Still images stay in place.',
  'play comparison': 'Play the video inputs on the shared timeline.',
  'pause comparison': 'Pause the video inputs at their current positions.',
  'volume': 'Adjust the playback volume.',
  'mute': 'Turn off audio output without stopping playback.',
  'unmute': 'Restore audio output at the current volume.',
  'mute web': 'Turn off sound from the embedded page.',
  'unmute web': 'Restore sound from the embedded page.',
  'aspect ratio': 'Set the proportion between the frame width and height.',
  'coordinates': 'Choose relative or pixel coordinates for placement.',
  'move transform center': 'Drag to reposition the image within the frame.',
  'flip horizontally': 'Mirror the image from left to right.',
  'flip vertically': 'Mirror the image from top to bottom.',
  'flip horizontal': 'Mirror the image from left to right.',
  'flip vertical': 'Mirror the image from top to bottom.',
  'rule of thirds': 'Show or hide the four lines that divide the picture into thirds.',
  'center axes': 'Show or hide the horizontal and vertical center lines.',
  'diagonals': 'Show or hide the two corner-to-corner guides.',
  'chroma': 'Choose Constant Luma for the matrix color axes, or Complementary for red–cyan and blue–yellow. This changes Cr, Cb, V and U.',
  'input alpha': 'Choose Premultiplied when the input RGB channels already include alpha. Channel Separation recovers straight RGB before splitting.',
  'show distortion grid': 'Overlay a white grid on the image preview to see how the lens settings bend straight lines. The grid stays out of the output.',
  'gain': 'Multiply image levels to raise or lower their intensity.',
  'lift': 'Adjust the baseline level, with the most visible effect in dark tones.',
  'gamma': 'Remap the midtones with a nonlinear adjustment.',
  'contrast': 'Adjust the separation between lighter and darker values.',
  'brightness': 'Shift the image levels lighter or darker.',
  'input black': 'Set the input level treated as black.',
  'input white': 'Set the input level treated as white.',
  'output black': 'Set the lower output level.',
  'output white': 'Set the upper output level.',
  'hue': 'Rotate the hue of the image colors.',
  'saturation': 'Change the strength of image colors.',
  'tint': 'Shift the color balance.',
  'color space': 'Choose which color model and channels the curves operate in.',
  'pick input color': 'Sample a pixel from the input image for the current curve.',
  'add stop': 'Add another color stop to the gradient.',
  'delete curve point': 'Remove the selected point from the curve.',
  'reset curve': 'Return the current curve to its default mapping.',
  'white balance': 'Choose how the RAW image’s white balance is interpreted.',
  'exposure': 'Adjust image exposure in stops.',
  'clip black': 'Clamp values below the supported range at this stage.',
  'clip white': 'Clamp values above the supported range at this stage.',
  'open forge': 'Bring the Forge window back to the foreground.',
  'quit forge': 'Quit Forge and stop work in the background.',
}));

const actionHelp = [
  [/^seek (audio|video|animation)$/i, 'Drag the timeline or use the arrow keys to change the playback position.'],
  [/^play (audio|video|animation)$/i, 'Start playback at the current position.'],
  [/^pause (audio|video|animation)$/i, 'Pause playback and keep the current position for when you resume.'],
  [/^clear audio track \d+$/i, 'Delete all audio clips on this track and keep the video clips. Undo restores the audio.'],
  [/^crop (top|right|bottom|left|north|south|east|west|n|ne|e|se|s|sw|w|nw).*$/i, 'Drag to resize the crop. Hold Shift to keep the original aspect ratio and Alt to move opposite edges equally.'],
  [/^(rows|columns) page$/i, 'Enter a page number and press Enter to jump to that part of the table.'],
  [/^resize .+/i, 'Drag this handle to resize the object.'],
  [/^convert .+/i, 'Choose an output format for these files or leave them on Skip.'],
  [/^change shortcut for .+/i, 'Activate this control, then press the new key combination.'],
  [/^set shortcut for .+/i, 'Press the key combination to assign it. Escape cancels recording.'],
  [/^reset shortcut for .+/i, 'Restore this command’s default shortcut.'],
  [/^show .+ curve$/i, 'Show or hide this channel’s curve in the graph.'],
  [/^remove stop /i, 'Remove this stop from the gradient.'],
  [/^close .+/i, 'Close this item and return to the surrounding view.'],
] as const;

const audioScopeHelp = new Map(Object.entries({
  'analysis position': 'Scrub the time shared by the monitors connected to this source. During playback the monitors follow the player.',
  'fft size': 'A larger Hann window separates closer frequencies. A smaller window follows changes in time more closely.',
  'frequency scale': 'Choose logarithmic spacing for musical intervals or linear spacing in equal steps of Hz.',
  'intensity floor': 'Set the quietest level shown on the Spectrogram color scale. Raising the floor hides quieter detail.',
  'smoothing · 150 ms': 'Average recent spectrum levels over 150 ms.',
  'peak hold · 1 s': 'Overlay the strongest level in each band over the last second.',
  'display': 'Choose a combined peak envelope, separate left and right channels, Mid, Side, or Peak + RMS.',
  'timebase': 'Choose how many milliseconds of source samples fit across the Oscilloscope.',
  'vertical scale': 'Adjust the amplitude range of the Oscilloscope grid. Auto includes peaks above nominal full scale.',
  'trigger': 'Align the trace with a rising or falling crossing of the selected level.',
  'trigger level': 'Set the sample amplitude used to align the trace.',
  'sample points': 'Mark individual samples when the timebase and window size provide enough room.',
  'zoom in': 'Magnify the time range around the current position. Drag across the plot to choose a range.',
  'zoom out': 'Show a wider time range around the current position.',
  'reset time view': 'Fit the entire track back into the graph.',
}));

const exposureHelp = new Map(Object.entries({
  'monitor settings': 'Set how this node interprets input samples and displays the measurements. Forge saves these settings with the project.',
  'input samples': 'Use Automatic for the Forge frame, including scene-linear RAW or EXR. Use Native RGB when you can declare the encoding of the original samples.',
  'encoding': 'Select the source transfer function so Forge can convert RGB values to linear light.',
  'primaries': 'Choose the primaries of the source to calculate luminance from RGB.',
  'signal range': 'Match the source range. Legal / extended scales the nominal video black and white points and retains excursions outside them.',
  'code scale': 'Declare the source code bit depth for legal-range scaling.',
  'input alpha': 'Select how RGB is stored relative to transparency. Choose Premultiplied if the stored RGB values are already multiplied by alpha.',
  'signal stage': 'Declare whether a LUT has already been applied. ARRI camera warnings require matching native LogC before a LUT.',
  'overlay opacity': 'Set how much of the overlay is visible on top of the source.',
  'opaque pixels only': 'Exclude pixels with any transparency from measurements.',
  'middle gray': 'Set the linear-light reference for zero stops. Use 0.18 for the Reference Monitor gray patch.',
  'color profile': 'Choose fixed IRE zones, a spectrum, custom zones, RED KOMODO Video IRE or a matching ARRI camera profile.',
  'exposure index': 'Choose the EI used for the connected ARRI LogC footage.',
  'spectrum start (ire)': 'Set the lowest IRE value mapped into the color spectrum.',
  'spectrum end (ire)': 'Set the highest IRE value mapped into the color spectrum.',
  'unmapped pixels': 'Choose how to display pixels outside the configured False Color zones.',
  'from': 'Set the lower IRE boundary of this zone. Leave it empty for an open boundary.',
  'to': 'Set the upper IRE boundary of this zone. Leave it empty for an open boundary.',
  'apply zones': 'Save the named IRE zones. Their ranges must be increasing and cannot overlap.',
  'enabled': 'Include this Zebra rule in the overlay and measurements.',
  'threshold (ire)': 'Set the IRE value at which this Zebra rule starts marking pixels.',
  'lower bound (ire)': 'Set the lower IRE boundary of this Zebra range.',
  'upper bound (ire)': 'Set the upper IRE boundary of this Zebra range.',
  'stripe period (source px)': 'Set the distance between repeating stripes in source pixels. Zoom preserves the period on the image.',
  'stripe direction': 'Choose the direction of this Zebra layer independently.',
  'channel': 'Measure luma, one RGB channel, or matching levels in any or all RGB channels.',
  'apply stop palette': 'Save the anchor colors in stop order. The lowest and highest anchors set the palette limits.',
  'reset stop palette': 'Restore the default stop anchors and the standard band colors.',
  'black · ev undefined': 'Set the color for samples with zero linear luminance. They have no finite stop value.',
  'below palette': 'Set the color for finite stop values below the lowest anchor.',
  'above palette': 'Set the color for finite stop values above the highest anchor.',
  'stripe duty': 'Set the fraction of each stripe period covered by the stripe color.',
  'animate stripes': 'Move the stripes in the monitor preview. The measured masks use the same threshold values.',
  'low channel limit (ire)': 'Set the boundary used to flag low values independently for red, green and blue.',
  'high channel limit (ire)': 'Set the boundary used to flag high values independently for red, green and blue.',
  'mark limit warnings': 'Draw a visual warning where one or more channels reach the configured limits.',
  'known linear clipping reference': 'Enter a known scene-linear clipping level to calculate headroom in stops.',
  'known linear noise floor': 'Enter a known scene-linear noise floor to flag samples at or below it.',
  'show source': 'Switch between the source image and the measurement overlay.',
  'analysis area': 'Drag on the image to measure a rectangle, or click to measure a single source pixel.',
  'clear pinned pixel': 'Clear the pixel shared by exposure monitors showing this source.',
  'full frame': 'Remove the selection and measure the entire frame again.',
  'video controls': 'Show the playback controls below the image. Play or seek to the video frame you want to measure.',
  'save profile': 'Save this monitor’s settings and measurement area as a reusable JSON profile.',
  'load profile': 'Apply a JSON profile saved from the same type of exposure monitor.',
  'reset monitor': 'Restore the default monitor settings and clear the selected area.',
  'statistics and export': 'Open the side panel with the full legend, frame statistics and measurement exports.',
  'save statistics': 'Save measured coverage, the source frame and the current settings as JSON.',
  'save measurement maps': 'Save per-pixel measurements and flags in a Forge FEM1 file.',
  'save overlay preview': 'Save the visible overlay as a PNG preview.',
}));

const modelHelp = new Map(Object.entries({
  'object description': 'Describe the object in a few words. Press Enter to save the description and choose Run to generate a mask.',
  'add point': 'Mark the next clicked location as part of the object.',
  'remove point': 'Mark the next clicked location as excluded from the object.',
  'clear points': 'Remove all included and excluded points from this selection.',
  'select a point on the input image': 'Click the image to place the current include or exclude point.',
  'match': 'Choose which object to mask when the description returns multiple matches.',
  'run': 'Generate a mask from the connected image. Select Object uses the description or points you entered.',
  'strength': 'Set how much the image shifts as the viewpoint changes.',
  'preview depth': 'Prepare the interactive preview from Depth in or from the installed depth model.',
  'reset viewpoint': 'Restore the centered viewpoint for the Parallax Image output.',
}));

const monitorCreationHelp = new Map(Object.entries({
  [monitorLabels.vectorscope]: 'Plot how much color and which hues the connected image or video frame contains.',
  [monitorLabels.histogram]: 'Count pixels by brightness or RGB code value.',
  [monitorLabels.rgbParade]: 'Show the red, green and blue signals side by side.',
  [monitorLabels.waveform]: 'Plot signal level against horizontal position in the frame.',
  [monitorLabels.wavelength]: 'Estimate dominant wavelengths from display sRGB with CIE 1931 and D65. Choose sampled or full-frame analysis.',
  [monitorLabels.falseColor]: 'Color-code exposure or signal zones on a connected image or video.',
  [monitorLabels.stopZone]: 'Measure exposure in stops relative to a configurable middle gray.',
  [monitorLabels.zebra]: 'Overlay stripes for up to two signal thresholds or ranges.',
  [monitorLabels.frequencySpectrum]: 'Plot the strength of audio frequencies at the current analysis time.',
  [monitorLabels.spectrogram]: 'Show how audio frequencies change over time.',
  [monitorLabels.audioWaveform]: 'Show the audio level and peaks across the track.',
  [monitorLabels.oscilloscope]: 'Inspect the shape of the audio signal near the current time.',
  'color': 'Place a solid sRGB swatch on Space and set it with the color picker or a hex code.',
  'project setup': 'Create starter documents or a named SSH key pair on this card. Save the project first. Existing files are protected.',
  'history example': 'Create .history/00-READ-FIRST.txt. Use one dated journal per goal and append related tasks to it.',
  'readme example': 'Create a starter README.md at the project root.',
  'agent instructions': 'Create AGENTS.md with 15 working principles and instructions for keeping a journal per goal.',
  'ssh key pair': 'Choose a unique name for an Ed25519 pair in .ssh. The private key has no passphrase and is included in full archives.',
  'typing trainer': 'Practice with local suggested text or your own passage and keep the latest result in the project.',
  'auto mask': 'Estimate the foreground with the built-in BiRefNet v2 model.',
  'select object': 'Generate a mask with SAM 3 using a short description or points on the image. Install SAM 3 in Components to use it.',
  'parallax': 'Add depth-based movement using a depth map or the built-in Depth Anything V2 model.',
}).flatMap<[string, string]>(([label, description]) => {
  const key = label.toLowerCase();
  return key.endsWith(' monitor') ? [[key, description], [key.slice(0, -8), description]] : [[key, description]];
}));

const editorAdjustmentHelp = new Map(Object.entries({
  'exposure': 'Adjust exposure for this photo or the selected video clip. Ctrl + click restores zero.',
  'temperature': 'Shift white balance toward cooler or warmer colors. Ctrl + click restores zero.',
  'tint': 'Shift white balance between green and magenta. Ctrl + click restores zero.',
  'grain': 'Set the strength of grain. Set it to zero to disable grain.',
  'vignette darkness': 'Set how strongly the vignette darkens the edges. Coverage sets how far the shading reaches.',
  'vignette coverage': 'Increase coverage to extend shading from the edges toward the center.',
  'distortion': 'Bend straight lines outward or inward around the center of the frame.',
  'anamorphic squeeze': 'Scale the image horizontally. Use 1× for the original width.',
  'curvature x': 'Adjust horizontal bending with distance from the horizontal center line.',
  'curvature y': 'Adjust vertical bending with distance from the vertical center line.',
  'letterbox size': 'Set the height of each active top or bottom bar as a percentage of the frame height.',
  'pillarbox size': 'Set the width of each active left or right bar as a percentage of the frame width.',
  'letterbox top': 'Show the top bar when Letterbox size is above zero.',
  'letterbox bottom': 'Show the bottom bar when Letterbox size is above zero.',
  'pillarbox left': 'Show the left bar when Pillarbox size is above zero.',
  'pillarbox right': 'Show the right bar when Pillarbox size is above zero.',
  'letterbox color': 'Choose a shared color for the top and bottom bars.',
  'pillarbox color': 'Choose a shared color for the left and right bars.',
  'highlights color': 'Choose the color cast for highlights. Neutral gray leaves the balance unchanged.',
  'shadows color': 'Choose the color cast for shadows. Neutral gray leaves the balance unchanged.',
  'reset edits': 'Restore the defaults for this photo or the selected video clip. Forge saves the reset with the project.',
  'volume': 'Adjust the selected audio clip’s volume. Ctrl + click restores 100%.',
}));

const layoutHelp = new Map(Object.entries({
  'workspace settings': 'Set the colors, rulers and snapping for this Framework. Forge saves these settings with the project.',
  'canvas color': 'Set the background of the Framework workspace. Each exported frame uses its own background.',
  'reset panel border': 'Restore the automatic border color for the panels in this Framework.',
  'match panels to canvas': 'Use the canvas paint on both side panels. Clear this option to choose a separate panel paint.',
  'panel color': 'Set the background of the docked and floating panels.',
  'panel border color': 'Set the outline color shared by the Framework panels.',
  'accent color': 'Set the color of selections, guides, snap indicators and active tools.',
  'show rulers and guides': 'Show both rulers and the saved guides. Drag from the top ruler for a horizontal guide, or the left ruler for a vertical guide.',
  'horizontal ruler': 'Drag from this ruler onto the canvas to add a horizontal guide.',
  'vertical ruler': 'Drag from this ruler onto the canvas to add a vertical guide.',
  'snap to objects and guides': 'Align edges and centers to nearby artwork or guides on both axes and match equal gaps.',
  'fit all': 'Fit all frames and free canvas artwork into the visible workspace. You can also tap Space twice.',
  'select': 'Click to select, Shift-click to add or Ctrl-click to toggle. Ctrl-drag duplicates the selection.',
  'select area': 'Drag a rectangle over artwork to select it. Shift adds to the current selection.',
  'draw frame': 'Drag to create a frame and define an export area. Hold Shift for a square.',
  'drawing': 'Choose Pen for a path with placed points or Pencil for a freehand path.',
  'pen': 'Click to place points. Press Enter to finish or click the first point to close the path. Escape cancels.',
  'pencil': 'Drag to draw a freehand path and release to finish.',
  'primitives': 'Choose a shape and drag on the canvas. Hold Shift when drawing to constrain the proportions or angle.',
  'linked media': 'Choose a file from the inputs or the Framework library. Click or drag on the canvas to place it.',
  'add adjustment layer': 'Apply effects to the composite of the visible layers below this adjustment in its group or frame.',
  'combine selected layers': 'Choose a Boolean operation for two layers in the same frame or group. The original layers stay editable inside the result.',
  'delete selection': 'Remove the selected frames or layers. Delete and Backspace do the same when you are working on the canvas or Layers list.',
  'blend mode': 'Choose how this layer blends with the artwork below it. Pass through allows a group’s children to blend outside the group.',
  'use as mask': 'Clip the layers above this shape in the same frame or group, up to the next mask.',
  'include in svg render': 'Include this frame in Render frames and in quick export when you choose All exportable frames.',
}));

const workspaceHelp = new Map(Object.entries({
  'atomic port': 'Port on 127.0.0.1 used by Check. The managed Qwen engine uses its own configured port.',
  'check': 'Ask this client for available models and context limits. No project content is sent.',
  'sign in': 'Open the client sign-in flow for this profile. Review MCP permissions separately in Agents.',
  'disconnect': 'Stop new model requests through this connection and cancel active calls. The external account and MCP permissions stay unchanged.',
  'start qwen': 'Launch the managed Atomic engine locally, then check available models. Loading weights uses RAM and VRAM.',
  'stop managed engine': 'Stop the Qwen process started by Forge and clear its model list.',
  'set up offline tools': 'Review the download of local tools and weights before installation. Optional components are selected above.',
  'google': 'Include the Antigravity command-line client in setup. Sign in separately after installation.',
  'atomic': 'Configure managed Qwen using the existing Atomic Chat installation.',
  'mind': 'Prepare the offline Docker image for multi-step verification with a compatible local model.',
  'eco': 'Reduce background concurrency for this project.',
  'balanced': 'Use the standard resource budget for this project.',
  'performance': 'Allow more concurrent background work. Monitor memory and GPU use below.',
  'custom': 'Use the resource limits under Limits and access for this project.',
  'resource breakdown': 'Compare resource use by process group. Global GPU readings can include other applications.',
  'pause background': 'Pause scheduled background jobs for this project. Active work may finish at a safe stopping point.',
  'limits and access': 'Choose the project sharing policy and adjust resource targets in Custom.',
  'project sharing': 'Apply the project limit to all sources. A stricter source policy still applies.',
  'storage': 'Show disk use for the research database, copies of originals and temporary files.',
  'check storage': 'Check the research database and stored originals. A missing file may limit evidence review.',
  'rebuild indexes': 'Rebuild search indexes from active RAG evidence without changing original sources.',
  'clear cache': 'Review the size before removing temporary copies. Saved revisions and citations remain available.',
  'update mode': 'Live follows input changes. Snapshot waits for an incoming Signal and publishes one revision for each new pulse.',
  'perception depth': 'Basic reads structure. Standard adds local analysis. Deep requests denser sampling and Sense. Custom exposes individual operations.',
  'operations': 'Choose additional analysis and required channels for Custom depth.',
  'files': 'Copy selected files into Development. For changes to the original, connect a File or Directory node.',
  'add source': 'Add the supplied text or URL to this Development card. Snapshot collects changes until the next Signal.',
  'drop files or paste a url or text': 'Drop local files or paste a supplied link or text. Review coverage after processing.',
  'refresh links': 'Check the supplied URLs again in Live mode. This can contact the source websites.',
  'inspect': 'Review sources, pending changes, coverage gaps and revision history.',
  'pause': 'Pause automatic updates on this card. The last published revision remains available.',
  'resume': 'Allow queued background updates to continue.',
  'source sharing': 'Local Only blocks export and cloud use of this evidence. Project and inherited limits also apply.',
  'remove': 'Exclude this direct source from future revisions. Earlier evidence remains accessible.',
  'revoke': 'Block this source across revisions and invalidate dependent answers. Review the confirmation before proceeding.',
  'purge': 'Revoke access and remove stored research data where possible. Copies already exported stay outside Forge.',
  'attach transcript or media copy': 'Attach an authorized transcript or local media file to fill missing channels. A transcript supplies no video frames.',
  'attach gltf buffers or textures': 'Choose the companion files referenced by this glTF model.',
  'semantic and visual indexing': 'Create local text and image embeddings for matching. Full-text search remains available when disabled.',
  'notebook task': 'Describe the work for the external notebook. Review the selected evidence before exporting.',
  'notebook package': 'Export authorized text fragments for this revision. Local Only material cannot be included.',
  'import result': 'Accept a matching notebook result once. Its output starts as an unverified hypothesis.',
  'measure an interval': 'Read up to 60 seconds of the stored original for this measurement.',
  'start': 'Start of the measurement in seconds.',
  'end': 'End of the measurement in seconds, up to 60 seconds after Start.',
  'toggle pin': 'Require or release this evidence fragment in the next context.',
  'similar images': 'Find visual matches for this fragment. Inspect each candidate before using it as evidence.',
  'research mode': 'Grounded uses supplied evidence. Evidence Only extracts passages without inference. Exploratory allows labeled hypotheses. No web or file tools.',
  'provider': 'Choose a connection from Settings → AI. Changing a provider after a reply starts a branch without previous tool grants.',
  'model': 'Choose an available model from the last connection check. Changing it after a reply requires a new branch.',
  'context budget': 'Limit the tokens Forge assembles for evidence, history and the answer. External clients may apply their own limits.',
  'verification': 'Standard checks citations. Verified asks for another reading. Mind requires local inference and Docker. Custom lets you choose reviewers.',
  'agent access': 'View allows reading. Confirm reviews changes and commands. Trusted grants limited actions for this chat until the project closes.',
  'project files': 'Browse files in the working directory and any extra folders granted to this chat.',
  'web': 'Allow this Agent chat to request web search or public pages. Forge asks before opening the URL.',
  'command': 'Allow reviewed commands and isolated Python in this chat. View blocks execution.',
  'forge mcp': 'Allow this chat to call Forge tools. The client also needs project access in Agents. Workflow runs have separate approval.',
  'revision': 'Latest follows the ready RAG. Pinned keeps a selected revision. Compare retrieves evidence from two revisions.',
  'context details': 'Review the selected material, token budget and required evidence before sending.',
  'add root': 'Choose an extra working directory for this chat. The grant ends when the project closes.',
  'save as finding': 'Review a proposed finding before making it available to other chats using this RAG.',
  'pin question': 'Save the current draft as a question for this collection without sending it to a model.',
  'branch': 'Start another chat from this result. Tool permissions must be reviewed in the new chat.',
  'publish': 'Update only the selected output port using this result. Other outputs keep their previous versions.',
  'send to': 'Transfer this result to a compatible node. Development receives it as model-generated material.',
  'message': 'Enter sends the message. Shift+Enter inserts a line break.',
  'stop': 'Request cancellation. Work already committed remains available.',
}));

export function describeControl(control: Element, label: string) {
  const normalized = label.toLowerCase().replace(/…|\.\.\.$/g, '').replace(/ slider$/, '').trim();
  if (control.closest('.ai-kit, .ai-summary')) {
    if (normalized.startsWith('resume signal')) return 'Continue a saved Signal from the committed snapshot. This creates no additional revision.';
    if (normalized === 'files' && control.closest('.ai-plain')) return 'Allow this chat to read working files. Writes also depend on Agent access and confirmation.';
    const help = workspaceHelp.get(normalized.split(' · ')[0]);
    if (help) return help;
  }
  if (control.closest('.wavelength-scope')) {
    if (normalized === 'analysis') return 'Preview samples up to 65,536 pixels. Exact analyzes every pixel in the area at full resolution on the CPU.';
    if (normalized === 'weighting') return 'Choose the share of sampled pixels or their share of total linear luminance in the analysis area.';
    if (normalized === 'plot settings') return 'Set which samples count as neutral or undefined, and choose visual smoothing for the plot.';
    if (normalized === 'neutral distance') return 'Treat pixels within this CIE xy distance from D65 as neutral.';
    if (normalized === 'minimum luminance (%)') return 'Treat pixels below this percentage of display-relative linear luminance as undefined.';
    if (normalized === 'smooth plot') return 'Smooth the graph visually. Pixel categories, peak and cursor values use the original band data.';
    if (normalized === 'analysis area') return 'Open the source image. Drag to set the analysis area or click to inspect a source pixel.';
    if (normalized === 'full frame') return 'Clear the analysis area and measure the whole source frame.';
  }
  if (control.closest('.exposure-monitor')) {
    if (/^zebra [12] mode$/.test(normalized)) return 'Choose whether to stripe pixels above, below, inside or outside the configured IRE range.';
    const description = exposureHelp.get(normalized.replace(/^zebra [12] /, ''));
    if (description) return description;
  }
  if (control.closest('.pipeline-component-inspector')) {
    const description = modelHelp.get(normalized);
    if (description) return description;
  }
  if (control.matches('[role^="menuitem"], [data-command]')) {
    const description = monitorCreationHelp.get(normalized.replace(/^add /, ''));
    if (description) return description;
  }
  if (control.closest('.layout-plain')) {
    const description = layoutHelp.get(normalized);
    if (description) return description;
  }
  const scope = control.closest('.audio-scope-expanded');
  if (scope) {
    if (normalized === 'channel') {
      if (scope.querySelector('canvas[aria-label="Oscilloscope plot"]')) {
        return 'Choose which channels or Mid/Side components to show in the trace.';
      }
      return 'Stereo Power averages left and right power. For separate curves in Frequency Spectrum, choose L/R Overlay.';
    }
    const description = audioScopeHelp.get(normalized);
    if (description) return description;
  }
  if (control.closest('.logs-filters')) return normalized === 'all' ? 'Show every level of diagnostic event.' : 'Filter the list to ' + label + ' events.';
  if (control.classList.contains('logs-event')) return 'Inspect the time, operation, result and reference for this event.';
  if (control.classList.contains('gallery-tile')) return 'Open the file. In the viewer, use Left and Right to browse the Gallery and Escape to return.';
  const outline = control.closest('nav[aria-label="On this page"]');
  if (outline) return 'Jump to this heading within the article.';
  if (control.closest('nav[aria-label="Documentation sections"], nav[aria-label="Settings sections"]')) {
    return 'Open this section.';
  }
  if (control.closest('.window-breadcrumbs') && normalized === 'back') return descriptions.get('back');
  if (control.closest('.template-tabs')) return 'Show templates saved from this canvas.';
  if (control.closest('.template-models')) return 'Open the component in Settings to check its installation.';
  if (control.closest('.recent-cards, .welcome-drafts') && control.matches('button')) {
    return 'Open this project. Hold Ctrl while clicking to open it in a background tab and stay on Home.';
  }
  if (control.hasAttribute('data-project-tab')) return 'Switch to this project.';
  if (control.closest('.checklist form') && control instanceof HTMLTextAreaElement) return 'Type a task and press Enter to add it. Long text wraps as you type.';
  if (control.closest('.checklist') && control.classList.contains('checklist-task-label')) {
    return 'Edit the task text. Enter saves it and Escape cancels the edit.';
  }
  if (control.closest('.metadata-before-after') && normalized === 'reference') {
    return 'Choose the earlier file, recovered revision or embedded representation shown on the left.';
  }
  if (control.classList.contains('tab-close')) return descriptions.get('close project');
  if (normalized === 'choose' && control.closest('.workflow-export-path')) return 'Use the system picker to choose an existing folder for Saver, including a folder outside the project.';
  if (control.closest('[aria-label="Image out channels"]')) {
    return 'Toggle this component on the composite Image out port. The nine individual channel ports stay available.';
  }
  if (control.closest('.live-media-controls')) {
    const description = editorAdjustmentHelp.get(normalized);
    if (description) return description;
    if (normalized === 'flip horizontally' || normalized === 'flip vertically') {
      const direction = normalized === 'flip horizontally' ? 'left to right' : 'top to bottom';
      return 'Mirror this photo or video clip from ' + direction + ' in the edited output.';
    }
  }
  if (normalized === 'mode' && control.closest('[data-kind="compressor"], .compressor-controls')) {
    return 'Compress the input as separate files or write it to a single archive.';
  }
  if (control.closest('.file-viewer-pages')) {
    if (normalized === 'previous page') return 'Show the previous page of this file.';
    if (normalized === 'next page') return 'Show the next page of this file.';
  }
  if (control.closest('[aria-label="Space canvas"], [aria-label="Schematic canvas"]') && normalized === 'paste')
    return 'Paste text or compatible objects. Space and Schematic can exchange supported objects and groups.';
  if (control.closest('.site-panel')) {
    if (normalized === 'connect' && control.closest('.site-proxy')) return 'Require this VLESS route for the current profile.';
    if (normalized === 'disconnect' && control.closest('.site-proxy')) return 'Remove the proxy requirement and allow the system connection again.';
    if (normalized === 'reload') return 'Reload the current page with Ctrl+R. Use Ctrl+Shift+R to request the page without using the cache.';
    if (normalized === 'previous page') return 'Go back in the browser history.';
    if (normalized === 'next page') return 'Go forward in the browser history.';
    if (normalized === 'mute cinema' || normalized === 'unmute cinema') return 'Toggle sound for the active Cinema page.';
    if (control.closest('.cinema-journal')) {
      if (normalized === 'send message' || normalized === 'cinema message') return 'Press Enter to send a message at the current playback time. Shift+Enter adds a new line.';
      if (normalized === 'palette') return 'View up to six dominant colors from the captures across all Cinema sessions, with their proportions.';
      if (normalized === 'video session') return 'Choose which video session to show in the chat.';
      if (normalized === 'set timecode') return 'Change the playback time attached to this chat entry.';
      if (normalized === 'delete' && control.closest('.cinema-entry-menu')) return 'Remove this entry from the chat and from future Cinema exports.';
    }
    if (control.closest('.cinema-toolbar')) {
      if (normalized === 'play video') return 'Start playback in the active Cinema page. Some websites require their own play button.';
      if (normalized === 'pause video') return 'Pause playback in the active Cinema page.';
      if (normalized === 'expand player') return 'Fill the display with the Cinema player. Press Tab to toggle Chat or Escape to return.';
      if (normalized === 'test') return 'Check the playback clock and frame capture methods, then record the result in the chat.';
      if (normalized === 'chat') return 'Press Tab from the player to toggle the chat. Ctrl+Shift+J also focuses the composer when opening it.';
      if (normalized === 'capture frame') return 'Save a PNG of the current frame with Ctrl+Tab. A brief confirmation appears after saving.';
      if (normalized === 'export zip') return 'Send the dated chat, captures and palette as one ZIP through Archive, then send Signal.';
    }
  }
  if (control.closest('.comparison-sidebar li')) return 'Use this source in the currently selected comparison slot.';
  if (normalized === 'opacity' && control.closest('[aria-label="Comparison mode"]')) return 'Overlay file B and adjust how much it covers file A.';
  return descriptions.get(normalized) ?? actionHelp.find(([pattern]) => pattern.test(label))?.[1];
}
