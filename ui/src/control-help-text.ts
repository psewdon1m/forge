const descriptions = new Map(Object.entries({
  'file': 'Create, open, save or archive a project. This menu also opens Settings, Logs and Documentation.',
  'edit': 'Undo and redo changes, manage the selection, or view project information.',
  'view': 'Change the canvas view, open Data Links or control the application window.',
  'undo': 'Revert the latest undoable project change.',
  'redo': 'Reapply the last change that was undone.',
  'undo (action)': 'Revert the latest undoable project change.',
  'new project': 'Start a draft. Save it to choose a project name and folder.',
  'open project': 'Choose the folder of an existing Forge project.',
  'open recent': 'Open one of the projects still available at its saved location.',
  'save project': 'Commit pending edits. If this is a draft, choose its name and folder.',
  'save version': 'Record the current state as a saved project revision.',
  'save project as': 'Choose a name and permanent folder for this draft.',
  'revert to saved project': 'Restore the project to its last saved state.',
  'merge project': 'Bring another Forge project into the current project.',
  'archive': 'Create a full project ZIP in the project’s .archive folder.',
  'restore archive': 'Choose a project ZIP and a destination. Forge restores and opens the copy.',
  'remove from recent projects': 'Remove this project from the recent list. You can reopen its folder later.',
  'delete project': 'Remove this project from the list and delete its folder after confirmation.',
  'close project': 'Close this project tab. Forge prompts if there are unsaved changes.',
  'close all projects': 'Close all open project tabs. Forge prompts if there are unsaved changes.',
  'project settings': 'Open the project management screen.',
  'project info': 'Show the current project’s location, revision and details.',
  'project name': 'Enter the name displayed on the project tab and in Recent projects.',
  'settings': 'Open application preferences.',
  'logs': 'Inspect local diagnostics and copy references for individual warnings or errors.',
  'logs guide': 'Open the guide to log events, filtering, export and retention.',
  'documentation': 'Open the Forge guide and the reference for nodes, ports and settings.',
  'back to space': 'Leave this page and return to the project canvas.',
  'back': 'Return to the previous view.',
  'add object': 'Open the list of objects you can place on this canvas.',
  'new node': 'Open the list of Pipeline processing, generator and monitor nodes.',
  'add note': 'Place a text note on this canvas.',
  'add checklist': 'Place a checklist on this canvas to track tasks.',
  'search objects': 'Filter the available objects by name.',
  'add junction': 'Create a routing point for this connection. One input can feed several compatible destinations.',
  'import files': 'Add one card per local file. If auto-refresh is enabled, the cards follow changes at their original paths.',
  'import media': 'Add supported images, videos or artwork to this Gallery.',
  'import canvas': 'Load the Scheme from a Forge canvas JSON file.',
  'save canvas': 'Export this Scheme and its connections to a JSON file.',
  'data links': 'Inspect typed connections or connect an output to an input by name.',
  'snap to grid': 'Align supported moves and resizes to the current grid spacing.',
  'fit all': 'Adjust the view so all content fits in the available area.',
  'reset view': 'Return to the default position and scale.',
  'pan canvas': 'Toggle the hand tool. Hold Space for temporary panning. Drag with the mouse or use two fingers on the touchpad. Escape exits the hand tool.',
  'zoom in': 'Increase the scale of the current view.',
  'zoom out': 'Decrease the scale of the current view.',
  'full screen': 'Expand Forge to fill the display or return to the previous window mode.',
  'minimize': 'Keep Forge running and minimize its window.',
  'maximize / restore': 'Maximize the Forge window or restore its previous size.',
  'close window': 'Close the Forge window.',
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
  'group selection': 'Place the selected objects in a shared frame.',
  'ungroup': 'Remove the group frame and leave its members on the canvas.',
  'rename group': 'Edit the label shown on the group frame.',
  'reset color': 'Restore the default color for the selected item or group.',
  'remove link': 'Disconnect these ports.',
  'delete link': 'Disconnect these ports.',
  'at startup': 'Choose whether Forge opens the project picker or the last available project.',
  'grid spacing': 'Set the distance between snap points on the canvases.',
  'show minimap': 'Display the navigable canvas overview.',
  'hardware acceleration': 'Use the GPU for supported operations. A restart may be needed.',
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
  'run deep scan': 'Read raw tags and format structures for the selected file version.',
  'read deep result again': 'Reload the Deep scan report for the selected file version.',
  'export raw json': 'Save the extractor names and original tag values from this report.',
  'show import source': 'Read the original file dates, sidecars and Windows download zone observed during import and refresh.',
  'hide import source': 'Collapse the recorded source observations.',
  'export forensic report': 'Save the findings and their coverage as a JSON report.',
  'export embedded asset': 'Save the selected resource stored inside this file.',
  'show file structure': 'Return to the top-level structure of the selected file.',
  'analyze content': 'Read a bounded sample using local text, object and media analyzers.',
  'analyze again': 'Run local content analysis for the selected version and current options.',
  'cancel analysis': 'Stop this Intelligence run. Start it again to produce a new report.',
  'export intelligence report': 'Save local observations, evidence and coverage as JSON.',
  'analyze full video': 'Inspect the complete clip and report the analyzed video, audio and subtitle tracks.',
  'export full video timeline': 'Save the timestamped analysis as JSONL with the selected version’s SHA-256.',
  'transcribe with local whisper': 'Run local speech recognition on the standard audio sample.',
  'show all text': 'Clear the current evidence selection and show all matching extracts.',
  'show more text': 'Load more text excerpts from this result.',
  'export project': 'Write the open project and its history to a verified backup ZIP.',
  'inspect archive': 'Read the project name, revision and contents of a backup before restoring it.',
  'restore as copy': 'Extract the verified backup into a separate project folder.',
  'export settings': 'Write the supported profile preferences to a settings ZIP.',
  'inspect settings archive': 'Review a settings ZIP before deciding whether to restore it.',
  'restore settings': 'Apply the preferences in the inspected settings ZIP after confirmation.',
  'check for updates': 'Check the current Stable release against the installed version.',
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
  'send signal': 'Send one pulse. A connected task forwards it after completing successfully.',
  'save signal settings': 'Store the date, Calendar mark, or interval. Save an empty value to clear it.',
  'date and time': 'Enter local date and time in YYYY-MM-DD HH:mm format, or use the date picker. Press Save to activate it.',
  'open date picker': 'Pick a day from the calendar and enter a local time for the pulse.',
  'add schedule mark': 'Create a Calendar entry with a date and time for a connected Signal Schedule.',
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
  'last render': 'Open the last completed render for playback. Use Edit clips to return to the draft.',
  'play preview': 'Play the timeline from the playhead. Space does the same when the timeline is focused.',
  'pause preview': 'Pause the timeline and keep the playhead in place.',
  'undo timeline edit': 'Undo the most recent edit to these tracks.',
  'redo timeline edit': 'Restore the most recently undone timeline edit.',
  'zoom out timeline': 'Show a wider time range. Zoom out past Fit to make room for clips after the current end.',
  'zoom in timeline': 'Magnify the timeline around the middle of the viewport. Ctrl + wheel zooms under the pointer.',
  'view render logs': 'Open Logs filtered to actual Editor video renders. Select an event to see the GPU or CPU path used.',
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
  'https address': 'Enter the HTTPS URL you want to open in Web.',
  'open address': 'Open the entered address.',
  'vless proxy': 'Open the proxy settings for this Web session.',
  'vless link': 'Enter the proxy connection URL for this Web session.',
  'clear site data': 'Clear the browser data stored for this Web card after confirmation.',
  'cleaning mode': 'Both modes flatten visible PDF pages and remove hidden layers and attachments. For other formats, Balance keeps metadata needed for display or playback. Full removes more where supported.',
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

export function describeControl(control: Element, label: string) {
  const normalized = label.toLowerCase().replace(/…|\.\.\.$/g, '').replace(/ slider$/, '').trim();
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
  if (control.hasAttribute('data-project-tab')) return 'Switch to this project.';
  if (control.classList.contains('tab-close')) return descriptions.get('close project');
  if (normalized === 'choose' && control.closest('.workflow-export-path')) return 'Use the system picker to choose an existing folder for Saver, including a folder outside the project.';
  if (control.closest('[aria-label="Image out channels"]')) {
    return 'Toggle this component on the composite Image out port. The nine individual channel ports stay available.';
  }
  if (control.closest('.live-media-controls')) {
    if (normalized === 'exposure') return 'Adjust exposure for this photo or the selected video clip. Ctrl + click restores zero.';
    if (normalized === 'temperature') return 'Shift the white balance toward cooler or warmer colors. Ctrl + click restores zero.';
    if (normalized === 'tint') return 'Shift the white balance between green and magenta. Ctrl + click restores zero.';
    if (normalized === 'grain') return 'Adjust the strength of grain. Set it to zero to remove the effect.';
    if (normalized === 'volume') return 'Adjust the selected audio clip’s volume. Ctrl + click restores 100%.';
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
  if (control.closest('.site-panel')) {
    if (normalized === 'previous page') return 'Go back in the browser history.';
    if (normalized === 'next page') return 'Go forward in the browser history.';
    if (normalized === 'test' && control.classList.contains('cinema-tool'))
      return 'Check the playback clock and frame capture methods, then record the result in the journal.';
    if (normalized === 'journal' && control.classList.contains('cinema-tool'))
      return 'Open or close the viewing journal (Tab). Capture a frame with Ctrl+Tab.';
  }
  if (control.closest('.comparison-sidebar li')) return 'Use this source in the currently selected comparison slot.';
  if (normalized === 'opacity' && control.closest('[aria-label="Comparison mode"]')) return 'Overlay file B and adjust how much it covers file A.';
  return descriptions.get(normalized) ?? actionHelp.find(([pattern]) => pattern.test(label))?.[1];
}
