const { contextBridge, ipcRenderer, webUtils } = require('electron');

function onFileDrop(listener) {
  const nativeFiles = data => data && (Array.from(data.types).includes('Files') ||
    data.files.length > 0 || Array.from(data.items).some(item => item.kind === 'file'));
  const dragover = event => {
    if (nativeFiles(event.dataTransfer)) event.preventDefault();
  };
  const drop = async event => {
    const data = event.dataTransfer;
    if (!event.isTrusted || !nativeFiles(data)) return;
    event.preventDefault();
    const { clientX, clientY } = event;
    const targetElement = event.target instanceof Element ? event.target : document.elementFromPoint(clientX, clientY);
    const zone = targetElement?.closest('[data-forge-file-drop]') ??
      targetElement?.closest('.workspace')?.querySelector('.space-canvas[data-forge-file-drop]:not([hidden])');
    const targetId = zone?.getAttribute('data-forge-file-drop') || undefined;
    const cell = zone?.hasAttribute('data-forge-dataset-sheet') ? {
      nodeId: targetId,
      sheet: Number(zone.getAttribute('data-forge-dataset-sheet')),
      row: Number(zone.getAttribute('data-forge-dataset-row')),
      column: Number(zone.getAttribute('data-forge-dataset-column')),
    } : undefined;
    const target = zone?.hasAttribute('data-forge-layout-drop') ? { layoutId: targetId }
      : zone?.hasAttribute('data-forge-scheme-drop') ? { schemeId: targetId }
      : cell ? { datasetCell: cell } : { galleryId: targetId };
    const files = data.files.length ? Array.from(data.files) :
      Array.from(data.items).filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
    const registration = { single: Boolean(cell) };
    if (!zone) registration.issue = 'outside';
    else if (!files.length) registration.issue = 'virtual';
    else if (files.length <= (cell ? 1 : 50)) {
      registration.paths = files.map(file => {
        try { return webUtils.getPathForFile(file); }
        catch { return ''; }
      });
      if (registration.paths.some(file => !file)) registration.issue = 'virtual';
    }
    if (zone?.hasAttribute('data-forge-development') && registration.paths?.length && !registration.issue) {
      const result = await ipcRenderer.invoke('forge:project:ai-drop', { projectId: zone.dataset.forgeDevelopment, id: targetId, paths: registration.paths });
      if (!result.ok) zone.dispatchEvent(new CustomEvent('forge-drop-error', { detail: result.error.message }));
      return;
    }
    let reply;
    try { reply = await ipcRenderer.invoke('forge:project:register-drop', registration); }
    catch { reply = { ok: false, error: { code: 'IMPORT_UNAVAILABLE', message: 'Forge could not receive the dropped files.' } }; }
    listener({ clientX, clientY, ...target, reply });
  };
  globalThis.addEventListener('dragover', dragover, true);
  globalThis.addEventListener('drop', drop, true);
  return () => {
    globalThis.removeEventListener('dragover', dragover, true);
    globalThis.removeEventListener('drop', drop, true);
  };
}

function buildValue(name) {
  const prefix = '--forge-build-' + name + '=';
  return process.argv.find(value => value.startsWith(prefix))?.slice(prefix.length);
}

