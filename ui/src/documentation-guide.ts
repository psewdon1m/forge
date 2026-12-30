import type { DocChapter } from './documentation-types';

export const guide: DocChapter[] = [
  {
    id: 'getting-started', title: 'Getting started', group: 'Guide',
    summary: 'Start a project, put files on Space, and build your first workflow.',
    articles: [
      {
        id: 'quick-start', title: 'Start here',
        summary: 'A Forge project is a canvas of files, notes and tools. Connect their ports to turn a collection of files into a workflow you can run again.',
        keywords: 'introduction beginner tutorial first project',
        sections: [
          { title: 'Build a small project', steps: [
            'Choose New project and press Ctrl+S to give it a name and select its folder. You can also open an existing Forge project by choosing its folder.',
            'On Space, choose Import files or drop two photos from Windows Explorer. Forge places one File node per accepted file.',
            'Open New node or press Tab over the canvas and choose Gallery. Connect each File output to Gallery’s Files input.',
            'Open Gallery to inspect both items. Connect Gallery’s Visuals output to Palette’s Media input to see a color analysis.',
          ] },
          { title: 'Choose the right canvas', terms: [
            ['Space', 'The project canvas. Use it to connect files, collections, analysis and automation.'],
            ['Schematic', 'A diagram inside a Space node. Use figures, text, files and arrows to describe a plan or relationship.'],
            ['Pipeline', 'An image-processing canvas inside a Space node. Connect processing nodes in the order in which the image should be transformed.'],
            ['Plain', 'The view inside an object such as Gallery, Schematic, Dataset or Pipeline. Open it from the node’s header.'],
          ] },
        ],
        related: ['space-navigation', 'typed-connections', 'file-import', 'signal-chain'],
      },
      {
        id: 'project-lifecycle', title: 'Create, save and reopen projects',
        summary: 'Projects live in folders you choose. A draft can become a saved project when you are ready to give it a location.',
        sections: [
          { title: 'From draft to project', paragraphs: [
            'New project starts a draft. Use Save Project or Save Project As to select a permanent folder. Forge can offer recovery for drafts with edits after an interrupted session. Closing a draft with unsaved work gives you a choice to save or discard it.',
            'A saved project opens as a tab. Home project cards fit the Space canvas, including groups and arrows. Ctrl-click cards to open several background tabs without leaving Home. Hover over or click File → Open Recent to see the recent projects. A recent project can reuse the current empty draft tab. If the draft has edits, the recent project opens in another tab. If you moved a project, choose Open project and browse to its current folder.',
            'Click a segment of the title-bar path to change levels. The first menu switches File pages. The next menu selects a settings section, agent guide, template library, log filter or documentation chapter. In Documentation, choose an article and then a topic. In Logs, select an event to add its details to the path.',
            'Back retraces one step. Click the project name or hold Left Alt and scroll down to return directly from a File page to the canvas or node you left. For example, if you opened Settings from Schematic, you return to that diagram at the same zoom. Open Edit → Project Settings to rename the active project.',
          ] },
          { title: 'Return from the Windows tray', paragraphs: [
            'Closing the window sends Forge to the tray. Left-click or right-click the tray icon and choose Open Forge to return, or Quit Forge to close the app.',
          ] },
          { title: 'Remove or delete', terms: [
            ['Remove from recent projects', 'Use the context menu on a recent-project card and confirm. The folder stays on disk and can be reopened manually.'],
            ['Delete project', 'Use the separate delete action and review the confirmation. This removes the project folder from disk as well as the recent entry. Keep an archive if you may need it again.'],
            ['Merge Project', 'Use File → Merge Project to bring another project into the current one. Keep the original project or an archive as a point of reference.'],
          ] },
        ],
        related: ['project-revisions', 'backup-restore', 'settings-startup'],
      },
      {
        id: 'project-revisions', title: 'Undo, save and revisions',
        summary: 'Use undo for a recent edit, mark a point in the project’s history with Save Version, and use Documentation for a snapshot of selected inputs.',
        sections: [
          { title: 'Undo and saved revisions', paragraphs: [
            'Use Undo and Redo from the toolbar or Edit menu. Undoing an edit can restore a removed node or connection. Save Project commits pending work. Save Version creates a revision you can identify later.',
            'Use File → Revert to Saved Project to go back to the saved project state. Use a project archive to recover an older saved copy in a separate folder.',
          ] },
          { title: 'Three records with different purposes', terms: [
            ['Project revision', 'A version of the project state, including objects and links.'],
            ['Documentation revision', 'Connect files and folders to Assets directly or through Pool. Include .forge saves the canvas for restoration in a separate project. Use File → Archive to include all managed assets.'],
            ['.history event', 'A small text record of a supported operation, with its time, trigger, result, run ID and Forge version.'],
          ] },
        ],
        related: ['node-documentary', 'workflow-history', 'backup-restore'],
      },
    ],
  },
  {
    id: 'canvases', title: 'Space, Schematic & Pipeline', group: 'Guide',
    summary: 'Navigate the three canvases, arrange objects, and understand what each kind of connection does.',
    articles: [
      {
        id: 'space-navigation', title: 'Navigate and organize a canvas',
        summary: 'Space is the main project view. Schematic and Pipeline share the same canvas gestures.',
        keywords: 'space navigation pan zoom minimap group color arrow shortcuts Tab double-click drag drop Recents preview snap pointer',
        sections: [
          { title: 'Move around', terms: [
            ['Pan and zoom', 'Hold Space or enable the hand button in the canvas controls. Then drag with the left mouse button or slide two fingers on the touchpad to pan. Press Escape to exit the hand tool. Use the wheel to zoom outside pan mode, or pinch to zoom. Drag the viewport rectangle in the minimap to move a long distance.'],
            ['Fit all and Reset view', 'Fit all frames the content. Press Space twice quickly on the canvas to invoke it. Reset view returns to the canvas origin and 100% zoom.'],
            ['Open a Plain', 'Use the arrow in a node header, double-click the node, or focus it and press Enter. Click the project name in the title-bar path to return to Space. Esc or Alt + mouse wheel also returns where supported.'],
            ['Canvas footer', 'Space, Schematic and Pipeline show their own object and link counts and zoom controls. Other views use that area for their content.'],
            ['Control hints', 'Rest the pointer on a button, field or port for about a second to see a short explanation. Move the pointer to dismiss it.'],
          ] },
          { title: 'Create and arrange objects', paragraphs: [
            'Press Tab or double-click empty canvas in Space, Schematic or Pipeline. Double-click an openable node to enter its workspace. Type to filter items. In Space and Pipeline, scroll the node list and templates independently. After the first insertion, Recents appears on the left with up to four recently used nodes for that canvas. Nodes are in the middle and templates are on the right.',
            'Click an entry to insert at the menu position. Drag a node, recent entry or template to see its size at the current zoom. For a template, the preview includes the group, nodes and connections. Release on empty canvas to put the top-left corner exactly under the pointer. Release outside the canvas to cancel.',
            'The preview tilts toward the pointer’s movement and levels out when you stop. Smaller cards tilt more than large templates. The preview settles smoothly on release. Forge follows the operating system’s reduced motion setting.',
            'Drag an existing node by its header or body. The point you grabbed follows the pointer, subject to grid snapping. Select multiple items to move, copy or delete them together. Right-click for editing commands.',
            'Ctrl-drag a Note to duplicate its current text. Click close to an arrow’s line or head to select it. Drag its endpoint or Bézier markers to reshape it. Connect labeled ports and use View → Data Links to inspect their accepted types.',
            'Use Group selection or draw a group frame. Grid snapping expands a drawn frame outward. A framed group includes objects that fit entirely inside it. Moving or resizing a card across the frame changes its membership. Drag the frame to move its current members together. If frames overlap, an object stays with its current group while it still fits. Older groups without saved frames keep their explicit membership.',
            'Use the Color menu on Space or Schematic to mark objects, arrows and groups where supported. A mixed selection can receive one color. Pipeline supports group colors. The minimap reflects assigned colors and Reset color restores the default.',
          ] },
        ],
        related: ['scheme-canvas', 'pipeline-graph', 'settings-workspace'],
      },
      {
        id: 'group-templates', title: 'Reuse groups in Space and Pipeline',
        keywords: 'templates library Tab fit all save group copy files components SAM 3',
        summary: 'Keep a personal library of groups and insert them into other projects.',
        sections: [
          { title: 'Save and insert', steps: [
            'Right-click a group in Space or Pipeline and choose Save as template. Confirm the proposed name or enter a new one.',
            'In any project, open the same type of canvas. Press Tab or double-click empty canvas. Find the group by name on the right. Click to insert at the menu position or drag to preview the full group at the current zoom. Drop on empty canvas to place the frame’s top-left corner at the pointer.',
            'Forge creates a separate copy with its original layout, node settings and internal links. Undo removes the entire insertion in one step.',
          ] },
          { title: 'Files and connections', paragraphs: [
            'Space templates keep copies of imported files in your Forge profile. The original file or project can be moved or removed. Each inserted group uses the saved version.',
            'Links crossing the group boundary stay open. Forge lists the ports to reconnect. Pipeline’s Import takes its source from Space. A template can replace the default Import and Export in a new Pipeline. If the target already has a configured Import, Export or Frame of the same kind, remove the conflict before inserting.',
            'If a template requires a missing component such as SAM 3, Forge offers its Settings card. You can insert and edit the group before installing the component.',
          ] },
          { title: 'Manage the library', paragraphs: [
            'Open File → Templates and choose Space or Pipeline. Both libraries start empty. Deleting a template removes its saved files from the library. Existing project copies remain available.',
          ] },
        ],
        related: ['space-navigation', 'pipeline-graph', 'settings-components', 'diagnostic-logs'],
      },
      {
        id: 'scheme-canvas', title: 'Draw a Schematic',
        summary: 'Build a diagram using figures, notes, checklists, files and arrows. Schematic has its own camera and canvas contents.',
        sections: [
          { title: 'Figures and arrows', paragraphs: [
            'Double-click empty canvas or press Tab. Drag a rectangle, circle, diamond, note or checklist to place it at the pointer. Dropping an arrow sets its starting point. Use the arrow tools to draw straight or Bézier arrows between items. When drawing an arrow into empty space, choose a figure to create at its endpoint or finish the arrow there. Select an existing arrow and drag its endpoints or Bézier points to edit it. Drop an endpoint on an object to attach it.',
            'A typed text wire works differently from a drawn arrow. TXT and Markdown files offer a Text output. Drag a compatible text wire onto empty space to see possible targets or add a Junction. Other imported Schematic files can be opened on the canvas.',
          ] },
          { title: 'Copy between Space and Schematic', paragraphs: [
            'Select an object or a group frame and press Ctrl+C, open the other canvas and press Ctrl+V. Notes, checklists, free arrows, text junctions and compatible text connections keep their relative positions and supported properties. A selected group keeps its frame, label and color.',
            'File cards transfer within the current project. Forge skips objects and connections without a matching representation, including Schematic-only figures and arrows attached to their endpoints. A notice reports items that were skipped.',
          ] },
          { title: 'Move a canvas between projects', paragraphs: [
            'Use Save canvas to write Schematic’s JSON description. Use Import canvas to explicitly load that description into a Schematic. Import files and Explorer drop treat a JSON file as a normal File node.',
            'Export PDF fits the entire Schematic onto one page with vector text and geometry and full-resolution raster images. The workspace zoom and selection stay in place.',
            'Schematic’s Data output exposes diagram data on Space. Connect it to Documentation to render a PDF of that Schematic, or select it as context in Intelligent.',
          ] },
        ],
        related: ['typed-connections', 'file-import', 'node-scheme', 'node-documentary'],
      },
      {
        id: 'pipeline-graph', title: 'Build an image Pipeline',
        summary: 'Pipeline evaluates images through processing nodes to Viewer, monitors and Export. Media inputs also supply Viewer, image and video monitors, and audio monitors.',
        sections: [
          { title: 'From image input to result', steps: [
            'On Space, connect a supported file, a Gallery, a compatible Pool output or a Reference Monitor to Pipeline’s Image input. JPG, PNG, camera RAW and OpenEXR are supported direct file inputs.',
            'Open Pipeline. Import supplies the current input image on the inner canvas. To work on a different individual image, change the linked File on Space.',
            'Press Tab or double-click empty canvas. Drag a processing node such as Tonal Adjustment to preview its size and position it. Connect Import to its Image in, then connect Image out to Viewer. Adjust a control and watch the preview update.',
            'Connect the result to Export to make it available from Pipeline’s Image output on Space. Run batch applies the setup to multiple inputs and publishes files on Batch.',
          ] },
          { title: 'Preview and export', paragraphs: [
            'Branch a wire to inspect different points in the graph. A View or scope can sit before or after an adjustment. Move a wire to a compatible port to change the graph order. Dropping a wire on empty canvas can create a compatible node or Junction.',
            'View keeps the last rendered image visible while the next preview is being prepared. Pipeline can reuse results from unchanged branches and reevaluates affected downstream nodes as their inputs change. Pipeline preview quality controls the working preview resolution. The final Export path uses the graph’s image result.',
          ] },
        ],
        related: ['pipeline-endpoints', 'pipeline-color', 'pipeline-compositing', 'pipeline-monitors', 'pipeline-components', 'settings-performance'],
      },
    ],
  },
  {
    id: 'files', title: 'Files & viewing', group: 'Guide',
    summary: 'Learn which files Forge accepts, how it stores them, and what you can do in the file viewer.',
    articles: [
      {
        id: 'file-import', title: 'Import, storage and duplicates',
        summary: 'Import files and Explorer drag-and-drop use the same file types and limits on Space and Schematic.',
        keywords: 'file drop drag and drop asset duplicate 10 gib import limits',
        sections: [
          { title: 'Import limits', terms: [
            ['Space and Schematic', 'Up to 50 local files per operation, up to 10 GiB per file and up to 10 GiB in total. A successfully imported file gets its own node.'],
            ['Gallery and Dataset attachments', 'Import uses a smaller budget of 128 MiB per file and 512 MiB per operation. The target also checks that the file is suitable for that view.'],
            ['Format checks', 'Forge checks the contents in addition to the extension. A format reader may impose its own limits for dimensions, decode size, page count or supported encoding.'],
          ] },
          { title: 'What goes into the project', paragraphs: [
            'A file already within the project root can be referenced at its existing path. A supported external file can be copied into project assets. If Forge finds the same registered bytes, a repeat import can add another node that points to the existing version. When searching unregistered working files takes longer than the interactive import budget, Forge stores its own copy and continues. The same version can be used from different levels of the project.',
            'Two files with the same name can contain different data. Forge keeps version references for project history. Deleting a card from the canvas removes the reference from the active view. Historical revisions can still need the file.',
            'Review the import report for individual failures. You can cancel a copy while it is running. Finishing import indicates that Forge is completing the commit. Space shows the new cards before background Pipeline previews finish refreshing.',
            'To investigate a rejected or slow import, open Logs and choose Files. The event distinguishes dialog, drag and drop, and clipboard. Duration for a selected file begins after confirmation in the file picker. For imports into Framework, choose Framework.',
            'Drop local files from Windows Explorer. If another app supplies an attachment without a local path, save it to disk first. Windows may block a drag before Forge receives it when the two apps run at different privilege levels. Launch Forge normally and try again, or use Import files.',
          ] },
        ],
        related: ['live-file-sources', 'file-formats', 'file-viewer', 'backup-restore'],
      },
      {
        id: 'live-file-sources', title: 'Keep imported files up to date',
        summary: 'Save a replacement at the original path and Forge updates its file cards, previews and live outputs.',
        keywords: 'source path auto refresh watcher png replacement same name external directory',
        sections: [
          { title: 'Files imported onto Space or Schematic', paragraphs: [
            'Forge tracks files chosen through Import files or dropped onto either canvas. Save new contents at the same path in a compatible format. The existing cards update and their connections stay in place, including when multiple cards use the same original.',
            'Settings → Workspace → Auto-refresh imported files controls this behavior for the current profile. It is on by default. Turn it off to pause these updates, then turn it back on to pick up later changes.',
            'Source paths outside the project are remembered in this device’s profile. If an older external import has no recorded source, or the original moved, import it again from the intended path. A brief gap during replacement can resolve when the file returns.',
          ] },
          { title: 'Folders, snapshots and recovery', terms: [
            ['Directory', 'Reads its selected project folder and eligible subfolders live. Its outputs reflect file additions, replacements and removals independently of the file-card setting.'],
            ['Gallery and Dataset attachments', 'Directly imported attachments are snapshots. Import the updated file to replace a captured copy.'],
            ['Replace file and document edits', 'Replacing a Space file manually, editing its text in Forge or importing changes from a writable copy switches the card to the version you selected.'],
            ['Metadata Inspection', 'After a replacement, open the new file version to run Deep, Forensic or Intelligence again. Origin shows the original dates, sidecars and Windows Zone.Identifier where Forge observed them.'],
            ['Backups', 'An archive contains the current contents of a linked project file. Use an earlier backup to recover bytes that were overwritten at the original path.'],
            ['Logs', 'Search for Refresh imported files to see successful updates and rejected source changes. Check the source path and file format if a replacement does not appear.'],
          ] },
        ],
        related: ['settings-workspace', 'node-directory', 'metadata-evidence', 'diagnostic-logs', 'backup-restore'],
      },
      {
        id: 'file-formats', title: 'Supported formats',
        summary: 'An imported file may support a visual preview, playback, text extraction, structural inspection or basic file information. Available actions depend on its format and encoding.',
        keywords: 'extensions codecs jpg wav pdf pptx 3d model zip exiftool ffmpeg',
        sections: [
          { title: 'Images, media and models', terms: [
            ['Still and animated images', '.png, .jpg, .jpeg, .webp, .gif, .exr, .tif, .tiff, .heic, .heif, .avif, .psd, .psb (saved RGB8 composite)'],
            ['Camera RAW', '.raw, .dng, .cr2, .cr3, .crw, .nef, .nrw, .arw, .srf, .sr2, .raf, .rw2, .rwl, .orf, .pef, .srw, .mrw, .iiq, .mos, .3fr, .fff, .kdc, .dcr, .dcs, .erf, .mef, .x3f, .ari'],
            ['Video', '.mp4, .mov, .webm, .mkv and .prores for compatible QuickTime files'],
            ['Audio', '.wav, .mp3, .flac, .aac, .m4a'],
            ['3D scenes and CAD', '.obj, .fbx, .gltf, .glb, .usd, .usda, .usdc, .usdz, .abc, .step and .stp'],
          ] },
          { title: 'Documents and other files', terms: [
            ['Documents and presentations', '.txt, .md, .py, .htm, .html, .pdf, .docx, .odt, .pptx'],
            ['Vector artwork', '.svg, .svgz, .ai with an embedded PDF, .eps, .epsf'],
            ['Tables and structured text', '.csv, .tsv, .xlsx, .json'],
            ['Archives', '.zip, .7z, .rar'],
            ['Windows binaries', '.exe, .dll'],
            ['Fonts', '.ttf, .otf, .ttc, .otc, .woff, .woff2'],
          ] },
          { title: 'Why two files can behave differently', paragraphs: [
            'The extension describes the container. A decoder must also support the stream, camera compression, embedded preview, or features used by the file. Metadata Inspection can still show the file’s name, size and signature when a media preview is unavailable.',
            'WAV import accepts structurally valid WAV containers, including PCM, floating-point audio, and compressed WAV encodings. Playback depends on the audio decoder. Use Development to inspect sound and attach a recording to Research through RAG. Legacy Research has separate WAV requirements for transcription.',
            'When a preview depends on a local renderer, the app can report a missing dependency. FFmpeg and FFprobe handle many media formats, ExifTool exposes embedded metadata, and some documents and models need format-specific tools.',
          ] },
        ],
        related: ['file-viewer', 'node-metadata', 'workflow-troubleshooting'],
      },
      {
        id: 'file-viewer', title: 'Preview and inspect files',
        summary: 'Open a file from Space, Schematic, Gallery, Documentation or Pool. The viewer fits available media within the window and preserves its aspect ratio.',
        sections: [
          { title: 'Images and pages', paragraphs: [
            'The viewer fits the complete picture and uses its normal background around the media. Bars encoded in a file keep their original appearance. Open a photo or RAW file, scroll to zoom and press Space twice to reset its view.',
            'Right-click an image card on Space and choose Copy image to paste a full-resolution PNG into another application. Forge confirms when the clipboard write finishes. Choose Copy node to paste the Forge card on Space or into a Schematic in the same project.',
            'Use the view buttons for thirds, center axes and diagonals. Each guide works independently. Flip horizontally or vertically to inspect the image or video from a different orientation without editing the file.',
            'Use the page controls to move through a multipage document. Text previews show an excerpt. The full text view uses pages for longer files.',
            'An imported HTML or HTM document can run inline scripts on its Space card and in the File viewer. Use a self-contained document with embedded assets. The isolated viewer blocks network requests and access to other files or to Forge commands.',
            'DOCX opens as a read-only document with its page layout, fonts, paragraph formatting, tables and images. Scroll to read the next page. Forge shows a notice when a font needs a substitute.',
            'Hold Ctrl while scrolling to zoom in a DOCX or PDF, both in the file viewer and in Editor.',
            'Scroll vertically or horizontally to explore the entire table. For XLSX, choose a worksheet in the Sheet menu. Double-click a cell to read its full value.',
            'Use Esc or Alt + mouse wheel to leave the file viewer. To work on a copy in another application, use the available file actions such as Download original or, for eligible documents, Edit copy and Import changes.',
          ] },
          { title: 'Playback and 3D', terms: [
            ['Audio and video', 'Inline controls start, pause and seek. Video starts paused at its poster and stays muted on the canvas. The frame indicator tracks video position and the sample indicator tracks audio position when available. The waveform shows audio peaks and can seek the player. A silent video shows its video timeline alone.'],
            ['Preparing playback', 'Forge retries when Core is busy. Play and seek become available when the source is ready. If preparation fails, the player displays the error.'],
            ['Space bar', 'In the expanded file viewer, press Space once to play audio, video, animated images or a 3D animation. Press it again to pause.'],
            ['Keep playing across views', 'A playing source continues when you enter a Plain, such as an Oscilloscope, in the same project. Return to its original player to pause it. Switching projects ends those playback sessions.'],
            ['Gallery navigation', 'Press Left or Right in the expanded viewer to move in Gallery order. Arrows adjust a focused timeline or volume control. Switching to a different tile stops playback of the previous tile.'],
            ['Loop', 'If Loop audio and video is enabled in Settings, playback repeats when it reaches the end.'],
            ['3D', 'Orbit, pan and zoom in the expanded viewer. Available textures, lights, cameras and animation depend on the file and its dependencies. Use the timeline when the model has supported animation.'],
          ] },
        ],
        related: ['settings-playback', 'file-formats', 'node-comparison', 'node-audio-waveform'],
      },
    ],
  },
  {
    id: 'connections', title: 'Ports & connections', group: 'Guide',
    summary: 'Read a wire by its direction, data type and target. Learn when to route, collect, or trigger.',
    articles: [
      {
        id: 'typed-connections', title: 'Connect compatible ports',
        summary: 'Inputs are on the left and outputs on the right. The wire carries a typed value to the target.',
        keywords: 'connections data links ports types required circle input output',
        sections: [
          { title: 'Make or remove a connection', steps: [
            'Drag an output onto an input. Use View → Data Links on Space to select the ports with the keyboard or inspect the existing graph.',
            'Check the wire label and target node. When there is more than one way to read a File, the target decides which type it needs.',
            'To remove a wire, use its context menu or its removal action in Data Links. Undo can restore the connection.',
          ] },
          { title: 'What the ports mean', terms: [
            ['Round input on Space', 'Marks an input the node needs for its primary task. Square inputs can receive optional data, configuration or compatible connections as shown by the node.'],
            ['One incoming connection', 'Connecting a new source replaces the previous wire on a single-input port. Multi-input nodes collect several sources. An output can fan out to multiple compatible targets.'],
            ['Compatibility', 'The graph checks port types and can check the source format and destination. A visually compatible wire can still produce an empty result if none of the files meet the target’s requirements. Self-links and directed cycles are rejected.'],
          ] },
        ],
        related: ['link-types', 'node-junction', 'node-pool', 'signal-chain'],
      },
      {
        id: 'link-types', title: 'Data types and live values',
        summary: 'One File port can supply raw files, pixels, text or a table. Collection nodes and analysis tools expose more specialized types.',
        sections: [
          { title: 'Read common wire labels', terms: [
            ['FileCollection and ImageCollection', 'Files by reference, or visual media from a visual source. A target may allow photos, video, vectors or a narrower set.'],
            ['TextContent and LinkCollection', 'Text, a number shown as text, a URL, or an ordered set of links. Note can display the links from Sources on separate lines.'],
            ['TableSource and TabularData', 'A source that can become a worksheet or a complete Dataset workbook. CSV, TSV and XLSX can supply table data through File.'],
            ['MetadataCollection and ColorPalette', 'File inspection results, sanitized link reports and calculated color samples. Dataset can expose each as a live worksheet.'],
            ['GraphData, CalendarRecords and CalendarTasks', 'A Schematic diagram, Calendar entries or tasks exposed to Checklist. Checklist also publishes completion records.'],
            ['CalendarSchedules', 'Dated marks with local times. Connect Calendar’s Schedules to Signal Schedule and choose one mark.'],
            ['ResearchSources', 'Saved research versions and citations that Intelligent can use as reviewed context.'],
            ['ExportPath and Signal', 'A project-relative folder and a pulse that starts work. Connect both result data and Signal to automate a dependent operation.'],
          ] },
          { title: 'Live input or snapshot', paragraphs: [
            'Note, Pool and many analysis nodes show current upstream data. Gallery captures accepted files into its own ordered collection. Documentation captures a revision on a run. Dataset can display linked sheets next to its own editable sheets.',
            'Junction routes an upstream value and preserves downstream compatibility. Pool collects different types and lets each consumer select matching data. A group organizes the canvas visually.',
          ] },
        ],
        related: ['node-file', 'node-note', 'node-gallery', 'node-dataset', 'node-pool'],
      },
    ],
  },
  {
    id: 'workflows', title: 'Run workflows', group: 'Guide',
    summary: 'Run preparation, conversion, compression and export in sequence and trace the result.',
    articles: [
      {
        id: 'signal-chain', title: 'Build a sequential signal chain',
        summary: 'A Signal starts a task. The next task starts after a successful result has been published.',
        keywords: 'trigger signal documentary saver compressor converter schedule workflow history tutorial editor video render nvenc',
        sections: [
          { title: 'Example · Python to Indicator', steps: [
            'Import a .py file. Connect File to Terminal or insert Editor and save your changes to Files first.',
            'Connect Signal Button to Terminal and Terminal to Indicator. Send a pulse and approve the script. The indicator lights only on exit code 0.',
          ] },
          { title: 'Example · Link Inspection to Dataset', steps: [
            'Connect Web’s URL or Sources’ Links to Link Inspection. Forge checks each address locally as it changes. Choose Inspect page to approve an isolated visit.',
            'Connect Report to Dataset’s Data input. The summary has one row per link. Additional sheets share a run ID and link number. The report omits the original address, private parameter values and captured page content.',
            'Export the selected sheet as CSV or TSV, or choose XLSX for the whole workbook. Send a Signal to Dataset for one CSV per sheet.',
          ] },
          { title: 'Example · Documentation to Saver', steps: [
            'Connect a File, Directory’s Files or Schematic’s Data to Assets. Combine file sources in Pool and connect its output to Assets. Enable Include .forge for a recoverable canvas.',
            'Connect Signal Button’s Signal to Documentation’s Signal input. Connect Documentation’s Signal output to Saver’s Signal input.',
            'Choose Batch for individual files or Archive for one ZIP with the connected files and optional snapshot. Connect that output to Saver’s Files input.',
            'Set Saver’s destination or wire Documentation’s Export path to Saver. Press Pulse and wait for Documentation to finish. Saver then receives the signal and saves its chosen result.',
          ] },
          { title: 'Example · Render Editor video and save it', steps: [
            'Connect one video File card to Editor’s Files input. Edit the clips in the workbench. The editing preview updates as you work.',
            'Connect Signal Button → Editor → Saver with Signal wires. Connect Editor’s Files output to Saver’s Files input and choose a destination in Saver.',
            'Press Pulse on Space or Render inside Editor. Editor passes Signal to Saver when Files is ready. You can also trigger Saver directly to request the pending render.',
            'Open File → Logs and search Render Editor video to see the request, duration and GPU or CPU path. A copied reference finds related steps from the same run.',
          ] },
          { title: 'Order and failure behavior', paragraphs: [
            'Each Signal input accepts one incoming connection. A new connection replaces the old one. All inputs wired to the same Signal output receive the pulse with the same millisecond timestamp, including through Junctions.',
            'Independent tasks can start in parallel. A task with a data dependency starts once that data is ready. Files and external tools can take different amounts of time to process.',
            'A task that fails stops its downstream Signal branch. If one task depends on another, connect the second task to the first task’s Signal output and data output, then read the first reported error before retrying.',
            'Use Signal Schedule for a date and time, or Signal Timer for a delay in minutes. Enter and save the value inside the button body. Signal Timer sends one pulse by default. Check Repeat to send a pulse every interval. The app schedules workflow work for the active project while Forge is running.',
          ] },
          { title: 'Run a workflow from Calendar', steps: [
            'In Calendar, right-click a future day and choose Add schedule mark. Enter a title and local time, then save the entry.',
            'Connect Calendar’s Schedules output to the button’s Schedule input. Choose the mark, press Save and connect the button’s Signal output to the workflow.',
            'After a successful run the entry reads Done in Calendar. If a task fails, the mark stays pending. To schedule another attempt, fix the failing task and set a new future date or time on the mark.',
            'In Logs, open Complete Calendar schedule mark and use its reference to find the workflow actions from the same pulse.',
          ] },
        ],
        related: ['node-documentary', 'node-editor', 'node-saver', 'node-signal-schedule', 'workflow-history', 'diagnostic-logs'],
      },
      {
        id: 'workflow-history', title: 'Read workflow history',
        summary: 'Find one text file per supported event in the project’s .history folder. Use Logs for detailed application diagnostics.',
        sections: [
          { title: 'Which events are recorded', paragraphs: [
            'History includes Project Setup creations, Documentation, Converter, Compressor, Metadata Cleaner, Framework export and Saver results along with each Indicator activation. Creating or restoring a full project archive and removing a project from Forge also have entries where the project folder is available.',
            'Each line records the UTC time, cause, action or node, result, reference, Forge version and initiator. Search Logs by the bracketed reference. For a signal chain it identifies the pulse. Indicator entries use the shared arrival timestamp for their branch.',
          ] },
          { title: 'Link Inspection', paragraphs: [
            'A saved local check, a cleared report, a visit, a QR read or a public catalog or repository check creates a history entry. Agent checks and denied visits identify the requesting client. The entry records the operation and outcome without the address, page content or secrets.',
            'Search Logs → Link Inspection by the reference in brackets. A history entry identifies the operation. Dataset uses runId and link number to connect the report sheets.',
          ] },
          { title: 'Identify the trigger', terms: [
            ['Automatic', 'A connected link or the current inspection policy changed.'],
            ['Agent', 'A check or request from the named MCP client.'],
            ['Activated by', 'Look for User, User (scheduled) or Agent with the client name. Project Setup uses a separate reference for each successful file operation.'],
            ['Manual', 'An action started directly. Manual · <button name> identifies a pulse started by a Signal Button.'],
            ['Scheduled date', 'A pulse from a named Signal Schedule.'],
            ['One-shot timer and Repeating timer', 'A pulse from a named Signal Timer. Older history entries use Scheduled interval.'],
          ] },
        ],
        related: ['node-project-setup', 'diagnostic-logs', 'signal-chain', 'project-revisions'],
      },
      {
        id: 'workflow-troubleshooting', title: 'Troubleshoot empty or failed results',
        summary: 'Start at the first node with an error, then follow its incoming data and Signal separately.',
        sections: [
          { title: 'Check the inputs', terms: [
            ['No output files', 'Check the input collection and run the producer. Stateful workflow nodes publish a result after a successful run.'],
            ['Converter shows Skip or Unavailable', 'Choose a supported target for each source format you want to convert. The list is based on the connected files and available conversion routes.'],
            ['Editor did not send Signal', 'Check that a supported video is connected and that the render finished. The editing preview can be ahead of Files while the render is pending. Inspect Render Editor video in Logs and retry from Editor.'],
            ['Editor adjustments did not return', 'Check that you reopened the same Editor and that the linked file is still the same version. In Logs, choose Editor and look for Save Editor adjustments errors.'],
            ['Terminal did not send Signal', 'Check the output for a Python error. Verify the interpreter in Settings → Workspace. Only a successful run sends the next pulse.'],
            ['Saver did not run', 'Connect a successful upstream Signal and a Files output. Check Export path, folder permissions and whether the drive or network share is available. In Logs, search Save workflow files and open the failed event.'],
            ['Stored file failed its integrity check', 'Check whether the original was moved or changed outside Forge. Restore a verified copy or import the intended version again.'],
            ['No video frame or metadata', 'Try the file viewer. Check whether the format, stream and dependencies are available. FFprobe provides stream information and ExifTool reads embedded tags.'],
          ] },
          { title: 'Use diagnostics', paragraphs: [
            'Open File → Logs and filter Warning or Error. Select the event to see the component, command, context, reference and time. For a signal chain, use the corresponding .history entries to find the failing step.',
          ] },
        ],
        related: ['diagnostic-logs', 'file-formats', 'node-converter', 'node-saver'],
      },
    ],
  },
];