contextBridge.exposeInMainWorld('forge', {
  build: { version: buildValue('version'), channel: buildValue('channel'), managed: buildValue('managed') === 'true', user: buildValue('user') },
  uninstall: () => ipcRenderer.invoke('forge:project:uninstall'),
  updates: {
    status: () => ipcRenderer.invoke('forge:project:update-status'),
    check: () => ipcRenderer.invoke('forge:project:check-updates'),
    openDownloads: () => ipcRenderer.invoke('forge:project:update-downloads'),
    stage: selection => ipcRenderer.invoke('forge:project:stage-update', selection),
    restart: id => ipcRenderer.invoke('forge:project:restart-update', id),
    rollback: id => ipcRenderer.invoke('forge:project:rollback-update', id),
    onRestarted: listener => {
      const handler = () => listener();
      ipcRenderer.on('forge:updates:restarted', handler);
      return () => ipcRenderer.removeListener('forge:updates:restarted', handler);
    },
  },
  windowAction: action => ipcRenderer.invoke('forge:project:window-action', action),
  setGalleryImageFullscreen: active => ipcRenderer.invoke('forge:project:gallery-image-fullscreen', active),
  onCloseRequested: listener => {
    const handler = (_event, action, requestId) => {
      if (action !== 'close' && action !== 'quit') return;
      listener(action);
      if (action === 'quit' && typeof requestId === 'string') {
        ipcRenderer.send('forge:window:quit-acknowledged', requestId);
      }
    };
    ipcRenderer.on('forge:window:close-request', handler);
    return () => ipcRenderer.removeListener('forge:window:close-request', handler);
  },
  project: {
    create: title => ipcRenderer.invoke('forge:project:create', title),
    createDraft: () => ipcRenderer.invoke('forge:project:create-draft'),
    drafts: () => ipcRenderer.invoke('forge:project:drafts'),
    openDraft: id => ipcRenderer.invoke('forge:project:open-draft', id),
    discardDraft: id => ipcRenderer.invoke('forge:project:discard-draft', id),
    open: () => ipcRenderer.invoke('forge:project:open'),
    recent: withPreview => ipcRenderer.invoke('forge:project:recent', withPreview),
    recentMeasure: input => ipcRenderer.invoke('forge:project:recent-measure', input),
    openRecent: id => ipcRenderer.invoke('forge:project:open-recent', id),
    openInBackground: input => ipcRenderer.invoke('forge:project:open-in-background', input),
    removeRecent: input => ipcRenderer.invoke('forge:project:remove-recent', input),
    activate: id => ipcRenderer.invoke('forge:project:activate', id),
    saveAs: input => ipcRenderer.invoke('forge:project:save-as', input),
    merge: input => ipcRenderer.invoke('forge:project:merge', input),
    close: () => ipcRenderer.invoke('forge:project:close'),
    ai: input => ipcRenderer.invoke('forge:project:ai', input),
    resources: input => ipcRenderer.invoke('forge:project:resources', input),
    view: options => ipcRenderer.invoke('forge:project:view', options),
    archive: input => ipcRenderer.invoke('forge:project:archive', input),
    restoreArchive: () => ipcRenderer.invoke('forge:project:archive-restore'),
    restoreDocumentation: () => ipcRenderer.invoke('forge:project:documentation-restore'),
    relinkDocumentation: (projectId, folder) => ipcRenderer.invoke('forge:project:documentation-relink', { projectId, folder }),
    exportBackup: input => ipcRenderer.invoke('forge:project:backup-export', input),
    inspectBackup: () => ipcRenderer.invoke('forge:project:backup-inspect'),
    restoreBackup: token => ipcRenderer.invoke('forge:project:backup-restore', token),
    readSettings: () => ipcRenderer.invoke('forge:project:settings-read'),
    readProjectLocation: () => ipcRenderer.invoke('forge:project:project-location-read'),
    changeProjectLocation: reset => ipcRenderer.invoke('forge:project:project-location-change', reset),
    readHardwareAcceleration: () => ipcRenderer.invoke('forge:project:hardware-acceleration-read'),
    saveHardwareAcceleration: enabled => ipcRenderer.invoke('forge:project:hardware-acceleration-save', enabled),
    saveSettings: input => ipcRenderer.invoke('forge:project:settings-save', input),
    exportSettingsBackup: () => ipcRenderer.invoke('forge:project:settings-backup-export'),
    inspectSettingsBackup: () => ipcRenderer.invoke('forge:project:settings-backup-inspect'),
    restoreSettingsBackup: token => ipcRenderer.invoke('forge:project:settings-backup-restore', token),
    logsPage: request => ipcRenderer.invoke('forge:project:logs-page', request),
    cleanLogs: request => ipcRenderer.invoke('forge:project:logs-clean', request),
    onLogsChanged: listener => {
      const handler = () => listener();
      ipcRenderer.on('forge:diagnostics:changed', handler);
      return () => ipcRenderer.removeListener('forge:diagnostics:changed', handler);
    },
    exportLogs: () => ipcRenderer.invoke('forge:project:logs-export'),
    onLogsHealth: listener => {
      const handler = (_event, health) => listener(health);
      ipcRenderer.on('forge:diagnostics:health', handler);
      return () => ipcRenderer.removeListener('forge:diagnostics:health', handler);
    },
    chooseExportPath: input => ipcRenderer.invoke('forge:project:choose-export-path', input),
    projectSetup: input => ipcRenderer.invoke('forge:project:project-setup', input),
    terminalSettings: () => ipcRenderer.invoke('forge:project:terminal-settings'),
    stopTerminal: input => ipcRenderer.invoke('forge:project:terminal-stop', input),
    runWorkflow: input => ipcRenderer.invoke('forge:project:workflow-run', input),
    onWorkflow: listener => {
      const handler = (_event, value) => listener(value);
      ipcRenderer.on('forge:project:workflow-event', handler);
      return () => ipcRenderer.removeListener('forge:project:workflow-event', handler);
    },
    onAgent: listener => {
      const handler = (_event, value) => listener(value);
      ipcRenderer.on('forge:project:agent-event', handler);
      void ipcRenderer.invoke('forge:project:agent-ready', true);
      return () => {
        ipcRenderer.removeListener('forge:project:agent-event', handler);
        if (!ipcRenderer.listenerCount('forge:project:agent-event')) {
          void ipcRenderer.invoke('forge:project:agent-ready', false);
        }
      };
    },
    agentReply: input => ipcRenderer.invoke('forge:project:agent-reply', input),
    agentSite: input => ipcRenderer.invoke('forge:project:agent-site', input),
    agentRestore: input => ipcRenderer.invoke('forge:project:agent-restore', input),
    agentComponent: input => ipcRenderer.invoke('forge:project:agent-component', input),
    agentPermissions: () => ipcRenderer.invoke('forge:project:agent-permissions'),
    agentRevoke: input => ipcRenderer.invoke('forge:project:agent-revoke', input),
    agentOpen: input => ipcRenderer.invoke('forge:project:agent-open', input),
    agentCreate: input => ipcRenderer.invoke('forge:project:agent-create', input),
    agentValidate: input => ipcRenderer.invoke('forge:project:agent-validate', input),
    agentRun: input => ipcRenderer.invoke('forge:project:agent-run', input),
    apply: request => ipcRenderer.invoke('forge:project:apply', request),
    listTemplates: () => ipcRenderer.invoke('forge:project:templates-list'),
    saveTemplate: input => ipcRenderer.invoke('forge:project:template-save', input),
    loadTemplate: input => ipcRenderer.invoke('forge:project:template-load', input),
    removeTemplate: input => ipcRenderer.invoke('forge:project:template-remove', input),
    clipboardRead: projectId => ipcRenderer.invoke('forge:project:clipboard-read', { projectId }),
    copyAssetImage: input => ipcRenderer.invoke('forge:project:copy-asset-image', input),
    clipboardWrite: (projectId, text) => ipcRenderer.invoke('forge:project:clipboard-write', { projectId, text }),
    datasetClipboardWrite: (projectId, text) => ipcRenderer.invoke('forge:project:dataset-clipboard-write', { projectId, text }),
    saveViewport: input => ipcRenderer.invoke('forge:project:viewport', input),
    plainViewport: input => ipcRenderer.invoke('forge:project:plain-viewport', input),
    history: before => ipcRenderer.invoke('forge:project:history', before),
    importAssets: input => ipcRenderer.invoke('forge:project:import-assets', input),
    galleryPage: input => ipcRenderer.invoke('forge:project:gallery-page', input),
    galleryPreview: input => ipcRenderer.invoke('forge:project:gallery-preview', input),
    galleryOpenImage: input => ipcRenderer.invoke('forge:project:gallery-open-image', input),
    videoOpen: input => ipcRenderer.invoke('forge:project:video-open', input),
    videoRelease: src => ipcRenderer.invoke('forge:project:video-release', src),
    audioScope: input => ipcRenderer.invoke('forge:project:audio-scope', input),
    oscilloscopeSegment: input => ipcRenderer.invoke('forge:project:oscilloscope-segment', input),
    mediaWaveform: src => ipcRenderer.invoke('forge:project:media-waveform', src),
    modelOpen: input => ipcRenderer.invoke('forge:project:model-open', input),
    modelRelease: id => ipcRenderer.invoke('forge:project:model-release', id),
    linkedAssets: input => ipcRenderer.invoke('forge:project:linked-assets', input),
    converterFormats: input => ipcRenderer.invoke('forge:project:converter-formats', input),
    documentaryFiles: input => ipcRenderer.invoke('forge:project:documentary-files', input),
    documentaryPreview: input => ipcRenderer.invoke('forge:project:documentary-preview', input),
    linkedText: input => ipcRenderer.invoke('forge:project:linked-text', input),
    researchStatus: input => ipcRenderer.invoke('forge:project:research-status', input),
    modelReview: input => ipcRenderer.invoke('forge:project:model-review', input),
    modelSend: input => ipcRenderer.invoke('forge:project:model-send', input),
    modelCancel: input => ipcRenderer.invoke('forge:project:model-cancel', input),
    modelSave: input => ipcRenderer.invoke('forge:project:model-save', input),
    transcriptionReview: input => ipcRenderer.invoke('forge:project:transcription-review', input),
    transcriptionStart: input => ipcRenderer.invoke('forge:project:transcription-start', input),
    transcriptionCancel: input => ipcRenderer.invoke('forge:project:transcription-cancel', input),
    transcriptionSave: input => ipcRenderer.invoke('forge:project:transcription-save', input),
    researchPreview: input => ipcRenderer.invoke('forge:project:research-preview', input),
    researchAudio: input => ipcRenderer.invoke('forge:project:research-audio', input),
    releaseResearchAudio: src => ipcRenderer.invoke('forge:project:release-research-audio', src),
    checklistCompletions: input => ipcRenderer.invoke('forge:project:checklist-completions', input),
    datasetRead: input => ipcRenderer.invoke('forge:project:dataset-read', input),
    datasetPreview: input => ipcRenderer.invoke('forge:project:dataset-preview', input),
    datasetPage: input => ipcRenderer.invoke('forge:project:dataset-page', input),
    datasetWorkbook: input => ipcRenderer.invoke('forge:project:dataset-workbook', input),
    linkedDataset: input => ipcRenderer.invoke('forge:project:linked-dataset', input),
    exportWorkbook: input => ipcRenderer.invoke('forge:project:export-workbook', input),
    datasetAttachmentPreview: input => ipcRenderer.invoke('forge:project:dataset-attachment-preview', input),
    openDatasetAttachment: input => ipcRenderer.invoke('forge:project:open-dataset-attachment', input),
    datasetExport: input => ipcRenderer.invoke('forge:project:dataset-export', input),
    schemeRead: input => ipcRenderer.invoke('forge:project:scheme-read', input),
    schemeGraph: input => ipcRenderer.invoke('forge:project:scheme-graph', input),
    schemeExport: input => ipcRenderer.invoke('forge:project:scheme-export', input),
    schemeExportPdf: input => ipcRenderer.invoke('forge:project:scheme-export-pdf', input),
    blockedHosts: () => ipcRenderer.invoke('forge:project:blocked-hosts'),
    saveBlockedHosts: text => ipcRenderer.invoke('forge:project:save-blocked-hosts', text),
    checkLink: input => ipcRenderer.invoke('forge:project:check-link', input),
    linkInspection: input => ipcRenderer.invoke('forge:project:link-inspection', input),
    inspectPage: input => ipcRenderer.invoke('forge:project:link-inspection-run', input),
    cancelInspection: runId => ipcRenderer.invoke('forge:project:link-inspection-cancel', { runId }),
    onInspectionPolicy: listener => {
      const handler = () => listener();
      ipcRenderer.on('forge:link:policy', handler);
      return () => ipcRenderer.removeListener('forge:link:policy', handler);
    },
    onInspectionProgress: listener => {
      const handler = (_, data) => listener(data);
      ipcRenderer.on('forge:link:progress', handler);
      return () => ipcRenderer.removeListener('forge:link:progress', handler);
    },
    sitePreview: input => ipcRenderer.invoke('forge:project:site-preview', input),
    sourceGateStatus: input => ipcRenderer.invoke('forge:project:source-gate-status', input),
    sourceGateSet: input => ipcRenderer.invoke('forge:project:source-gate-set', input),
    sourcePreview: input => ipcRenderer.invoke('forge:project:source-preview', input),
    siteAttach: input => ipcRenderer.invoke('forge:project:site-attach', input),
    siteDetach: lease => ipcRenderer.invoke('forge:project:site-detach', lease),
    siteBounds: input => ipcRenderer.invoke('forge:project:site-bounds', input),
    siteForeground: input => ipcRenderer.invoke('forge:project:site-foreground', input),
    siteCommand: input => ipcRenderer.invoke('forge:project:site-command', input),
    cinemaEdit: input => ipcRenderer.invoke('forge:project:cinema-edit', input),
    cinemaPalette: input => ipcRenderer.invoke('forge:project:cinema-palette', input),
    onCinemaShortcut: listener => {
      const handler = (_event, value) => listener(value);
      ipcRenderer.on('forge:cinema:shortcut', handler);
      return () => ipcRenderer.removeListener('forge:cinema:shortcut', handler);
    },
    onSiteState: listener => {
      const handler = (_event, value) => listener(value);
      ipcRenderer.on('forge:site:state', handler);
      return () => ipcRenderer.removeListener('forge:site:state', handler);
    },
    onSiteEscape: listener => {
      const handler = (_event, lease) => listener(lease);
      ipcRenderer.on('forge:site:escape', handler);
      return () => ipcRenderer.removeListener('forge:site:escape', handler);
    },
    onSiteWheelBack: listener => {
      const handler = (_event, lease) => listener(lease);
      ipcRenderer.on('forge:site:wheel-back', handler);
      return () => ipcRenderer.removeListener('forge:site:wheel-back', handler);
    },
    runPalette: input => ipcRenderer.invoke('forge:project:run-palette', input),
    cancelAnalysis: input => ipcRenderer.invoke('forge:project:cancel-analysis', input),
    paletteStatus: input => ipcRenderer.invoke('forge:project:palette-status', input),
    paletteHistory: input => ipcRenderer.invoke('forge:project:palette-history', input),
    paletteFiles: input => ipcRenderer.invoke('forge:project:palette-files', input),
    runMetadata: input => ipcRenderer.invoke('forge:project:run-metadata', input),
    metadataStatus: input => ipcRenderer.invoke('forge:project:metadata-status', input),
    metadataAutoStatus: input => ipcRenderer.invoke('forge:project:metadata-auto-status', input),
    pipelineComponentsStatus: () => ipcRenderer.invoke('forge:project:pipeline-components-status'),
    openPipelineComponentTerms: id => ipcRenderer.invoke('forge:project:pipeline-component-license', id),
    installPipelineComponent: id => ipcRenderer.invoke('forge:project:pipeline-components-install', id),
    cancelPipelineComponent: id => ipcRenderer.invoke('forge:project:pipeline-components-cancel', id),
    removePipelineComponent: id => ipcRenderer.invoke('forge:project:pipeline-components-remove', id),
    metadataRuntimeStatus: () => ipcRenderer.invoke('forge:project:metadata-runtime-status'),
    retryMetadataRuntime: () => ipcRenderer.invoke('forge:project:metadata-runtime-retry'),
    metadataCleanerStatus: input => ipcRenderer.invoke('forge:project:metadata-cleaner-status', input),
    redactionInputs: input => ipcRenderer.invoke('forge:project:redaction-inputs', input),
    redactionPreview: input => ipcRenderer.invoke('forge:project:redaction-preview', input),
    redactionCancelPreview: input => ipcRenderer.invoke('forge:project:redaction-cancel-preview', input),
    redactionEditDraft: input => ipcRenderer.invoke('forge:project:redaction-edit-draft', input),
    redactionCopyMask: input => ipcRenderer.invoke('forge:project:redaction-copy-mask', input),
    redactionCancelCopy: input => ipcRenderer.invoke('forge:project:redaction-cancel-copy', input),
    redactionFindMasks: input => ipcRenderer.invoke('forge:project:redaction-find-masks', input),
    redactionFindDocumentMasks: input => ipcRenderer.invoke('forge:project:redaction-find-masks', input),
    onRedactionSearchProgress: callback => {
      const handler = (_event, progress) => callback(progress);
      ipcRenderer.on('forge:project:redaction-search-progress', handler);
      return () => ipcRenderer.removeListener('forge:project:redaction-search-progress', handler);
    },
    redactionCancelScan: input => ipcRenderer.invoke('forge:project:redaction-cancel-scan', input),
    redactionThumbnails: input => ipcRenderer.invoke('forge:project:redaction-thumbnails', input),
    redactionCancelThumbnails: input => ipcRenderer.invoke('forge:project:redaction-cancel-thumbnails', input),
    redactionApprove: input => ipcRenderer.invoke('forge:project:redaction-approve', input),
    redactionRevoke: input => ipcRenderer.invoke('forge:project:redaction-revoke', input),
    metadataHistory: input => ipcRenderer.invoke('forge:project:metadata-history', input),
    metadataFiles: input => ipcRenderer.invoke('forge:project:metadata-files', input),
    metadataPreview: input => ipcRenderer.invoke('forge:project:metadata-preview', input),
    metadataComparisonPreview: input => ipcRenderer.invoke('forge:project:metadata-comparison-preview', input),
    metadataLayerPage: input => ipcRenderer.invoke('forge:project:metadata-layer-page', input),
    metadataLocation: input => ipcRenderer.invoke('forge:project:metadata-location', input),
    metadataDeep: input => ipcRenderer.invoke('forge:project:metadata-deep', input),
    metadataProtectedTag: input => ipcRenderer.invoke('forge:project:metadata-protected-tag', input),
    metadataReport: input => ipcRenderer.invoke('forge:project:metadata-report', input),
    onMetadataReport: listener => {
      const handler = (_event, projectId) => listener(projectId);
      ipcRenderer.on('forge:project:metadata-report-ready', handler);
      return () => ipcRenderer.removeListener('forge:project:metadata-report-ready', handler);
    },
    metadataForensic: input => ipcRenderer.invoke('forge:project:metadata-forensic', input),
    metadataIntelligence: input => ipcRenderer.invoke('forge:project:metadata-intelligence', input),
    cancelMetadataIntelligence: input => ipcRenderer.invoke('forge:project:metadata-intelligence-cancel', input),
    metadataIntelligenceProgress: input => ipcRenderer.invoke('forge:project:metadata-intelligence-progress', input),
    exportMetadataVideoTimeline: input => ipcRenderer.invoke('forge:project:metadata-export-video-timeline', input),
    exportMetadataIntelligence: input => ipcRenderer.invoke('forge:project:metadata-export-intelligence', input),
    exportMetadataForensic: input => ipcRenderer.invoke('forge:project:metadata-export-forensic', input),
    exportMetadataRecovered: input => ipcRenderer.invoke('forge:project:metadata-export-recovered', input),
    exportMetadataArtifact: input => ipcRenderer.invoke('forge:project:metadata-export-artifact', input),
    metadataOrigin: input => ipcRenderer.invoke('forge:project:metadata-origin', input),
    exportMetadataDeep: input => ipcRenderer.invoke('forge:project:metadata-export-deep', input),
    comparisonChoices: input => ipcRenderer.invoke('forge:project:comparison-choices', input),
    comparisonMedia: input => ipcRenderer.invoke('forge:project:comparison-media', input),
    comparisonThumbnail: input => ipcRenderer.invoke('forge:project:comparison-thumbnail', input),
    comparisonMediaOpen: input => ipcRenderer.invoke('forge:project:comparison-media-open', input),
    runComparison: input => ipcRenderer.invoke('forge:project:run-comparison', input),
    editorPreview: input => ipcRenderer.invoke('forge:project:editor-preview', input),
    editorExport: input => ipcRenderer.invoke('forge:project:editor-export', input),
    comparisonStatus: input => ipcRenderer.invoke('forge:project:comparison-status', input),
    comparisonHistory: input => ipcRenderer.invoke('forge:project:comparison-history', input),
    comparisonLines: input => ipcRenderer.invoke('forge:project:comparison-lines', input),
    comparisonPreview: input => ipcRenderer.invoke('forge:project:comparison-preview', input),
    cancelImport: input => ipcRenderer.invoke('forge:project:cancel-import', input),
    onImportProgress: listener => {
      const handler = (_event, progress) => listener(progress);
      ipcRenderer.on('forge:project:import-progress', handler);
      return () => ipcRenderer.removeListener('forge:project:import-progress', handler);
    },
    onImportedFilesChanged: listener => {
      const handler = (_event, projectId, view) => listener(projectId, view);
      ipcRenderer.on('forge:project:imported-files-changed', handler);
      return () => ipcRenderer.removeListener('forge:project:imported-files-changed', handler);
    },
    directoryList: input => ipcRenderer.invoke('forge:project:directory-list', input),
    onDirectoryChanged: listener => {
      const handler = (_event, projectId) => listener(projectId);
      ipcRenderer.on('forge:project:directory-changed', handler);
      return () => ipcRenderer.removeListener('forge:project:directory-changed', handler);
    },
    directorySelectionVersion: input => ipcRenderer.invoke('forge:project:directory-selection-version', input),
    directoryPreview: input => ipcRenderer.invoke('forge:project:directory-preview', input),
    directoryVideoOpen: input => ipcRenderer.invoke('forge:project:directory-video-open', input),
    gitBind: input => ipcRenderer.invoke('forge:project:git-bind', input),
    gitUnbind: input => ipcRenderer.invoke('forge:project:git-unbind', input),
    gitRead: input => ipcRenderer.invoke('forge:project:git-read', input),
    gitDiff: input => ipcRenderer.invoke('forge:project:git-diff', input),
    gitMutate: input => ipcRenderer.invoke('forge:project:git-mutate', input),
    changeDirectory: input => ipcRenderer.invoke('forge:project:directory-change', input),
    pipelineScopePixels: input => ipcRenderer.invoke('forge:project:pipeline-scope-pixels', input),
    scopePixels: input => ipcRenderer.invoke('forge:project:scope-pixels', input),
    reportMonitorBackend: input => ipcRenderer.invoke('forge:project:monitor-backend', input),
    liveEditorScopeOutput: input => ipcRenderer.invoke('forge:project:live-editor-scope-output', input),
    previewAsset: input => ipcRenderer.invoke('forge:project:preview-asset', input),
    htmlPreview: input => ipcRenderer.invoke('forge:project:html-preview', input),
    htmlRelease: src => ipcRenderer.invoke('forge:project:html-release', src),
    previewLayoutInput: input => ipcRenderer.invoke('forge:project:layout-input-preview', input),
    layoutAutoMask: input => ipcRenderer.invoke('forge:project:layout-auto-mask', input),
    viewerAsset: input => ipcRenderer.invoke('forge:project:viewer-asset', input),
    liveEditorOpen: input => ipcRenderer.invoke('forge:project:live-editor-open', input),
    liveEditorUpdate: input => ipcRenderer.invoke('forge:project:live-editor-update', input),
    liveEditorCardPreview: input => ipcRenderer.invoke('forge:project:live-editor-card-preview', input),
    onLiveEditorChanged: listener => {
      const handler = (_event, projectId, nodeId) => listener(projectId, nodeId);
      ipcRenderer.on('forge:project:live-editor-changed', handler);
      return () => ipcRenderer.removeListener('forge:project:live-editor-changed', handler);
    },
    liveEditorDocument: input => ipcRenderer.invoke('forge:project:live-editor-update', input),
    officePages: input => ipcRenderer.invoke('forge:project:office-pages', input),
    viewerTable: input => ipcRenderer.invoke('forge:project:viewer-table', input),
    viewerExcerpt: input => ipcRenderer.invoke('forge:project:viewer-excerpt', input),
    poolContents: input => ipcRenderer.invoke('forge:project:pool-contents', input),
    fileFilterPorts: input => ipcRenderer.invoke('forge:project:file-filter-ports', input),
    openAsset: input => ipcRenderer.invoke('forge:project:open-asset', input),
    editorOpenImage: input => ipcRenderer.invoke('forge:project:editor-open-image', input),
    runPipelineBatch: input => ipcRenderer.invoke('forge:project:pipeline-batch', input),
    pipelineSourceInfo: input => ipcRenderer.invoke('forge:project:pipeline-source-info', input),
    editorOpenCanvasImage: input => ipcRenderer.invoke('forge:project:editor-open-canvas-image', input),
    editorImageDimensions: input => ipcRenderer.invoke('forge:project:editor-image-dimensions', input),
    editorFonts: input => ipcRenderer.invoke('forge:project:editor-fonts', input),
    editorCorrectorScopes: input => ipcRenderer.invoke('forge:project:editor-corrector-scopes', input),
    editorCurvesInput: input => ipcRenderer.invoke('forge:project:editor-curves-input', input),
    releaseImage: src => ipcRenderer.invoke('forge:project:release-image', src),
    documentEditState: input => ipcRenderer.invoke('forge:project:document-edit-state', input),
    openEditCopy: input => ipcRenderer.invoke('forge:project:open-edit-copy', input),
    importEditCopy: input => ipcRenderer.invoke('forge:project:import-edit-copy', input),
    revealEditCopy: input => ipcRenderer.invoke('forge:project:reveal-edit-copy', input),
    discardEditCopy: input => ipcRenderer.invoke('forge:project:discard-edit-copy', input),
    readAssetText: input => ipcRenderer.invoke('forge:project:read-asset-text', input),
    editTextAsset: input => ipcRenderer.invoke('forge:project:edit-text-asset', input),
    downloadAsset: input => ipcRenderer.invoke('forge:project:download-asset', input),
    replaceAsset: input => ipcRenderer.invoke('forge:project:replace-asset', input),
    onFileDrop,
  },
});
