import { app, BrowserWindow, ClipboardItem, Tray, WebContentsView, clipboard, dialog, ipcMain, nativeImage, protocol, session, shell } from 'electron';
import { createHash, X509Certificate, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, watch } from 'node:fs';
import { connectionActions, failureOutcome, recordActivity } from './ai-activity.mjs';
import { Workspace, isWorkspaceNode } from './ai-workspace.mjs';
import { Connections } from './ai-connectors.mjs';
import { execFile as runSetup } from 'node:child_process';
import { OfflineTools, installPath as aiRuntime } from './ai-runtime.mjs';
import { ImportedFiles } from './imported-files.mjs';
import { HtmlPreviews, htmlScheme } from './html-preview.mjs';
import { copyFile, link, mkdtemp, readFile, realpath, rename, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { CoreBusyError, CoreClient } from './core-client.mjs';
import { AssetOpen, audioScheme, imageScheme, pixelsScheme, videoScheme } from './asset-open.mjs';
import { officeRenderer, renderOfficePdf } from './office-preview.mjs';
import { docxPreviewLimit, docxThumbnail } from './docx-thumbnail.mjs';
import { assetExtensions, displayImageFormats, imageFormats, modelFormats, supportedAssetFormats, vectorFormats, videoFormats } from './asset-formats.mjs';
import { captureModelCompanions, ModelPreview } from './model-preview.mjs';
import { compatibleVideo, ffmpeg, mediaDecoderPid, runWorkflowMedia } from './media-decoder.mjs';
import { videoFrameInfo, videoTimelineInfo } from './video-acceleration.mjs';
import { openAudioScopeSource, supportsAudioScope } from './audio-scope-analysis.mjs';
import { compatibleAudio, mediaWaveform } from './media-waveform.mjs';
import { bundledExifTool } from './bundled-metadata.mjs';
import { DocumentEdits, chooseDocumentEditor, documentEditorFormat } from './document-edits.mjs';
import { GitBindings } from './git-bindings.mjs';
import { AgentBridge } from './agent-bridge.mjs';
import { TerminalRunner } from './terminal.mjs';
import { conversionTargets, relativeFolder, saverExportFolder, WorkflowRunner } from './workflow-runner.mjs';
import { clearWorkflowLiteralPreview, renderRedactionDraftPages, renderRedactionThumbnails, reviewRedactionDocumentPage, searchRedactionDocument, withRedactionDocumentSource } from './workflow-pdf.mjs';
import { findRedactionMasks } from './redaction-suggestions.mjs';
import { visibleOcrSession } from './workflow-ocr.mjs';
import { PrivacyWorkQueue } from './privacy-work-queue.mjs';
import { documentLimits } from './privacy-budget.mjs';
import { PrivacyWork } from './privacy-work.mjs';
import { mountRendererAssets, rendererPage, rendererScheme } from './renderer-assets.mjs';
import { layoutRasterArguments } from './workflow-layout.mjs';
import { layoutImage, layoutImageFormats, layoutMediaFormats } from './layout-media.mjs';
import { printVectorCanvas, rasterizeLayoutArtwork } from './layout-export.mjs';
import { validLayoutExport } from './layout-export-config.mjs';
import { LiveEditors } from './live-editor.mjs';
import { setupProject } from './project-setup.mjs';
import { writeProjectHistory } from './project-history.mjs';
import { recordLinkActivity } from './link-activity.mjs';
import { ProjectResources } from './project-resources.mjs';
import { RecentProjects, inspectRecentProject } from './recent-projects.mjs';
import { DraftProjects } from './draft-projects.mjs';
import { startUninstall } from './remove-installation.mjs';
import { DesktopDiagnostics } from './diagnostics.mjs';
import { Intelligent } from './intelligent.mjs';
import { MetadataAutoScan, metadataPassReview } from './metadata-autoscan.mjs';
import { MetadataIntelligence } from './metadata-intelligence.mjs';
import { writePublicTimeline } from './metadata-public-timeline.mjs';
import { comparePdfParsers, inspectPdfLayers, reviewPdfLayerPage, validLayerPage } from './metadata-pdf-layers.mjs';
import { Transcription, transcribeWithWhisper, transcribeLocalWav } from './transcription.mjs';
import { componentRequired, pipelineComponents, prepareBuiltInComponents } from './pipeline-components.mjs';
import { templateLibrary } from './templates.mjs';
import { metadataRuntime } from './metadata-runtime.mjs';
import { allowedSiteUrl, clearSiteSession, denySitePermissions, siteViewOptions } from './site-policy.mjs';
import { inspectPage, localReport, publicReport } from './link-inspection.mjs';
import { compareQr, consentRequired } from './link-evidence.mjs';
import { inspectCatalog, inspectRepository, publicApi } from './link-objects.mjs';
import { record, step } from './link-report.mjs';
import { parseBlockedHosts, profileBlockedHosts } from './link-policy.mjs';
import { SiteBrowser, purgeSiteBrowser, readSiteProxy } from './site-browser.mjs';
import { SiteProfileState } from './site-profile-state.mjs';
import { startVless, vlessOutbound } from './site-vless.mjs';
import { sweepSiteDownloads } from './site-downloads.mjs';
import { DesktopUpdates, installationFromExecutable } from './updates.mjs';
import { xrayDevelopmentDirectory } from './xray-release.mjs';
import { createTrayMenu } from './tray-menu.mjs';
import { completeStartup, readStartupChallenge, watchStartup } from './update-startup.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
// The Windows development executable has Forge's name but still launches the source app explicitly.
const packaged = app.isPackaged && !process.defaultApp;
const installedMetadata = packaged ? metadataRuntime(process.resourcesPath, app.getVersion(), event => {
  void diagnostics.metadataRuntime(event);
}, () => {
  if (openedProjectId) void refreshMetadataReaders({ projectId: openedProjectId }).catch(() => {});
}) : undefined;
if (!packaged) {
  const { developmentMetadataEnvironment } = await import('../../scripts/stage-metadata-tools.mjs');
  Object.assign(process.env, await developmentMetadataEnvironment());
}
const rendererDirectory = (!packaged && process.env.FORGE_DEV_RENDERER_DIR) || path.join(root, 'dist');
if (!path.isAbsolute(rendererDirectory)) throw new Error('Invalid Forge renderer directory');
process.env.FORGE_METADATA_PDF_RENDERER = path.join(rendererDirectory, 'workflow-pdf.html');
const entry = rendererPage('index.html');
const coreExecutable = packaged
  ? path.join(process.resourcesPath, 'bin', 'forge-core.exe')
  : process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const xrayExecutable = path.join(packaged ? path.join(process.resourcesPath, 'bin', 'xray') : xrayDevelopmentDirectory(root), 'xray.exe');
const fixtureMode = !packaged && process.env.FORGE_QUALIFICATION === '1';
const offscreenBenchmark = fixtureMode && process.env.FORGE_CANVAS_FIXTURE === '500';
const qualifierDirectory = fixtureMode ? process.env.FORGE_QUALIFICATION_DATA : undefined;
const developmentProfile = !packaged ? process.env.FORGE_DEV_PROFILE_DIR : undefined;
const installation = packaged ? process.env.FORGE_INSTALLATION_ROOT ??
  installationFromExecutable(process.execPath, app.getVersion()) : undefined;
const icon = nativeImage.createFromBuffer(readFileSync(new URL('./anvil.png', import.meta.url)));
let leftAltPressed = false;
function trackLeftAlt(input) {
  if (input.code === 'AltLeft' || input.key === 'Alt' && input.location === 1) leftAltPressed = input.type === 'keyDown';
  else if (!input.alt) leftAltPressed = false;
}
const galleryExtensions = [...imageFormats, ...vectorFormats, ...videoFormats].flatMap(assetExtensions);
if (process.platform === 'win32') app.setAppUserModelId('Forge.Desktop');
const startupChallenge = readStartupChallenge(installation, app.getVersion());
const startupBarrier = startupChallenge ? Promise.withResolvers() : null;
if (qualifierDirectory || developmentProfile) app.setPath('userData', qualifierDirectory || developmentProfile);
if (installation) {
  if (!path.isAbsolute(installation)) throw new Error('Invalid Forge installation path');
  const profile = path.join(path.dirname(installation), 'Profile');
  mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
  if (!app.requestSingleInstanceLock()) app.exit(1);
}
const stopStartupWatch = startupChallenge ? watchStartup(startupChallenge.supervisorPid, () => app.exit(1)) : undefined;
if (packaged && !process.env.FORGE_METADATA_EXIFTOOL) {
  try {
    const exiftool = await bundledExifTool(process.resourcesPath, app.getPath('userData'));
    if (exiftool) process.env.FORGE_METADATA_EXIFTOOL = exiftool;
  } catch {
    // Core reports reduced metadata when the optional inspection tool is unavailable.
  }
}
const hardwareSettingsFile = path.join(app.getPath('userData'), 'hardware-acceleration.json');
const projectLocationFile = path.join(app.getPath('userData'), 'project-location.json');
const configuredHardwareAcceleration = () => {
  try { return JSON.parse(readFileSync(hardwareSettingsFile, 'utf8')).enabled !== false; }
  catch { return true; }
};
const startupHardwareAcceleration = configuredHardwareAcceleration();
let hardwareAcceleration = startupHardwareAcceleration;
let hardwareSettingsWrite = Promise.resolve();
if (!startupHardwareAcceleration) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-accelerated-video-decode');
}
process.env.FORGE_PIPELINE_GPU = hardwareAcceleration ? '1' : '0';
const builtInBin = packaged ? path.join(process.resourcesPath, 'bin') : undefined;
let builtInPreparation;
if (builtInBin) {
  const started = performance.now();
  try {
    if (await prepareBuiltInComponents(builtInBin)) builtInPreparation = { duration: performance.now() - started };
  } catch {
    builtInPreparation = { duration: performance.now() - started, errorCode: 'BUILTIN_COMPONENTS_PREPARE' };
  }
}
const builtInComponents = builtInBin ? path.join(builtInBin, 'forge-components') : path.join(root, '.local', 'builtin-components');
const components = pipelineComponents(app.getPath('userData'), builtInComponents);
process.env.FORGE_BUILTIN_COMPONENTS = builtInComponents;
process.env.FORGE_MANAGED_OPENUSD_PYTHON = path.join(components.directory('openUsd'), 'python.exe');
process.env.FORGE_PIPELINE_COMPONENTS = components.root;
process.env.FORGE_PIPELINE_COMPONENT_WORKER = components.worker;
const recentProjects = new RecentProjects(app.getPath('userData'));
const draftProjects = new DraftProjects(app.getPath('userData'));
const gitBindings = new GitBindings(app.getPath('userData'));
const assetOpen = new AssetOpen(app.getPath('userData'));
const privacyWork = new PrivacyWork(app.getPath('userData'));
const privacyQueue = new PrivacyWorkQueue();
let refreshImportedFiles;
const importedFiles = new ImportedFiles(app.getPath('userData'), coreRequestWhenAvailable, (projectId, view, nodes) => {
  for (const nodeId of nodes) void assetOpen.invalidateVideos(nodeId).catch(() => {});
  liveEditors.invalidateSources(projectId, nodes);
  if (window && !window.isDestroyed()) window.webContents.send('forge:project:imported-files-changed', projectId, view);
}, () => refreshImportedFiles === true && !quitting && !choosingDirectory && !activeImport && !activeAnalysis,
async (directory, source, asset) => {
  if (modelFormats.includes(asset.format)) await captureModelCompanions(directory, source, asset);
}, event => { void diagnostics.importRefresh(event); });
const modelPreview = new ModelPreview(directory => assetOpen.discard(directory));
const documentEdits = new DocumentEdits(app.getPath('userData'));
const projectResources = new ProjectResources(coreExecutable);
const aiConnections = new Connections(app.getPath('userData'), url => shell.openExternal(url));
const aiMeters = new OfflineTools();
let aiWorkspace;
function closeWorkspace() {
  const former = aiWorkspace;
  aiWorkspace = undefined;
  return former?.close();
}
function observeWorkspace(space, directory) {
  if (space.projectId !== openedProjectId || directory !== openedDirectory) return;
  if (aiWorkspace && (directory !== aiWorkspace.root || aiWorkspace.projectId !== space.projectId)) void closeWorkspace();
  if (!space.nodes.some(isWorkspaceNode)) {
    if (aiWorkspace) void closeWorkspace();
    return;
  }
  const projectId = space.projectId;
  const request = async command => {
    if (directory !== openedDirectory) throw Error('Project changed.');
    const result = await coreRequestWhenAvailable({ projectId }, command);
    if (!result.ok) throw Error(result.error.message);
    return result.value;
  };
  aiWorkspace ??= new Workspace(directory, projectId, request, aiConnections, {
    audit: event => recordActivity(diagnostics, directory, { ...event, projectId }),
    confirm: async (message, detail) => (await dialog.showMessageBox(window, { type: 'question', message, detail,
      buttons: ['Cancel', 'Allow once'], defaultId: 0, cancelId: 0 })).response === 1 && openedProjectId === projectId,
    pick: async () => (await dialog.showOpenDialog(window, { properties: ['openFile', 'multiSelections'] })).filePaths,
    directory: async () => (await dialog.showOpenDialog(window, { properties: ['openDirectory'] })).filePaths[0],
    resume: (nodeId, revision, pulse) => workflow.run(projectId, nodeId, 'Snapshot recovery', undefined, undefined, undefined, revision, undefined, pulse),
    save: async defaultPath => (await dialog.showSaveDialog(window, { defaultPath })).filePath,
    pids: () => ({ Core: core?.pid, UI: window?.webContents.getOSProcessId(), Desktop: process.pid, Media: mediaDecoderPid(projectId) }),
    stats: groups => aiMeters.submit({ op: 'metrics', groups }, undefined, 8000).catch(() => ({})),
  });
  aiWorkspace.observe(space);
}

const desktopUpdates = new DesktopUpdates({
  installation,
  executable: process.execPath,
  installed: app.getVersion(),
});
const htmlPreviews = new HtmlPreviews(directory => assetOpen.discard(directory));
protocol.registerSchemesAsPrivileged([imageScheme, audioScheme, videoScheme, pixelsScheme, rendererScheme, htmlScheme].map(scheme => ({
  scheme, privileges: { standard: true, secure: true, stream: true,
    corsEnabled: scheme !== audioScheme && scheme !== htmlScheme, supportFetchAPI: [videoScheme, pixelsScheme, rendererScheme].includes(scheme) },
})));

let window;
let tray;
let trayMenu;
let quitting = false;
let trayQuitRequest;
let unresponsiveQuitWindow;
let site;
let lastSitePopup;
let lastSiteDownload;
let activeSite;
const siteBrowsers = new Map();
const openingSites = new Map();
let core;
let pipelinePreviewCore;
let pipelinePreviewQueue = Promise.resolve();
const pipelinePreviewRequests = new Map();
let openedDirectory;
let openedProjectId;
const liveEditors = new LiveEditors(coreRequestWhenAvailable, copyProjectAsset, assetOpen, (projectId, nodeId) => {
  if (projectId === openedProjectId && window && !window.isDestroyed()) {
    window.webContents.send('forge:project:directory-changed', projectId);
    window.webContents.send('forge:project:live-editor-changed', projectId, nodeId);
  }
}, () => hardwareAcceleration, (projectId, nodeId, status) => {
  if (projectId === openedProjectId && window && !window.isDestroyed()) {
    window.webContents.send('forge:project:workflow-event', { projectId, nodeId, status });
  }
}, event => { void diagnostics.editorRender(event); });
let agentReady = false;
const agents = new AgentBridge(app.getPath('userData'), async (client, projectId) => {
  if (!window || window.isDestroyed() || !window.isVisible() || projectId !== openedProjectId) return false;
  if (!projectId) return 'Home';
  const view = await coreRequestWhenAvailable({ projectId }, { kind: 'view', renderEditorOutputs: false });
  if (!view.ok || view.value.space.projectId !== projectId) return false;
  return view.value.space.title;
}, event => {
  if (!agentReady || !window || window.isDestroyed()) return false;
  window.webContents.send('forge:project:agent-event', event);
  return true;
}, (client, operation, outcome) => void diagnostics.agentPermission(client, operation, outcome));
const terminal = new TerminalRunner(async ({ name, executable, root, hash }) => {
  if (!window || window.isDestroyed()) return false;
  const result = await dialog.showMessageBox(window, {
    type: 'warning', title: 'Terminal', message: 'Run ' + name + ' in Python?',
    detail: 'This script can access files and the network with your permissions. Only run code you trust. Forge remembers this exact script for this node until you quit.\n\n' +
      'Python: ' + executable + '\nWorking directory: ' + root + '\nSHA-256: ' + hash,
    buttons: ['Cancel', 'Run'], defaultId: 0, cancelId: 0,
  });
  return result.response === 1;
});
const workflow = new WorkflowRunner(async (command, options) => {
  const projectId = openedProjectId;
  if (command.kind === 'documentationSnapshot') {
    command.origins = await importedFiles.snapshotOrigins(projectId, openedDirectory);
  }
  if (options?.needsLegacyMetadataRuntime) await installedMetadata?.ensure().catch(() => {});
  const deadline = performance.now() + 5_000;
  for (;;) {
    try {
      const request = () => coreRequestWhenAvailable({ projectId }, command, { ...options, interactive: true });
      return await (command.kind === 'runMetadataCleaner' ? components.track('openUsd', request) : request());
    } catch (error) {
      // CoreBusyError means this command was never submitted to Core.
      if (!(error instanceof CoreBusyError) || performance.now() >= deadline) throw error;
      await delay(50, undefined, { signal: options?.signal });
    }
  }
},
  projectId => projectId === openedProjectId ? openedDirectory : undefined,
  (projectId, nodeId, status, view, signalSchedules, signalDelivery) => {
    if (view && openedDirectory && projectId === openedProjectId) void remember(view.space, openedDirectory, { ok: true, value: view });
    if (window && !window.isDestroyed()) window.webContents.send('forge:project:workflow-event', { projectId, nodeId, status, view, signalSchedules, signalDelivery });
  }, rendererDirectory, () => hardwareAcceleration, event => diagnostics.workflowStep(event),
  (projectId, nodeId, context) => liveEditors.ready(projectId, nodeId, context),
  (projectId, nodeId, expectedVersion, context) => liveEditors.render(projectId, nodeId, expectedVersion, context),
  privacyWork, privacyQueue, terminal);
const editorRenderRequests = new Map();
let directoryWatcher;
let directoryWatchTimer;
const authorizedProjects = new Map();
const ollamaFixturePort = fixtureMode ? Number(process.env.FORGE_QUALIFICATION_OLLAMA_PORT) : undefined;
const intelligent = new Intelligent({
  prepare: request => core.request({ kind: 'modelContext', request }), currentProject: () => openedProjectId,
  fixturePort: ollamaFixturePort,
});
const transcribeManaged = (audio, duration, language, signal) => components.use('whisper', directory =>
  transcribeWithWhisper(directory, audio, duration, language, signal, privacyWork));
const transcription = new Transcription({
  managedAvailable: () => components.installed('whisper'),
  transcribeManaged,
  prepare: (request, destination, operationId) => core.request({ kind: 'researchTranscription', request, destination, operationId }),
  currentProject: () => openedProjectId,
  copy: exportAudio => copyProjectAsset(openedProjectId, 'wav', exportAudio),
  discard: directory => assetOpen.discard(directory),
  cancelCopy: operationId => core.cancelAnalysis(operationId),
  fixturePort: fixtureMode ? Number(process.env.FORGE_QUALIFICATION_TRANSCRIPTION_PORT) : undefined,
});
const transcriptionPort = fixtureMode ? Number(process.env.FORGE_QUALIFICATION_TRANSCRIPTION_PORT) : NaN;
const objectRuntime = installedMetadata?.directory ?? process.env.FORGE_OBJECT_RUNTIME ??
  path.join(root, '.local', 'metadata-tools', 'file-intelligence-runtime');
const speechPort = Number.isInteger(transcriptionPort) && transcriptionPort > 0 && transcriptionPort <= 65535 ? transcriptionPort : undefined;
const fixtureWhisper = fixtureMode && !speechPort && existsSync(path.join(objectRuntime, 'whisper', 'whisper-cli.exe'));
const fixtureVocabulary = fixtureMode && existsSync(path.join(objectRuntime, 'open-vocabulary', 'owlvit.onnx'));
if (path.isAbsolute(objectRuntime)) process.env.FORGE_OBJECT_RUNTIME = objectRuntime;
process.env.FORGE_INSPECTION_SPEECH_PROFILE = speechPort ? `local:${speechPort}` : fixtureWhisper ? 'bundled-fixture' : 'managed-whisper';
const metadataIntelligence = new MetadataIntelligence({
  privacyWork,
  privacyQueue,
  rendererDirectory, objectRuntime: path.isAbsolute(objectRuntime) ? objectRuntime : undefined,
  useVocabulary: detect => fixtureVocabulary ? detect(path.join(objectRuntime, 'open-vocabulary')) : components.use('owlVit', detect),
  transcribe: (audio, duration, language, signal) => {
    if (speechPort) return transcribeLocalWav(audio, duration, language, signal, speechPort);
    if (fixtureWhisper) return transcribeWithWhisper(path.join(objectRuntime, 'whisper'), audio, duration, language, signal, privacyWork);
    return transcribeManaged(audio, duration, language, signal);
  },
  prepare: (input, destination, signal) => metadataDetails(input, 'metadataSemantic', { destination }, { signal }),
  prepareFull: async (input, destination, signal) => {
    signal.throwIfAborted();
    const operationId = randomUUID();
    const cancel = () => { void core?.cancelAnalysis(operationId).catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try { return await metadataDetails(input, 'metadataVideoSource', { destination, operationId }); }
    finally { signal.removeEventListener('abort', cancel); }
  },
  validate: input => metadataDetails(input, 'metadataImportAsset'),
});
const metadataAutoScan = new MetadataAutoScan({
  files: ({ projectId, ...selection }, signal) =>
    coreRequestWhenAvailable({ projectId }, { kind: 'metadataFiles', ...selection }, { signal }),
  run: runAutomaticMetadata,
});
let metadataReaderProfiles;
let choosingDirectory = false;
const pendingDrops = new Map();
let pendingClipboardImage;
let activeImport;
let activeAnalysis;
let inspectedBackup;
let inspectedSettingsBackup;
let settingsReady;
let restartingForUpdate = false;
const diagnostics = new DesktopDiagnostics(coreExecutable, app.getPath('userData'), health => {
  if (window && !window.isDestroyed()) window.webContents.send('forge:diagnostics:health', health);
}, () => {
  if (window && !window.isDestroyed()) window.webContents.send('forge:diagnostics:changed');
});
app.on('child-process-gone', (_event, details) => {
  if (!quitting && details.type === 'GPU') diagnostics.processExit('gpu-exit', details.reason);
});

function primaryFrame(frame) {
  if (!frame || frame.parent) return false;
  try {
    const url = new URL(frame.url);
    url.search = '';
    url.hash = '';
    return url.href === entry;
  } catch {
    return false;
  }
}

function trustedFrame(event) {
  return event.sender === window?.webContents && primaryFrame(event.senderFrame);
}

ipcMain.on('forge:window:quit-acknowledged', (event, requestId) => {
  if (trayQuitRequest?.id === requestId && trustedFrame(event)) trayQuitRequest.acknowledge();
});

function bridge(command, handler, { needsCore = true, observe = true } = {}) {
  ipcMain.handle('forge:project:' + command, async (event, payload) => {
    if (startupBarrier) await startupBarrier.promise;
    if (!trustedFrame(event)) {
      void diagnostics.deny();
      return projectError('FORBIDDEN', 'This frame cannot access Forge projects.');
    }
    if (quitting) return projectError('PROJECT_BUSY', 'Forge is closing.');
    const previousProjectId = openedProjectId;
    const timing = { started: performance.now() };
    let reply;
    try {
      if (needsCore && !existsSync(coreExecutable)) {
        reply = projectError('CORE_UNAVAILABLE', 'Build Forge Core before working with local projects.');
      } else {
        if (needsCore) core ??= new CoreClient(coreExecutable);
        reply = await handler(payload, timing);
      }
    } catch (error) {
      reply = error instanceof CoreBusyError
        ? projectError('CORE_BUSY', error.message)
        : projectError('CORE_UNAVAILABLE', 'Forge Core is not responding.');
    }
    return observe ? diagnostics.observe(command, previousProjectId, reply, payload, timing.started) : reply;
  });
}

function projectError(code, message) {
  return { ok: false, error: { code, message } };
}

bridge('update-status', async () => ({ ok: true, value: await desktopUpdates.status() }), { needsCore: false });
bridge('update-downloads', async () => {
  await shell.openExternal('https://github.com/psewdon1m/forge/releases');
  return { ok: true, value: null };
}, { needsCore: false });
bridge('pipeline-components-status', async () => ({ ok: true, value: await components.status() }), { needsCore: false, observe: false });
bridge('pipeline-component-license', async id => {
  const url = components.terms(id);
  if (!url) return projectError('INVALID_INPUT', 'Unknown component.');
  await shell.openExternal(url);
  return { ok: true, value: null };
}, { needsCore: false, observe: false });
bridge('pipeline-components-install', async id => {
  if (!components.terms(id)) return projectError('INVALID_INPUT', 'Unknown component.');
  try {
    await components.install(id);
    if (openedProjectId) void refreshMetadataReaders({ projectId: openedProjectId }).catch(() => {});
    return { ok: true, value: await components.status() };
  } catch (error) {
    return projectError(error.code === 'COMPONENT_CANCELED' ? 'PIPELINE_COMPONENT_CANCELED' : 'PIPELINE_COMPONENT_INSTALL', error.message);
  }
}, { needsCore: false });
bridge('pipeline-components-cancel', async id => {
  if (!components.terms(id)) return projectError('INVALID_INPUT', 'Unknown component.');
  components.cancel(id);
  return { ok: true, value: await components.status() };
}, { needsCore: false });
bridge('pipeline-components-remove', async id => {
  if (!components.terms(id)) return projectError('INVALID_INPUT', 'Unknown component.');
  try {
    await components.remove(id);
    if (openedProjectId) void refreshMetadataReaders({ projectId: openedProjectId }).catch(() => {});
    return { ok: true, value: await components.status() };
  } catch (error) {
    return projectError('PIPELINE_COMPONENT_REMOVE', error.message);
  }
}, { needsCore: false });
bridge('metadata-runtime-status', () => ({ ok: true, value: installedMetadata?.status() ?? { state: 'development' } }),
  { needsCore: false, observe: false });
bridge('metadata-runtime-retry', () => {
  if (installedMetadata?.status().state === 'unavailable') void installedMetadata.ensure().catch(() => {});
  return { ok: true, value: installedMetadata?.status() ?? { state: 'development' } };
}, { needsCore: false, observe: false });
bridge('check-updates', async () => {
  const status = await desktopUpdates.check(result => {
    if (result.state === 'unavailable') return diagnostics.updaterUnavailable();
    if (result.state === 'error' || result.state === 'latestMatchesInstalled') {
      return diagnostics.recordUpdateMetadata('update-check', result);
    }
  });
  return { ok: true, value: status };
}, { needsCore: false });

bridge('uninstall', async () => {
  if (!installation) return projectError('UNINSTALL_UNAVAILABLE', 'Open Forge through its installed launcher.');
  if (choosingDirectory || activeImport || activeAnalysis || restartingForUpdate) {
    return projectError('PROJECT_BUSY', 'Wait for the current operation to finish.');
  }
  choosingDirectory = true;
  let scheduled = false;
  try {
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning', title: 'Uninstall Forge', message: 'Remove Forge from this PC?',
      detail: 'Forge will close and remove its program files, local settings, site data, logs and shortcuts. Your project folders and backups will stay where they are.',
      buttons: ['Cancel', 'Uninstall Forge'], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (response !== 1) return { ok: true, value: null };
    await startUninstall(installation, process.execPath);
    scheduled = true;
    setImmediate(() => app.quit());
    return { ok: true, value: null };
  } catch {
    return projectError('UNINSTALL_FAILED', 'Forge could not start the uninstaller.');
  } finally {
    if (!scheduled) choosingDirectory = false;
  }
}, { needsCore: false });

async function restartForUpdate(id, backup, rollback = false) {
  try {
    await desktopUpdates.restart(id, backup, rollback);
    restartingForUpdate = true;
    setImmediate(() => app.quit());
    return { ok: true, value: null };
  } catch (error) {
    if (error.code === 'ROLLBACK_BACKUP_INVALID') {
      return projectError('ROLLBACK_BACKUP_INVALID', 'Choose the original ZIP saved for this update.');
    }
    if (rollback) return projectError('UPDATE_ROLLBACK_FAILED', 'Forge Launcher could not accept the rollback. Review the update job and retry.');
    return projectError('UPDATE_RESTART_FAILED', 'Forge Launcher could not start the update. Check the prepared job and its backup.');
  }
}

bridge('stage-update', async input => {
  if (choosingDirectory || activeImport) return projectError('PROJECT_BUSY', 'Wait for the current operation to finish.');
  if (!input || !desktopUpdates.canStage(input)) {
    return projectError('INVALID_INPUT', 'Check for updates and select the verified release.');
  }
  choosingDirectory = true;
  try {
    const selected = await dialog.showSaveDialog(window, {
      title: 'Save update backup',
      defaultPath: `Forge-${app.getVersion()}-before-${input.version}.zip`,
      filters: [{ name: 'Forge backup', extensions: ['zip'] }],
    });
    if (selected.canceled || !selected.filePath) return { ok: true, value: null };
    const job = await desktopUpdates.stage(input, selected.filePath);
    if (job.rejection) {
      const correlationId = await diagnostics.recordUpdateMetadata('update-stage', job.rejection);
      return { ok: false, error: { code: 'UPDATE_METADATA_REJECTED', message: job.rejection.message, correlationId } };
    }
    await diagnostics.recordUpdate(job);
    if (job.phase === 'staged') {
      const restart = await restartForUpdate(job.id, selected.filePath);
      if (!restart.ok) return restart;
    }
    return { ok: true, value: job };
  } catch {
    return projectError('UPDATE_PREPARATION_FAILED', 'Forge could not confirm preparation. Check for updates and try again.');
  } finally {
    if (!restartingForUpdate) choosingDirectory = false;
  }
}, { needsCore: false });

async function chooseUpdateBackupAndRestart(id, rollback) {
  if (choosingDirectory || activeImport) return projectError('PROJECT_BUSY', 'Wait for the current operation to finish.');
  choosingDirectory = true;
  try {
    const status = await desktopUpdates.status();
    const job = status.lastJob;
    if (!job || job.id !== id || (rollback ? !job.canRollBack : job.phase !== 'staged')) {
      return projectError('INVALID_INPUT', rollback ? 'Select a completed update with a verified previous version.' : 'Select the current prepared update.');
    }
    const selected = await dialog.showOpenDialog(window, {
      title: 'Open the original update backup', properties: ['openFile'],
      filters: [{ name: 'Forge backup', extensions: ['zip'] }],
    });
    if (selected.canceled || selected.filePaths.length !== 1) return { ok: true, value: null };
    return await restartForUpdate(id, selected.filePaths[0], rollback);
  } finally {
    if (!restartingForUpdate) choosingDirectory = false;
  }
}

bridge('restart-update', id => chooseUpdateBackupAndRestart(id, false), { needsCore: false });
bridge('rollback-update', id => chooseUpdateBackupAndRestart(id, true), { needsCore: false });

async function requestSettings(command) {
  settingsReady ??= core.request({ kind: 'settingsOpen', profile: app.getPath('userData') });
  let initialized;
  try {
    initialized = await settingsReady;
  } catch (error) {
    settingsReady = undefined;
    throw error;
  }
  if (!initialized.ok) {
    settingsReady = undefined;
    return initialized;
  }
  const result = await core.request(command);
  if (result.ok && result.value?.preferences?.desktop) {
    refreshImportedFiles = result.value.preferences.desktop.refreshImportedFiles !== false;
  }
  return result;
}

function settingsArchiveName(file) {
  return path.basename(file).replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 255);
}

bridge('settings-read', () => requestSettings({ kind: 'settingsRead' }));

async function projectLocation() {
  let folder = null;
  try {
    const saved = JSON.parse(await readFile(projectLocationFile, 'utf8')).folder;
    if (typeof saved === 'string' && path.isAbsolute(saved)) folder = saved;
  } catch {}
  const available = folder === null || (await stat(folder).catch(() => null))?.isDirectory() === true;
  return { folder, available };
}

async function saveProjectLocation(folder) {
  const staged = projectLocationFile + '-' + randomUUID() + '.tmp';
  try {
    await writeFile(staged, JSON.stringify({ folder }) + '\n', { flag: 'wx' });
    await rename(staged, projectLocationFile);
    return { ok: true, value: { folder, available: true } };
  } catch {
    return projectError('SETTINGS_UNAVAILABLE', 'Could not save the default project folder.');
  } finally {
    await unlink(staged).catch(() => {});
  }
}

bridge('project-location-read', async () => ({ ok: true, value: await projectLocation() }), { needsCore: false });
bridge('project-location-change', async reset => {
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for the current operation to finish.');
  if (typeof reset !== 'boolean') return projectError('INVALID_INPUT', 'Choose or reset the default project folder.');
  choosingDirectory = true;
  try {
    if (reset) return await saveProjectLocation(null);
    const { folder, available } = await projectLocation();
    const choice = await dialog.showOpenDialog(window, {
      title: 'Choose the default project folder', buttonLabel: 'Choose',
      defaultPath: available && folder ? folder : app.getPath('documents'), properties: ['openDirectory'],
    });
    if (choice.canceled) return { ok: true, value: null };
    const selected = choice.filePaths[0];
    if (!selected || !path.isAbsolute(selected) || !(await stat(selected).catch(() => null))?.isDirectory() ||
      await draftProjects.includesParent(selected)) {
      return projectError('INVALID_INPUT', 'Choose an available folder outside the unsaved projects folder.');
    }
    return await saveProjectLocation(selected);
  } finally {
    choosingDirectory = false;
  }
}, { needsCore: false });

function hardwareSettings() {
  return { enabled: hardwareAcceleration, restartRequired: hardwareAcceleration !== startupHardwareAcceleration };
}
bridge('hardware-acceleration-read', () => ({ ok: true, value: hardwareSettings() }), { needsCore: false });
bridge('hardware-acceleration-save', enabled => {
  if (typeof enabled !== 'boolean') return projectError('INVALID_INPUT', 'Choose a valid acceleration setting.');
  const save = hardwareSettingsWrite.then(async () => {
    if (enabled === hardwareAcceleration) return { ok: true, value: hardwareSettings() };
    const reply = await core.request({ kind: 'setHardwareAcceleration', enabled });
    if (!reply.ok) return reply;
    const staged = hardwareSettingsFile + '-' + randomUUID() + '.tmp';
    try {
      await writeFile(staged, JSON.stringify({ enabled }) + '\n', { flag: 'wx' });
      await rename(staged, hardwareSettingsFile);
    } catch {
      await core.request({ kind: 'setHardwareAcceleration', enabled: hardwareAcceleration }).catch(() => {});
      return projectError('SETTINGS_UNAVAILABLE', 'Could not save the hardware acceleration preference.');
    } finally {
      await unlink(staged).catch(() => {});
    }
    hardwareAcceleration = enabled;
    process.env.FORGE_PIPELINE_GPU = enabled ? '1' : '0';
    return { ok: true, value: hardwareSettings() };
  });
  hardwareSettingsWrite = save.then(() => {}, () => {});
  return save;
});
const desktopSettingValidators = new Map(Object.entries({
  refreshImportedFiles: value => typeof value === 'boolean',
  startup: value => ['home', 'lastProject'].includes(value),
  gridStep: value => [8, 16, 24, 32, 48, 64].includes(value),
  minimap: value => typeof value === 'boolean',
  resourceIndicators: value => typeof value === 'boolean',
  previewQuality: value => ['fast', 'balanced', 'detail'].includes(value),
  playbackVolume: value => Number.isInteger(value) && value >= 0 && value <= 100,
  loopMedia: value => typeof value === 'boolean',
}));
bridge('settings-save', async input => {
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for the current operation to finish.');
  const patch = input?.preferences ?? { snapToGrid: input?.snapToGrid };
  const valid = patch && typeof patch === 'object' && !Array.isArray(patch) && Object.entries(patch).every(([key, value]) => {
    if (key === 'snapToGrid') return typeof value === 'boolean';
    return key === 'desktop' && value && typeof value === 'object' && !Array.isArray(value) &&
      Object.entries(value).every(([option, setting]) => desktopSettingValidators.get(option)?.(setting));
  });
  const baseRevision = input?.baseRevision;
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 0 || !valid) {
    return projectError('INVALID_INPUT', 'Choose a valid setting and revision.');
  }
  const current = await requestSettings({ kind: 'settingsRead' });
  if (!current.ok) return current;
  if (current.value.revision !== baseRevision) return projectError('SETTINGS_CHANGED', 'The settings changed. Refresh them before trying again.');
  const preferences = current.value.preferences;
  return requestSettings({
    kind: 'settingsSave', baseRevision, preferences: { snapToGrid: patch.snapToGrid ?? preferences.snapToGrid,
      desktop: { ...preferences.desktop, ...patch.desktop } },
  });
});
bridge('settings-backup-export', async () => {
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for the current operation to finish.');
  choosingDirectory = true;
  try {
    const state = await requestSettings({ kind: 'settingsRead' });
    if (!state.ok) return state;
    const stamp = new Date().toISOString().replaceAll(':', '-');
    const selected = await dialog.showSaveDialog(window, {
      title: 'Export Forge settings', defaultPath: 'Forge-settings-' + stamp + '.zip',
      filters: [{ name: 'Forge backup', extensions: ['zip'] }],
    });
    if (selected.canceled) return { ok: true, value: null };
    const result = await requestSettings({
      kind: 'settingsBackupExport', destination: selected.filePath, baseRevision: state.value.revision,
    });
    if (!result.ok) return result;
    return { ok: true, value: { name: settingsArchiveName(selected.filePath) } };
  } finally {
    choosingDirectory = false;
  }
});
bridge('settings-backup-inspect', async () => {
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for the current operation to finish.');
  choosingDirectory = true;
  inspectedSettingsBackup = undefined;
  try {
    const selected = await dialog.showOpenDialog(window, {
      title: 'Inspect a Forge settings backup', properties: ['openFile'],
      filters: [{ name: 'Forge backup', extensions: ['zip'] }],
    });
    if (selected.canceled) return { ok: true, value: null };
    const archive = selected.filePaths[0];
    const inspected = await core.request({ kind: 'settingsBackupInspect', path: archive });
    if (!inspected.ok) return inspected;
    const state = await requestSettings({ kind: 'settingsRead' });
    if (!state.ok) return state;
    const token = randomUUID();
    const { archiveSha256, ...info } = inspected.value;
    inspectedSettingsBackup = { token, archive, archiveSha256, baseRevision: state.value.revision };
    return { ok: true, value: { token, info: { ...info, name: settingsArchiveName(archive) } } };
  } finally {
    choosingDirectory = false;
  }
});
bridge('settings-backup-restore', async token => {
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for the current operation to finish.');
  const selected = inspectedSettingsBackup;
  if (!selected || selected.token !== token) return projectError('BACKUP_SELECTION', 'Inspect the settings archive before restoring.');
  choosingDirectory = true;
  try {
    const answer = await dialog.showMessageBox(window, {
      type: 'question', message: 'Restore Forge settings?',
      detail: 'This replaces the saved application preferences in this profile.',
      buttons: ['Cancel', 'Restore settings'], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (answer.response !== 1) return { ok: true, value: null };
    inspectedSettingsBackup = undefined;
    return await requestSettings({
      kind: 'settingsBackupRestore', path: selected.archive, archiveSha256: selected.archiveSha256,
      baseRevision: selected.baseRevision,
    });
  } finally {
    choosingDirectory = false;
  }
});

async function remember(space, directory, result) {
  if (space.projectId === openedProjectId && directory === openedDirectory) {
    const targets = new Set(space.nodes.filter(node => node.content.typeId === 'forge.metadata').map(node => node.id));
    metadataAutoScan.prune(space.projectId, targets);
    try { observeWorkspace(space, directory); } catch {
      void diagnostics.aiActivity({ projectId: space.projectId, operation: 'aiStorage', outcome: 'error' });
    }
  }
  if (draftProjects.contains(directory)) return result;
  try {
    await recentProjects.record(space, directory);
  } catch {
    return { ...result, warning: 'The project was saved, but the recent project list could not be updated.' };
  }
  return result;
}

function stopDirectoryWatch() {
  clearTimeout(directoryWatchTimer);
  directoryWatchTimer = undefined;
  directoryWatcher?.close();
  directoryWatcher = undefined;
}

function watchProjectDirectory(directory, projectId) {
  stopDirectoryWatch();
  if (process.platform !== 'win32') return;
  try {
    const watcher = watch(directory, { recursive: true, persistent: false }, (_event, filename) => {
      if (directoryWatcher !== watcher || directoryWatchTimer) return;
      const first = filename?.split(/[\\/]/, 1)[0].toLowerCase();
      if (first === '.forge' || first === 'assets' || first === '.archive') return;
      directoryWatchTimer = setTimeout(() => {
        directoryWatchTimer = undefined;
        if (openedProjectId === projectId && window && !window.isDestroyed()) {
          window.webContents.send('forge:project:directory-changed', projectId);
        }
      }, 120);
    });
    directoryWatcher = watcher;
    watcher.on('error', () => { if (directoryWatcher === watcher) stopDirectoryWatch(); });
  } catch { /* Visible Directory views still perform periodic metadata reads. */ }
}

async function openDirectory({ kind, directory, title, expectedProjectId }) {
  await liveEditors.flushDrafts();
  const result = kind === 'createIn' ? await core.request({ kind, parent: directory, title })
    : openedDirectory === directory ? await core.request({ kind: 'view' })
    : await core.request({ kind, directory, expectedProjectId: expectedProjectId ?? null });
  if (!result.ok) return result;
  if (kind === 'createIn') directory = path.join(directory, title);
  return adoptDirectory(result, directory, expectedProjectId);
}

async function adoptDirectory(result, directory, expectedProjectId) {
  const { space } = result.value;
  if (expectedProjectId && expectedProjectId !== space.projectId) {
    return projectError('PROJECT_CHANGED', 'This folder now belongs to a different project. Use Open project to choose its location.');
  }
  if (openedProjectId !== space.projectId || openedDirectory !== directory) {
    closeProjectSites();
    await liveEditors.clear();
  }
  if (openedDirectory !== directory || openedProjectId !== space.projectId) clearWorkflowLiteralPreview();
  openedDirectory = directory;
  openedProjectId = space.projectId;
  agents.bind(openedProjectId);
  workflow.observe(space.projectId, space, result.value.resolvedLinks);
  projectResources.bind(space.projectId, directory);
  watchProjectDirectory(directory, space.projectId);
  authorizedProjects.set(space.projectId, directory);
  intelligent.clear();
  transcription.clear();
  metadataAutoScan.clear();
  metadataIntelligence.clear();
  pendingDrops.clear();
  await assetOpen.clearPreviews();
  const temporary = draftProjects.contains(directory);
  importedFiles.start(space.projectId, directory, temporary);
  return remember(space, directory, {
    ...result, value: { ...result.value, folderName: path.basename(directory), temporary, signalSchedules: workflow.signalSchedules() },
  });
}

async function pickDirectory(kind, title) {
  if (kind === 'createIn' && (typeof title !== 'string' || !title.trim() || title.length > 480)) {
    return { ok: false, error: { code: 'INVALID_INPUT', message: 'Enter a project title.' } };
  }
  if (choosingDirectory || activeImport || activeAnalysis) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  choosingDirectory = true;
  try {
    const choice = await dialog.showOpenDialog(window, {
      title: kind === 'createIn' ? 'Choose where to create the project folder' : 'Open a Forge project folder',
      properties: ['openDirectory'],
    });
    if (choice.canceled) return { ok: true, value: null };
    return await openDirectory({ kind, directory: choice.filePaths[0], title: kind === 'createIn' ? title.trim() : undefined });
  } finally {
    choosingDirectory = false;
  }
}

bridge('create', title => pickDirectory('createIn', title));
bridge('create-draft', async () => {
  if (choosingDirectory || activeImport || activeAnalysis) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  choosingDirectory = true;
  try {
    const occupied = Array.from(authorizedProjects.values(), directory => path.basename(directory));
    const title = await draftProjects.nextTitle(occupied);
    return await openDirectory({ kind: 'createIn', directory: draftProjects.directory, title });
  } finally {
    choosingDirectory = false;
  }
});
async function recoverableDrafts() {
  const [drafts, recent] = await Promise.all([draftProjects.entries(), recentProjects.registeredIds()]);
  const saved = new Set(recent);
  return drafts.filter(item => !saved.has(item.id));
}
bridge('drafts', async () => ({ ok: true, value: (await recoverableDrafts()).map(({ id, title, openedAt }) => ({ id, title, openedAt })) }), { needsCore: false });
bridge('open-draft', async id => {
  if (choosingDirectory || activeImport || activeAnalysis) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  choosingDirectory = true;
  try {
    const draft = (await recoverableDrafts()).find(item => item.id === id);
    if (!draft) return projectError('PROJECT_UNAVAILABLE', 'The unsaved project is no longer available.');
    return await openDirectory({ kind: 'open', directory: draft.directory, expectedProjectId: id });
  } finally {
    choosingDirectory = false;
  }
});
bridge('discard-draft', async id => {
  if (choosingDirectory || activeImport || activeAnalysis) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  const directory = authorizedProjects.get(id);
  if (!draftProjects.contains(directory)) return projectError('INVALID_INPUT', 'Choose an unsaved project.');
  choosingDirectory = true;
  try {
    if (openedProjectId === id) {
      const result = await closeProject();
      if (!result.ok) return result;
    }
    let warning;
    try {
      await draftProjects.discard(directory, id);
    } catch {
      warning = 'Some temporary project files could not be removed.';
    }
    documentEdits.forgetProject(id);
    authorizedProjects.delete(id);
    return { ok: true, value: null, warning };
  } finally {
    choosingDirectory = false;
  }
});
bridge('open', () => pickDirectory('open'));
bridge('recent', async withPreview => ({ ok: true, value: await recentProjects.list(withPreview === true) }), { needsCore: false });
bridge('recent-measure', async input => {
  if (openedProjectId !== input?.projectId || !openedDirectory || draftProjects.contains(openedDirectory)) return { ok: true, value: false };
  const boxes = input.boxes;
  if (!Array.isArray(boxes) || boxes.length > 25_000 || boxes.some(box => !box || typeof box.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(box.id) ||
    ![box.x, box.y].every(Number.isFinite) || ![box.width, box.height].every(value => Number.isFinite(value) && value > 0 && value <= 100_000))) {
    return projectError('INVALID_INPUT', 'Invalid project preview geometry.');
  }
  await recentProjects.measure(openedProjectId, openedDirectory, boxes);
  return { ok: true, value: true };
}, { needsCore: false, observe: false });
bridge('open-in-background', async input => {
  const draft = input?.draft === true;
  const entry = draft ? (await recoverableDrafts()).find(item => item.id === input.id)
    : await recentProjects.entry(input?.id);
  if (!entry || !await inspectRecentProject(entry)) {
    return projectError('PROJECT_UNAVAILABLE', 'The project folder is unavailable. Use Open project to find it.');
  }
  authorizedProjects.set(entry.id, entry.directory);
  return { ok: true, value: { id: entry.id, title: entry.title, folderName: path.basename(entry.directory), temporary: draft } };
}, { needsCore: false });
bridge('open-recent', async id => {
  if (choosingDirectory || activeImport || activeAnalysis) return projectError('PROJECT_BUSY', 'A project operation is already in progress.');
  choosingDirectory = true;
  try {
    const entry = await recentProjects.entry(id);
    if (!entry) return projectError('PROJECT_NOT_RECENT', 'Choose the project folder using Open project.');
    const result = await inspectRecentProject(entry)
      ? await openDirectory({ kind: 'open', directory: entry.directory, expectedProjectId: id })
      : projectError('PROJECT_CHANGED', 'The project folder changed.');
    if (!result.ok && ['PROJECT_IO_ERROR', 'INVALID_INPUT', 'PROJECT_CHANGED', 'PROJECT_CORRUPT', 'SCHEMA_UNSUPPORTED'].includes(result.error.code)) {
      return projectError('PROJECT_UNAVAILABLE', 'The saved folder is unavailable or belongs to a different project. Choose its current location using Open project.');
    }
    return result;
  } finally {
    choosingDirectory = false;
  }
});

async function safeDeletionDirectory(entry) {
  const directory = await realpath(entry.directory);
  const known = await recentProjects.otherDirectories(entry.id);
  const protectedPaths = [app.getPath('home'), app.getPath('userData'), process.execPath, root,
    ...(installation ? [installation] : [])];
  const otherProjects = [...known, ...[...authorizedProjects].filter(([id]) => id !== entry.id).map(([, folder]) => folder)];
  const normalize = paths => Promise.all(paths.map(folder => realpath(folder).catch(() => path.resolve(folder))));
  const [protectedFolders, otherFolders] = await Promise.all([normalize(protectedPaths), normalize(otherProjects)]);
  const within = (folder, includingRoot) => {
    const relative = path.relative(directory, folder);
    return relative ? !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep) : includingRoot;
  };
  if (directory === path.parse(directory).root || protectedFolders.some(folder => within(folder, true)) ||
    otherFolders.some(folder => within(folder, false))) return undefined;
  return directory;
}

async function projectHistoryReply(reply, directory, event, label, activatedBy) {
  if (!reply.ok) return reply;
  if (directory) {
    try {
      await writeProjectHistory(directory, { event, label, reason: 'Manual', result: 'Success', activatedBy, pulse: reply.correlationId });
      return reply;
    } catch { /* The project action has already completed. */ }
  }
  const warning = 'Forge could not write this action to the project history.';
  return { ...reply, warning: reply.warning ? reply.warning + ' ' + warning : warning };
}

bridge('remove-recent', async input => {
  const { id, mode } = input ?? {};
  if (mode !== 'forget' && mode !== 'delete') return projectError('INVALID_INPUT', 'Choose a project removal action.');
  if (choosingDirectory || activeImport || activeAnalysis || !workflow.pause()) {
    return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  }
  choosingDirectory = true;
  try {
    const entry = await recentProjects.entry(id);
    if (!entry) return projectError('PROJECT_NOT_RECENT', 'This project is no longer in the recent list.');
    const erase = mode === 'delete';
    const active = openedProjectId === id;
    const identity = await inspectRecentProject(entry);
    let directory;
    if (erase) {
      if (!identity) return projectError('PROJECT_UNAVAILABLE', 'The project folder is unavailable or belongs to a different project.');
      directory = await safeDeletionDirectory(entry).catch(() => undefined);
      if (!directory) return projectError('INVALID_INPUT', 'This folder contains Forge or another registered project.');
    }
    if ((erase || active) && !existsSync(coreExecutable)) return projectError('CORE_UNAVAILABLE', 'Forge Core is unavailable.');
    const confirm = erase ? 'Delete permanently' : 'Remove from recent projects';
    const answer = await dialog.showMessageBox(window, {
      type: erase ? 'warning' : 'question', title: confirm,
      message: erase ? `Permanently delete “${entry.title}”?` : `Remove “${entry.title}” from recent projects?`,
      detail: erase ? `This erases the entire project folder, including its files and history. This action cannot be undone.\n\n${directory}`
        : 'The project folder stays on disk. You can add it again using Open project.',
      buttons: ['Cancel', confirm], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (answer.response !== 1) return { ok: true, value: null };
    if (erase && (identity !== await inspectRecentProject(entry) || directory !== await safeDeletionDirectory(entry).catch(() => undefined))) {
      return projectError('PROJECT_CHANGED', 'The project folder changed while you were confirming deletion.');
    }
    if (active) {
      const closed = await closeProject();
      if (!closed.ok) return closed;
    }
    async function recoverActive(error) {
      if (!active) return error;
      const restored = await openDirectory({ kind: 'open', directory: entry.directory, expectedProjectId: id }).catch(() => undefined);
      return restored?.ok ? error : { ok: true, value: { removed: false, closed: true }, warning: error.error.message };
    }
    let warning;
    if (erase) {
      core ??= new CoreClient(coreExecutable);
      const result = await core.request({ kind: 'deleteProject', directory, expectedProjectId: id }).catch(() =>
        projectError('PROJECT_IO_ERROR', 'Could not confirm that the project folder was deleted.'));
      if (!result.ok) return await recoverActive(result);
      if (result.value) warning = `Some files could not be erased. The remaining files are at ${result.value}`;
    }
    try {
      await recentProjects.forget(entry);
    } catch {
      if (!erase) return await recoverActive(projectError('PROJECT_IO_ERROR', 'Could not update the recent projects list.'));
      warning ??= 'Forge could not update its recent projects list. The unavailable folder will be hidden.';
    }
    authorizedProjects.delete(id);
    const reply = { ok: true, value: { removed: true, closed: active }, warning };
    if (erase) return reply;
    const historyDirectory = identity && identity === await inspectRecentProject(entry) ? entry.directory : undefined;
    return await projectHistoryReply(reply, historyDirectory, 'remove-from-recent', 'Remove from recent projects');
  } finally {
    choosingDirectory = false;
    workflow.resume();
  }
}, { needsCore: false });
bridge('activate', async id => {
  if (choosingDirectory || activeImport || activeAnalysis) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  const directory = authorizedProjects.get(id);
  if (!directory) return projectError('PROJECT_UNAVAILABLE', 'Open the project folder again.');
  choosingDirectory = true;
  try {
    return await openDirectory({ kind: 'open', directory, expectedProjectId: id });
  } finally {
    choosingDirectory = false;
  }
});

bridge('save-as', async input => {
  if (choosingDirectory || activeImport || activeAnalysis) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  if (!openedProjectId || input?.projectId !== openedProjectId || !Number.isSafeInteger(input.baseRevision)) {
    return projectError('PROJECT_CHANGED', 'Open the project again before saving.');
  }
  choosingDirectory = true;
  try {
    await liveEditors.flushDrafts();
    const draft = openedDirectory;
    if (!draftProjects.contains(draft)) {
      const saved = await core.request({ kind: 'apply', request: {
        operationId: randomUUID(), baseRevision: input.baseRevision, change: { kind: 'saveVersion' },
      } });
      return saved.ok ? core.request({ kind: 'view' }) : saved;
    }
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title || title.length > 480 || path.basename(title) !== title) {
      return projectError('INVALID_INPUT', 'Enter a valid project name.');
    }
    const { folder, available } = await projectLocation();
    const choice = await dialog.showOpenDialog(window, {
      title: 'Choose where to save the project folder', buttonLabel: 'Save here', properties: ['openDirectory'],
      defaultPath: available && folder ? folder : app.getPath('documents'),
    });
    if (choice.canceled || choice.filePaths.length !== 1) return { ok: true, value: null };
    const [parent] = choice.filePaths;
    if (await draftProjects.includesParent(parent)) {
      return projectError('INVALID_INPUT', 'Choose a location outside the unsaved projects folder.');
    }
    const id = openedProjectId;
    const published = await core.request({ kind: 'publishDraft', parent, title, baseRevision: input.baseRevision });
    if (!published.ok) return published;
    let bindingWarning;
    try {
      const nodes = published.value.space.nodes.filter(node => node.content.typeId === 'forge.git');
      if (nodes.length) {
        for (const node of nodes) {
          const directory = await readProjectGitBinding(id, node.id);
          if (!directory) continue;
          const binding = await gitBindings.candidate(directory);
          if (binding) await gitBindings.save(id, node.id, binding);
        }
      }
    } catch {
      bindingWarning = 'The project was saved. Some Git bindings need to be selected again.';
    }
    const result = await adoptDirectory(published, path.join(parent, title), id);
    try {
      await draftProjects.discard(draft, id, true);
    } catch {
      return { ...result, warning: result.warning ?? 'The project was saved. The local draft could not be cleared.' };
    }
    return bindingWarning ? { ...result, warning: result.warning ?? bindingWarning } : result;
  } finally {
    choosingDirectory = false;
  }
});

async function agentPath(input, tool, file, purpose, output = false) {
  if (!agents.authorized(input.agentRequestId, tool) || typeof file !== 'string' ||
      !/^[a-z]:[\\/]/i.test(file) || /[\x00-\x1f]/.test(file) || file.slice(2).includes(':')) {
    throw new Error('Choose an absolute local path.');
  }
  const folder = await realpath(output ? path.dirname(file) : file);
  if (!/^[a-z]:[\\/]/i.test(folder)) throw new Error('Choose a local path.');
  const target = output ? path.join(folder, path.basename(file)) : folder;
  if (output && existsSync(target)) throw new Error('Choose a new filename.');
  const { response } = await dialog.showMessageBox(window, {
    type: 'question', title: 'Forge · Agent files', message: purpose + '?',
    detail: agents.client(input.agentRequestId) + '\n' + target,
    buttons: ['Cancel', 'Allow'], defaultId: 0, cancelId: 0,
  });
  return { canceled: response !== 1 || !agents.authorized(input.agentRequestId, tool), filePath: target, filePaths: [target] };
}

const mergeablePlains = new Set(['forge.checklist', 'forge.dataset', 'forge.scheme', 'forge.site']);

bridge('merge', async input => {
  if (choosingDirectory || activeImport || activeAnalysis) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  if (!openedProjectId || input?.projectId !== openedProjectId || !Number.isSafeInteger(input.baseRevision)) {
    return projectError('PROJECT_CHANGED', 'Open the destination project before merging.');
  }
  choosingDirectory = true;
  let source;
  try {
    const choice = input.agentRequestId ? await agentPath(input, 'merge_project', input.directory, 'Merge this project')
      : await dialog.showOpenDialog(window, {
      title: 'Choose a Forge project to merge into the current project', properties: ['openDirectory'],
    });
    if (choice.canceled) return { ok: true, value: null };
    if (path.relative(openedDirectory, choice.filePaths[0]) === '') {
      return projectError('INVALID_INPUT', 'Choose a different Forge project.');
    }
    const current = await core.request({ kind: 'view' });
    if (!current.ok) return current;
    source = new CoreClient(coreExecutable);
    const opened = await source.request({ kind: 'open', directory: choice.filePaths[0] });
    if (!opened.ok) return opened;
    const space = opened.value.space;
    if (space.projectId === openedProjectId) return projectError('INVALID_INPUT', 'Choose a different Forge project.');
    if (!space.nodes.length && !space.groups?.length) return projectError('INVALID_INPUT', 'The selected project has no objects to merge.');
    if (space.nodes.some(({ content }) => content.kind !== 'note' &&
      (content.kind !== 'portal' || !mergeablePlains.has(content.typeId) || content.schemaVersion !== 1))) {
      return projectError('MERGE_UNSUPPORTED', 'Merge supports projects containing notes, checklists, datasets, schemes and Web references. The selected project contains files or other objects that cannot be transferred safely.');
    }
    const anchorY = space => [...space.nodes.map(node => node.position.y),
      ...(space.groups ?? []).flatMap(group => group.frame ? [group.frame.position.y] : [])];
    const currentY = anchorY(current.value.space);
    const offset = currentY.length ? Math.max(...currentY) + 220 - Math.min(...anchorY(space)) : 0;
    const offsetPosition = position => ({ x: position.x, y: position.y + offset });
    const applied = await core.request({ kind: 'apply', request: {
      operationId: randomUUID(), baseRevision: input.baseRevision,
      change: { kind: 'paste', links: space.links ?? [],
        groups: (space.groups ?? []).map(group => group.frame ? { ...group,
          frame: { ...group.frame, position: offsetPosition(group.frame.position) } } : group),
        nodes: space.nodes.map(node => ({ ...node, position: offsetPosition(node.position) })) },
    } });
    if (!applied.ok) return applied;
    const result = await core.request({ kind: 'view' });
    return result.ok && draftProjects.contains(openedDirectory)
      ? { ...result, value: { ...result.value, temporary: true } } : result;
  } finally {
    source?.close();
    choosingDirectory = false;
  }
});

bridge('window-action', async action => {
  if (action === 'minimize') window.minimize();
  else if (action === 'maximize') {
    if (window.isMaximized()) window.unmaximize(); else window.maximize();
  } else if (action === 'fullscreen') window.setFullScreen(!window.isFullScreen());
  else if (action === 'close') {
    if (tray && !tray.isDestroyed()) window.hide(); else window.close();
  }
  else if (action === 'quit') {
    if (choosingDirectory || activeImport || activeAnalysis || restartingForUpdate) {
      return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
    }
    setImmediate(() => app.quit());
  } else return projectError('INVALID_INPUT', 'Unknown window command.');
  return { ok: true, value: null };
}, { needsCore: false });

let fullscreenForGalleryImage = false;
function restoreGalleryWindow() {
  if (!fullscreenForGalleryImage) return;
  fullscreenForGalleryImage = false;
  if (window && !window.isDestroyed()) window.setFullScreen(false);
}

bridge('gallery-image-fullscreen', active => {
  if (typeof active !== 'boolean') return projectError('INVALID_INPUT', 'Choose whether to show the Gallery image full screen.');
  if (process.platform === 'win32') {
    if (!active) restoreGalleryWindow();
    else if (!window.isFullScreen()) {
      fullscreenForGalleryImage = true;
      window.setFullScreen(true);
    }
  }
  return { ok: true, value: null };
}, { needsCore: false });

async function closeProject() {
  await closeWorkspace();
  await liveEditors.flushDrafts();
  const result = await core.request({ kind: 'close' });
  if (result.ok) {
    void modelPreview.clear();
    void clearAudioScopeCopies().catch(() => {});
    closeProjectSites();
    stopDirectoryWatch();
    importedFiles.stop();
    await liveEditors.clear();
    projectResources.clear();
    clearWorkflowLiteralPreview();
    openedDirectory = undefined;
    openedProjectId = undefined;
    agents.bind(undefined);
    workflow.observe(undefined, undefined);
    intelligent.clear();
        transcription.clear();
    metadataAutoScan.clear();
    metadataIntelligence.clear();
    pendingDrops.clear();
    await Promise.all([assetOpen.clearPreviews(), htmlPreviews.clear()]);
  }
  return result;
}
bridge('close', async () => {
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for project selection to finish.');
  return closeProject();
});
workflow.aiWorkspace = projectId => aiWorkspace?.projectId === projectId ? aiWorkspace : undefined;
let installingAI = false;
async function installAI(input) {
  if (installingAI || aiConnections.engine || aiWorkspace?.compute.state().tasks.length) throw Error('Wait for local work and stop the managed engine before changing components.');
  const flags = ['Atomic', 'Mind', 'Google'].filter(name => input.components?.includes(name));
  const choice = await dialog.showMessageBox(window, { type: 'question', message: 'Set up local AI components?',
    detail: ['Download Python packages and model weights to ' + aiRuntime, ...flags, 'This can take several minutes. Existing projects are not sent.'].join('\n'),
    buttons: ['Cancel', 'Install'], defaultId: 0, cancelId: 0 });
  if (choice.response !== 1 || installingAI) return { ...await aiConnections.status(), canceled: true };
  installingAI = true;
  try {
    aiWorkspace?.worker.release();
    aiWorkspace?.encoder.release();
    aiMeters.release();
    const script = path.join(root, 'scripts', 'setup-ai.ps1');
    await new Promise((resolve, reject) => {
      const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      runSetup(powershell, ['-NoProfile', '-NonInteractive', '-File', script, '-Runtime', aiRuntime, ...flags.map(name => '-' + name)],
        { cwd: root, windowsHide: true, timeout: 3600000, maxBuffer: 4 * 1024 * 1024 },
        (error, out, err) => error ? reject(Error('Setup failed. ' + (err || out || error.message).slice(-360))) : resolve());
    });
    return aiConnections.status();
  } finally { installingAI = false; }
}
async function aiCommand(input, drop = false) {
  try {
    if (input?.op === 'connections' && !drop) {
      if (!input.action) return { ok: true, value: await aiConnections.status() };
      const operation = connectionActions.get(input.action);
      if (!operation) throw Error('Unknown connection action.');
      const started = Date.now();
      let outcome = 'error';
      try {
        const value = input.action === 'install' ? await installAI(input) : await aiConnections.change(input);
        const check = ['probe', 'login', 'start'].includes(input.action);
        const connected = value.clients.find(c => c.id === input.client)?.models.length;
        outcome = value.canceled ? 'canceled' : check && !connected ? 'error' : 'success';
        return { ok: true, value };
      } catch (error) {
        outcome = failureOutcome(error);
        throw error;
      } finally {
        await diagnostics.aiActivity({ operation, outcome, duration: Date.now() - started });
      }
    }
    const active = currentAsset(input);
    if (!active.ok) return active;
    if (!aiWorkspace) {
      const reply = await coreRequestWhenAvailable(input, { kind: 'view', renderEditorOutputs: false });
      if (!reply.ok) return reply;
      observeWorkspace(reply.value.space, openedDirectory);
    }
    if (!aiWorkspace || aiWorkspace.projectId !== input.projectId || (!drop && input.op === 'drop')) throw Error('Workspace unavailable.');
    if (!drop && ['agentInspect', 'agentConfigure'].includes(input.op)) {
      const tool = input.op === 'agentInspect' ? 'inspect_node' : 'configure_ai';
      const authorized = () => openedProjectId === input.projectId && agents.authorized(input.agentRequestId, tool);
      if (!authorized()) return projectError('FORBIDDEN', 'Agent access ended.');
      const value = await aiWorkspace.track(aiWorkspace.agentCommand(input, authorized, agents.client(input.agentRequestId)));
      return { ok: true, value };
    }
    const value = await aiWorkspace.track(aiWorkspace.handle(drop ? { ...input, op: 'drop' } : input));
    return { ok: true, value };
  } catch (error) { return projectError('AI_WORKSPACE', String(error.message).slice(0, 600)); }
}
bridge('ai', input => aiCommand(input), { needsCore: false, observe: false });
bridge('ai-drop', input => aiCommand(input, true), { observe: false });
bridge('resources', async input => {
  const projectId = input?.projectId;
  if (!projectId || projectId !== openedProjectId || choosingDirectory) {
    return projectError('PROJECT_CHANGED', 'Project resources are unavailable.');
  }
  const contents = window?.webContents;
  const renderer = contents && !contents.isDestroyed() ? contents.getOSProcessId() : undefined;
  const pids = [core?.pid, pipelinePreviewCore?.pid, renderer, mediaDecoderPid(projectId), ...Array.from(siteBrowsers.values()).flatMap(browser => browser.resourcePids())];
  const value = await projectResources.read(projectId, pids);
  return value ? { ok: true, value } : projectError('PROJECT_CHANGED', 'Project resources are unavailable.');
}, { needsCore: false, observe: false });
bridge('view', async options => {
  const result = await core.request({ kind: 'view', renderEditorOutputs: options?.renderEditorOutputs !== false });
  return result.ok && draftProjects.contains(openedDirectory)
    ? { ...result, value: { ...result.value, temporary: true } } : result;
});
bridge('archive', async input => {
  if (choosingDirectory || activeImport || activeAnalysis) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  if (!openedProjectId || input?.projectId !== openedProjectId || !Number.isSafeInteger(input.baseRevision)) {
    return projectError('PROJECT_CHANGED', 'Open the project again before archiving it.');
  }
  if (input.agentRequestId && !agents.authorized(input.agentRequestId, 'archive_project')) return projectError('FORBIDDEN', 'Agent access ended.');
  if (!workflow.pause()) return projectError('PROJECT_BUSY', 'Wait for the current workflow to finish.');
  const directory = openedDirectory;
  choosingDirectory = true;
  try {
    if (aiWorkspace?.compute.state().tasks.length) return projectError('PROJECT_BUSY', 'Finish or stop research jobs before archiving.');
    if (aiWorkspace) {
      const usage = await aiWorkspace.storage();
      const allow = await dialog.showMessageBox(window, { type: 'question', message: 'Include this project’s research data?',
        detail: 'The project ZIP includes all research sources, indexes, findings and chats. ' +
          ((usage.database + usage.objects) / 1048576).toFixed(1) + ' MiB before compression. Account credentials and model files remain in the profile.',
        buttons: ['Cancel archive', 'Create archive'], cancelId: 0, defaultId: 0 });
      if (allow.response !== 1) return projectError('CANCELLED', 'Archive cancelled.');
    }
    const result = await core.request({ kind: 'archiveProject', baseRevision: input.baseRevision });
    return await projectHistoryReply(result, directory, 'create-project-archive', 'Create project archive',
      input.agentRequestId ? 'Agent (' + agents.client(input.agentRequestId) + ')' : 'User');
  } finally {
    choosingDirectory = false;
    workflow.resume();
  }
});
async function restoreProjectArchive(documentation, input) {
  if (choosingDirectory || activeImport || activeAnalysis || !workflow.pause()) {
    return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  }
  choosingDirectory = true;
  try {
    const selected = input?.agentRequestId ? await agentPath(input, 'restore_project', input.archive, 'Restore this archive')
      : await dialog.showOpenDialog(window, {
      title: documentation ? 'Open a Documentation revision' : 'Open a Forge project archive', properties: ['openFile'],
      defaultPath: openedDirectory && path.join(openedDirectory, documentation ? '.docs/archive' : '.archive'),
      filters: [{ name: documentation ? 'Documentation revision' : 'Forge project archive', extensions: ['zip'] }],
    });
    if (selected.canceled) return { ok: true, value: null };
    const archive = selected.filePaths[0];
    const archiveParent = path.dirname(archive);
    let source;
    if (documentation) {
      const inspected = await core.request({ kind: 'inspectDocumentation', path: archive });
      if (!inspected.ok) return inspected;
      const sourceId = inspected.value;
      const trustedRoot = authorizedProjects.get(sourceId) ?? (await recentProjects.entry(sourceId))?.directory;
      const origins = await importedFiles.snapshotOrigins(sourceId, trustedRoot);
      let allowSavedPaths = false;
      if (!trustedRoot && !Object.keys(origins).length) {
        const choice = await dialog.showMessageBox(window, {
          type: 'question', title: 'Restore Documentation revision', message: 'Check the original file locations saved in this revision?',
          detail: 'Use saved paths only for a project you recognize. Forge checks file contents before reconnecting them.',
          buttons: ['Check saved paths', 'Skip'], defaultId: 1, cancelId: 1,
        });
        allowSavedPaths = choice.response === 0;
      }
      source = { sourceId, trustedRoot, origins, allowSavedPaths };
    }
    const choice = input?.agentRequestId ? await agentPath(input, 'restore_project', input.parent, 'Create the restored project here')
      : await dialog.showOpenDialog(window, {
      title: 'Choose a parent folder for the restored project', properties: ['openDirectory'],
      defaultPath: path.basename(archiveParent).toLowerCase() === '.archive' ? path.dirname(path.dirname(archiveParent)) : archiveParent,
    });
    if (choice.canceled) return { ok: true, value: null };
    const stem = path.basename(archive, path.extname(archive)).replace(/_\d{2}-\d{2}-\d{4}_\d{2}-\d{2}$/, '')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 160).replace(/[\uD800-\uDBFF]$/u, '').trim();
    const folder = (stem || 'Forge') + ' restored ' + randomUUID().slice(0, 8);
    const directory = path.join(choice.filePaths[0], folder);
    const result = await core.request({ kind: documentation ? 'restoreDocumentation' : 'restoreArchive',
      path: archive, destination: directory, ...source });
    if (!result.ok) return result;
    const restored = await adoptDirectory(result, directory);
    return await projectHistoryReply(restored, directory,
      documentation ? 'restore-documentation' : 'restore-project-archive',
      documentation ? 'Restore Documentation revision' : 'Restore project archive',
      input?.agentRequestId ? 'Agent (' + agents.client(input.agentRequestId) + ')' : 'User');
  } finally {
    choosingDirectory = false;
    workflow.resume();
  }
}
bridge('agent-restore', input => restoreProjectArchive(input.documentation === true, input));
bridge('archive-restore', () => restoreProjectArchive(false));
bridge('documentation-restore', () => restoreProjectArchive(true));
bridge('documentation-relink', async input => {
  if (choosingDirectory || activeImport || activeAnalysis || !workflow.pause()) {
    return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  }
  choosingDirectory = true;
  try {
    if (!openedProjectId || input?.projectId !== openedProjectId) return projectError('PROJECT_CHANGED', 'Open the project again.');
    const selected = await dialog.showOpenDialog(window, {
      title: input.folder ? 'Choose a folder to search for missing assets' : 'Locate missing assets',
      properties: input.folder ? ['openDirectory'] : ['openFile', 'multiSelections'],
    });
    if (selected.canceled) return { ok: true, value: null };
    const result = await core.request({ kind: 'relinkDocumentation',
      paths: input.folder ? [] : selected.filePaths, folder: input.folder ? selected.filePaths[0] : undefined });
    if (!result.ok) return result;
    const { count, view } = result.value;
    if (!count) return projectError('ASSET_UNAVAILABLE', 'No selected file matches the saved checksums.');
    workflow.observe(openedProjectId, view.space, view.resolvedLinks);
    return result;
  } finally {
    choosingDirectory = false;
    workflow.resume();
  }
});
bridge('backup-export', async input => {
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  if (!openedProjectId || input?.projectId !== openedProjectId || !Number.isSafeInteger(input.baseRevision)) {
    return projectError('PROJECT_CHANGED', 'Open the project again before exporting it.');
  }
  choosingDirectory = true;
  try {
    const stamp = new Date().toISOString().slice(0, 10);
    const choice = await dialog.showSaveDialog(window, {
      title: 'Export project backup', defaultPath: `Forge-${openedProjectId.slice(0, 8)}-${stamp}.zip`,
      filters: [{ name: 'Forge backup', extensions: ['zip'] }],
    });
    if (choice.canceled) return { ok: true, value: null };
    return await core.request({ kind: 'createBackup', destination: choice.filePath, baseRevision: input.baseRevision });
  } finally {
    choosingDirectory = false;
  }
});
bridge('backup-inspect', async () => {
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  choosingDirectory = true;
  inspectedBackup = undefined;
  try {
    const choice = await dialog.showOpenDialog(window, {
      title: 'Inspect a Forge project backup', properties: ['openFile'],
      filters: [{ name: 'Forge backup', extensions: ['zip'] }],
    });
    if (choice.canceled) return { ok: true, value: null };
    const archive = choice.filePaths[0];
    const result = await core.request({ kind: 'inspectBackup', path: archive });
    if (!result.ok) return result;
    const token = randomUUID();
    inspectedBackup = { token, archive, sha256: result.value.archiveSha256 };
    return { ok: true, value: { token, info: result.value } };
  } finally {
    choosingDirectory = false;
  }
});
bridge('backup-restore', async token => {
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  if (!inspectedBackup || inspectedBackup.token !== token) {
    return projectError('BACKUP_SELECTION', 'Inspect the archive again before restoring it.');
  }
  choosingDirectory = true;
  try {
    const choice = await dialog.showOpenDialog(window, {
      title: 'Choose a parent folder for the restored project', properties: ['openDirectory'],
    });
    if (choice.canceled) return { ok: true, value: null };
    const folder = `Forge restored ${randomUUID().slice(0, 8)}`;
    const directory = path.join(choice.filePaths[0], folder);
    const result = await core.request({
      kind: 'restoreBackup', path: inspectedBackup.archive, archiveSha256: inspectedBackup.sha256, destination: directory,
    });
    if (!result.ok) return result;
    inspectedBackup = undefined;
    return remember(result.value.space, directory, { ok: true, value: { folder, projectId: result.value.space.projectId } });
  } finally {
    choosingDirectory = false;
  }
});
bridge('logs-page', request => diagnostics.page(request), { needsCore: false, observe: false });
bridge('logs-clean', async input => {
  if (input?.action === 'prune') return diagnostics.clean({ action: 'prune' });
  if (input?.action === 'retention' && [7, 14, 30].includes(input.days)) {
    return diagnostics.clean({ action: 'retention', days: input.days });
  }
  if (input?.action !== 'clear') return projectError('INVALID_INPUT', 'Choose a log maintenance action.');
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  choosingDirectory = true;
  try {
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning', title: 'Clear logs', message: 'Clear all local diagnostics?',
      detail: 'This removes the retained events from File → Logs.',
      buttons: ['Cancel', 'Clear logs'], defaultId: 0, cancelId: 0, noLink: true,
    });
    return response === 1 ? diagnostics.clean({ action: 'clear' }) : { ok: true, value: null };
  } finally { choosingDirectory = false; }
}, { needsCore: false, observe: false });
bridge('logs-export', async () => {
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  choosingDirectory = true;
  try {
    const stamp = new Date().toISOString().replaceAll(':', '-');
    const result = await dialog.showSaveDialog(window, {
      title: 'Save Forge diagnostics', defaultPath: 'forge-logs-' + stamp + '.zip',
      filters: [{ name: 'Forge diagnostics', extensions: ['zip'] }],
    });
    if (result.canceled) return { ok: true, value: null };
    const saved = await diagnostics.export(result.filePath, await desktopUpdates.diagnosticContext());
    return saved.ok ? { ok: true, value: true } : saved;
  } finally {
    choosingDirectory = false;
  }
}, { needsCore: false });
const templates = templateLibrary(app.getPath('userData'), coreRequestWhenAvailable, withEditorCopyPresets, components.status);
let templateQueue = Promise.resolve();
function templateOperation(operation) {
  const result = templateQueue.then(operation).catch(() =>
    projectError('INVALID_INPUT', 'The template or its files could not be read or saved.'));
  templateQueue = result.then(() => {});
  return result;
}
bridge('templates-list', () => templateOperation(templates.list), { needsCore: false, observe: false });
bridge('template-save', input => templateOperation(() => templates.save(input)));
bridge('template-load', input => templateOperation(() => templates.load(input)), { needsCore: false, observe: false });
bridge('template-remove', input => templateOperation(() => templates.remove(input)), { needsCore: false });

bridge('agent-ready', ready => {
  agentReady = ready === true;
  return { ok: true };
}, { needsCore: false, observe: false });
bridge('agent-reply', input => {
  agents.reply(input.id, input.result);
  return { ok: true };
}, { needsCore: false, observe: false });
bridge('agent-component', async ({ id, component, operation }) => {
  if (!agents.authorized(id, 'components') || !['install', 'remove'].includes(operation) || !components.terms(component)) {
    return projectError('INVALID_INPUT', 'Choose an optional component.');
  }
  const item = (await components.status()).find(entry => entry.id === component && !entry.builtIn);
  if (!item) return projectError('INVALID_INPUT', 'Choose a downloadable component.');
  const answer = await dialog.showMessageBox(window, {
    type: 'question', title: 'Forge · Components', message: (operation === 'install' ? 'Install ' : 'Remove ') + item.title + '?',
    detail: agents.client(id) + ' requested this change for the current Forge profile.\n' + item.detail + '\n' + components.terms(component),
    buttons: ['Cancel', operation === 'install' ? 'Install' : 'Remove'], defaultId: 0, cancelId: 0,
  });
  if (answer.response !== 1 || !agents.authorized(id, 'components')) return projectError('CANCELLED', 'Component change declined.');
  const signal = agents.signal(id);
  const cancel = () => components.cancel(component);
  try {
    if (operation === 'install') {
      const installation = components.install(component);
      signal?.addEventListener('abort', cancel, { once: true });
      await installation;
    } else await components.remove(component);
  } catch (error) {
    return projectError(error.code === 'COMPONENT_CANCELED' ? 'CANCELLED' : 'COMPONENT_FAILED', error.message);
  } finally { signal?.removeEventListener('abort', cancel); }
  if (openedProjectId) void refreshMetadataReaders({ projectId: openedProjectId }).catch(() => {});
  return { ok: true, value: await components.status() };
}, { needsCore: false });
bridge('agent-permissions', () => ({
  ok: true, value: { profile: app.getPath('userData'), clients: agents.permissions() },
}), { needsCore: false, observe: false });
bridge('agent-revoke', input => {
  agents.revoke(input?.client, input?.workflowsOnly === true);
  return { ok: true, value: agents.permissions() };
}, { needsCore: false, observe: false });
bridge('agent-open', async ({ id, directory }) => {
  if (!agents.authorized(id, 'open_project') || openedProjectId || choosingDirectory ||
      typeof directory !== 'string' || !/^[a-z]:[\\/]/i.test(directory)) {
    return projectError('INVALID_INPUT', 'Open a local project from Home.');
  }
  const target = await realpath(directory);
  if (!/^[a-z]:[\\/]/i.test(target) || !agents.authorized(id, 'open_project') || openedProjectId) {
    return projectError('PROJECT_CHANGED', 'The project changed.');
  }
  return openDirectory({ kind: 'open', directory: target });
});
bridge('agent-create', async ({ id, parent, title }) => {
  if (!agents.authorized(id, 'create_project') || openedProjectId || choosingDirectory) {
    return projectError('FORBIDDEN', 'Create a project from an empty Forge window.');
  }
  if (typeof parent !== 'string' || !/^[a-z]:[\\/]/i.test(parent) || typeof title !== 'string' ||
      !title.trim() || title.length > 100 || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(title)) {
    return projectError('INVALID_INPUT', 'Choose a local parent folder and a project name.');
  }
  const directory = await realpath(parent);
  if (!/^[a-z]:[\\/]/i.test(directory) || !(await stat(directory)).isDirectory() || existsSync(path.join(directory, title))) {
    return projectError('INVALID_INPUT', 'Choose an existing local folder and a new project name.');
  }
  if (!agents.authorized(id, 'create_project') || openedProjectId) return projectError('PROJECT_CHANGED', 'The project changed.');
  return openDirectory({ kind: 'createIn', directory, title });
});
bridge('agent-validate', ({ id, envelope }) => {
  if (!agents.authorized(id, 'validate_graph')) return projectError('FORBIDDEN', 'Agent access has ended.');
  const { projectId, ...request } = envelope;
  return coreRequestWhenAvailable({ projectId }, { kind: 'validateGraph', request }, { interactive: true });
}, { observe: false });
bridge('apply', async envelope => {
  if (envelope.agentRequestId && !['apply_graph', 'space_action', 'add_reference', 'draw_arrow', 'canvas_action', 'copy_selection', 'analyze_node'].some(name => agents.authorized(envelope.agentRequestId, name))) {
    return projectError('FORBIDDEN', 'Agent access has ended.');
  }
  const { agentRequestId, ...requestEnvelope } = envelope;
  envelope = requestEnvelope;
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for project selection to finish before saving.');
  if (!openedProjectId || envelope?.projectId !== openedProjectId) {
    return projectError('PROJECT_CHANGED', 'Open the project again before saving.');
  }
  const { projectId: _projectId, ...request } = envelope;
  if (request.change?.kind === 'setPipelineBatch') return projectError('FORBIDDEN', 'Run Pipeline to publish its results.');
  if (request.change?.kind === 'publishWorkflow') return projectError('FORBIDDEN', 'Run a workflow to publish its result.');
  if (request.change?.kind === 'editLinkInspection' && request.change.report?.context) {
    const saved = inspectionSessions.get(request.change.id);
    if (!saved || saved.context !== request.change.report.context ||
        JSON.stringify(saved.rows.map(publicReport)) !== JSON.stringify(request.change.report.rows)) {
      return projectError('SOURCE_CHANGED', 'This inspection has been superseded.');
    }
  }
  if (request.change?.kind === 'editCinema') return projectError('FORBIDDEN', 'Edit the chat from Cinema.');
  if (request.change?.kind === 'completeCalendarSchedule') return projectError('FORBIDDEN', 'Run the linked schedule to complete its Calendar mark.');
  if (request.change?.kind === 'editWorkflow' && Object.hasOwn(request.change.config ?? {}, 'folder')) {
    try {
      const { folder } = request.change.config;
      if (typeof folder !== 'string') throw new Error('Use a valid folder name.');
      if (path.isAbsolute(folder)) {
        const directory = openedDirectory;
        const view = await coreRequestWhenAvailable(envelope, { kind: 'view', renderEditorOutputs: false }, { interactive: true });
        if (!view.ok) return view;
        if (directory !== openedDirectory || envelope.projectId !== openedProjectId) {
          return projectError('PROJECT_CHANGED', 'The active project changed.');
        }
        const node = view.value.space.nodes.find(node => node.id === request.change.id);
        request.change.config.folder = node?.content.typeId === 'forge.saver'
          ? saverExportFolder(directory, folder).folder : projectExportFolder(directory, folder);
      }
      else relativeFolder(folder, 'root');
    }
    catch (error) { return projectError('INVALID_INPUT', error.message); }
  }
  if (request.change?.kind === 'saveIntelligentResult') return projectError('FORBIDDEN', 'Save a result from its completed review.');
  if (request.change?.kind === 'editResearch' && request.change.action?.kind === 'setProviderTranscript') {
    return projectError('FORBIDDEN', 'Save an automatic transcript from its completed review.');
  }
  const directory = openedDirectory;
  const kind = request.change?.kind;
  if (kind === 'paste') {
    const { captureEditorPresets, pastedFromSchematic, ...change } = request.change;
    // A drag copy snapshots the live Editor now. Clipboard paste already carries
    // the settings captured when the selection was copied.
    if (captureEditorPresets === true && Array.isArray(change.nodes)) {
      change.nodes = withEditorCopyPresets(envelope.projectId, change.nodes);
    }
    request.change = change;
  } else if (kind === 'editEditorCanvas') {
    const { templateId, ...change } = request.change;
    request.change = change;
  } else if (kind === 'editScheme') {
    const { pastedFromSpace, ...change } = request.change;
    request.change = change;
  }
  const deleted = ['deleteSelection', 'archiveSelection'].includes(kind) ? request.change.ids ?? [] :
    ['deleteNode', 'archiveNode'].includes(kind) ? [request.change.id] : [];
  const restored = ['restoreRevision', 'undo', 'redo'].includes(kind);
  const interactive = { interactive: true };
  const readView = () => coreRequestWhenAvailable(envelope, { kind: 'view', renderEditorOutputs: false }, interactive);
  const before = deleted.length || restored ? await readView() : undefined;
  if (before && !before.ok) return before;
  if (openedProjectId !== envelope.projectId) return projectError('PROJECT_CHANGED', 'The active project changed.');
  const result = kind === 'insertTemplate'
    ? await templateOperation(() => templates.insert(envelope, request))
    : request.change?.kind === 'paste' && request.change.clipboardFiles !== undefined
      ? await pasteClipboardFiles(request)
    : await coreRequestWhenAvailable(envelope, { kind: 'apply', request }, interactive);
  if (result.ok) {
    const change = request.change;
    if (kind === 'editLinkInspection' && change.report?.context) {
      const session = inspectionSessions.get(change.id);
      if (session?.context === change.report.context && !session.logged) {
        session.logged = true;
        const rows = change.report.rows;
        const warning = await recordLinkActivity(diagnostics, directory, { projectId: envelope.projectId, nodeId: change.id,
          action: rows.length ? 'local' : 'clear', rows, runId: rows.length === 1 ? rows[0].detail.runId : session.context,
          started: session.started, automatic: !session.manual });
        if (warning) result.warning = warning;
      }
    }
    for (const id of deleted) {
      inspectionSessions.get(id)?.controller?.abort();
      inspectionSessions.delete(id);
      inspectionReads.delete(id);
    }
    if (restored) await assetOpen.invalidateVideos();
    else if (change.kind === 'editGallery') await assetOpen.invalidateVideos(change.id);
    else if (change.kind === 'connect' && change.target.portId === 'files') await assetOpen.invalidateVideos(change.target.nodeId);
    else for (const id of deleted) await assetOpen.invalidateVideos(id);
    if (before) {
      const after = restored ? await readView().catch(() => undefined) : undefined;
      const remaining = after?.ok && after.value.space.projectId === envelope.projectId
        ? new Set(after.value.space.nodes.map(node => node.id)) : undefined;
      const sites = before.value.space.nodes.filter(({ id, content }) =>
        content.kind === 'portal' && siteNodeType(content.typeId) && (deleted.includes(id) || (remaining && !remaining.has(id))));
      const purged = await Promise.allSettled(sites.map(({ id, content }) => discardSiteBrowser(envelope.projectId, id, content)));
      if ((restored && !remaining) || purged.some(item => item.status === 'rejected')) result.warning = 'A deleted Web profile could not be fully cleared.';
    }
  }
  if (!result.ok || !directory) return result;
  const view = await readView().catch(() => undefined);
  if (view?.ok && view.value.space.projectId === envelope.projectId &&
      view.value.revision === result.value.revision && openedDirectory === directory) {
    workflow.observe(envelope.projectId, view.value.space, view.value.resolvedLinks);
    if (['restoreRevision', 'undo', 'redo'].includes(request.change.kind)) {
      const sites = new Set(view.value.space.nodes.filter(node => siteNodeType(node.content.typeId)).map(node => node.id));
      for (const id of siteBrowsers.keys()) if (!sites.has(id)) closeSiteBrowser(id);
    }
    return remember(view.value.space, directory, result);
  }
  return result;
});
bridge('viewport', input => {
  // The editor picker holds the operation lock without changing the open project.
  if (!openedProjectId || input?.projectId !== openedProjectId ||
      (choosingDirectory && choosingDirectory !== 'document-editor')) {
    return projectError('PROJECT_CHANGED', 'Open the project again before saving its view.');
  }
  return core.request({ kind: 'saveViewport', viewport: input.viewport, nodeId: input.nodeId });
});
bridge('plain-viewport', input => coreRequestWhenAvailable(input, { kind: 'plainViewport', nodeId: input?.nodeId }));
bridge('history', before => core.request({ kind: 'history', before: before ?? null, limit: 100 }));

function validImportPaths(paths) {
  return Array.isArray(paths) && paths.length > 0 && paths.length <= 50 && paths.every(file =>
    typeof file === 'string' && file.length < 32768 && path.isAbsolute(file));
}

bridge('register-drop', input => {
  if (!openedProjectId || choosingDirectory || activeImport) {
    return projectError('PROJECT_BUSY', 'Wait for the current project operation, then drop the files again.');
  }
  if (input?.issue === 'outside') return projectError('INVALID_INPUT', 'Drop files on Space or a supported import target.');
  if (input?.issue === 'virtual') {
    return projectError('INVALID_INPUT', 'This drag did not provide local file paths. Save the files locally and drop them from File Explorer.');
  }
  if (!validImportPaths(input?.paths) || input.single === true && input.paths.length !== 1) {
    return projectError('INVALID_INPUT', input?.single ? 'Drop one local file into a cell.' : 'Drop between 1 and 50 local files.');
  }
  return { ok: true, value: registerFileDrop(openedProjectId, input.paths) };
}, { needsCore: false });

function registerFileDrop(projectId, paths) {
  const token = randomUUID();
  const now = Date.now();
  for (const [id, drop] of pendingDrops) if (drop.expiresAt <= now) pendingDrops.delete(id);
  if (pendingDrops.size >= 16) pendingDrops.delete(pendingDrops.keys().next().value);
  pendingDrops.set(token, { projectId, paths, expiresAt: now + 30_000 });
  return token;
}

const clipboardLimit = 16 * 1024 * 1024;
const clipboardGraphLimit = 1800 * 1024;
const clipboardFileLimit = 8 * 1024 * 1024;
const clipboardHeader = 'FORGE-SPACE/1\n';
const canvasClipboardHeader = /^FORGE-(?:SCHEME|EDITOR)\/1\n/;

async function withClipboardDirectory(useDirectory) {
  const directory = await mkdtemp(path.join(await projectWorkingDirectory(openedProjectId, tmpdir()), 'forge-space-clipboard-'));
  const files = [];
  try {
    return await useDirectory((index, suffix = '') => {
      const file = path.join(directory, String(index) + suffix);
      files.push(file);
      return file;
    });
  } finally {
    await Promise.all(files.map(file => unlink(file).catch(() => {})));
    await rmdir(directory).catch(() => {});
  }
}

async function pasteClipboardFiles(request) {
  const { clipboardFiles, ...change } = request.change;
  if (!Array.isArray(clipboardFiles) || clipboardFiles.length > 50) {
    return projectError('INVALID_INPUT', 'Invalid Forge clipboard files.');
  }
  if (!clipboardFiles.length) return core.request({ kind: 'apply', request: { ...request, change } });
  choosingDirectory = true;
  try {
    return await withClipboardDirectory(async makePath => {
      let remaining = clipboardFileLimit;
      const attachments = [];
      for (const [index, file] of clipboardFiles.entries()) {
        const { asset, base64 } = file ?? {};
        if (!asset || !Number.isSafeInteger(asset.bytes) || asset.bytes <= 0 || asset.bytes > remaining ||
          typeof base64 !== 'string' || base64.length !== Math.ceil(asset.bytes / 3) * 4) {
          return projectError('INVALID_INPUT', 'Invalid Forge clipboard file.');
        }
        const bytes = Buffer.from(base64, 'base64');
        if (bytes.length !== asset.bytes || bytes.toString('base64') !== base64) {
          return projectError('INVALID_INPUT', 'Invalid Forge clipboard file.');
        }
        remaining -= bytes.length;
        const source = makePath(index);
        await writeFile(source, bytes, { flag: 'wx' });
        attachments.push({ asset, source });
      }
      return await core.request({ kind: 'pasteClipboard', request: { ...request, change }, attachments });
    });
  } finally {
    choosingDirectory = false;
  }
}

async function writeClipboardText(text) {
  try {
    await clipboard.writeText(text);
    return { ok: true, value: null };
  } catch {
    return projectError('CLIPBOARD_UNAVAILABLE', 'Forge could not write to the system clipboard.');
  }
}

bridge('dataset-clipboard-write', input => {
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  if (!openedProjectId || input?.projectId !== openedProjectId) {
    return projectError('PROJECT_CHANGED', 'Open the project again before copying.');
  }
  if (typeof input.text !== 'string' || Buffer.byteLength(input.text) > clipboardLimit) {
    return projectError('INVALID_INPUT', 'The selected cells exceed the clipboard size limit.');
  }
  return writeClipboardText(input.text);
}, { needsCore: false });

function withEditorCopyPresets(projectId, nodes) {
  return nodes.map(node => {
    if (node?.content?.typeId !== 'forge.simple-editor') return node;
    const preset = liveEditors.clipboardPreset(projectId, node.id);
    if (!preset) return node;
    return { ...node, content: { ...node.content, payload: JSON.stringify({ config: { mediaPreset: preset } }) } };
  });
}

bridge('clipboard-write', async input => {
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  if (!openedProjectId || input?.projectId !== openedProjectId) {
    return projectError('PROJECT_CHANGED', 'Open the project again before copying.');
  }
  const canvasHeader = typeof input.text === 'string' && canvasClipboardHeader.exec(input.text);
  if (canvasHeader) {
    if (Buffer.byteLength(input.text) > 512 * 1024 + canvasHeader[0].length) {
      return projectError('INVALID_INPUT', 'The canvas selection exceeds the clipboard size limit.');
    }
    return writeClipboardText(input.text);
  }
  if (typeof input.text !== 'string' || !input.text.startsWith(clipboardHeader) || Buffer.byteLength(input.text) > clipboardGraphLimit) {
    return projectError('INVALID_INPUT', 'The selected objects exceed the clipboard size limit.');
  }
  const payload = JSON.parse(input.text.slice(clipboardHeader.length));
  if (!Array.isArray(payload?.nodes) || payload.nodes.length > 25_000) {
    return projectError('INVALID_INPUT', 'Invalid Forge clipboard objects.');
  }
  payload.nodes = withEditorCopyPresets(input.projectId, payload.nodes);
  const selection = clipboardHeader + JSON.stringify(payload);
  if (Buffer.byteLength(selection) > clipboardGraphLimit) {
    return projectError('INVALID_INPUT', 'The selected objects exceed the clipboard size limit.');
  }
  choosingDirectory = true;
  try {
    const reply = await core.request({ kind: 'clipboardAssets', ids: payload.nodes.map(node => node.id) });
    if (!reply.ok) return reply;
    const assets = reply.value;
    if (!assets.length) return await writeClipboardText(selection);
    return await withClipboardDirectory(async makePath => {
      const files = [];
      let length = Buffer.byteLength(selection);
      for (const [index, asset] of assets.entries()) {
        const encodedLength = Math.ceil(asset.bytes / 3) * 4 + Buffer.byteLength(JSON.stringify(asset)) + 64;
        if (length + encodedLength > clipboardLimit) continue;
        const destination = makePath(index, '.' + asset.format);
        const exported = await core.request({ kind: 'exportClipboardAsset', versionId: asset.versionId, destination });
        if (!exported.ok) return exported;
        files.push({ asset, base64: (await readFile(destination)).toString('base64') });
        length += encodedLength;
      }
      return await writeClipboardText(clipboardHeader + JSON.stringify({ ...payload, files }));
    });
  } finally {
    choosingDirectory = false;
  }
});

const clipboardImageFormats = new Map([['image/png', 'png'], ['image/jpeg', 'jpeg'], ['image/webp', 'webp']]);

bridge('clipboard-read', async input => {
  const projectId = input?.projectId;
  if (!projectId || projectId !== openedProjectId) {
    return projectError('PROJECT_CHANGED', 'Open the project again before pasting.');
  }
  try {
    const items = await clipboard.read();
    const itemFor = mime => items.find(item => item.types.includes(mime));
    const textItem = itemFor('text/plain');
    const textBlob = textItem && await textItem.getType('text/plain');
    if (textBlob?.size > clipboardLimit) return projectError('INVALID_INPUT', 'The clipboard text is too large.');
    const text = textBlob ? await textBlob.text() : '';
    if (/^\s*(?:```[^\r\n]*\r?\n)?\s*FORGE-(?:SPACE|SCHEME|EDITOR)\//.test(text)) {
      return { ok: true, value: { kind: 'text', text } };
    }

    const files = itemFor('text/uri-list');
    if (files) {
      const list = await files.getType('text/uri-list');
      if (list.size > 1_640_000) return projectError('INVALID_INPUT', 'The clipboard contains too many file paths.');
      const urls = (await list.text()).split(/\r?\n/).filter(line => line && !line.startsWith('#'));
      if (urls.length && urls.every(url => url.startsWith('file:'))) {
        if (urls.length > 50) return projectError('INVALID_INPUT', 'The clipboard contains too many file paths.');
        const paths = urls.map(url => fileURLToPath(url));
        if (!validImportPaths(paths)) return projectError('INVALID_INPUT', 'The clipboard file paths are invalid.');
        if (openedProjectId !== projectId) return projectError('PROJECT_CHANGED', 'The project changed while reading the clipboard.');
        return { ok: true, value: { kind: 'files', token: registerFileDrop(projectId, paths) } };
      }
    }

    for (const [mime, extension] of clipboardImageFormats) {
      const item = itemFor(mime);
      if (!item) continue;
      const blob = await item.getType(mime);
      if (blob.size === 0 || blob.size > 64 * 1024 * 1024) {
        return projectError('INVALID_INPUT', 'The clipboard image is empty or too large.');
      }
      const bytes = Buffer.from(await blob.arrayBuffer());
      if (openedProjectId !== projectId) return projectError('PROJECT_CHANGED', 'The project changed while reading the clipboard.');
      const token = randomUUID();
      pendingClipboardImage = { token, projectId, bytes, extension, expiresAt: Date.now() + 30_000 };
      setTimeout(() => {
        if (pendingClipboardImage?.token === token) pendingClipboardImage = undefined;
      }, 30_000).unref();
      return { ok: true, value: { kind: 'image', token } };
    }
    return { ok: true, value: text ? { kind: 'text', text } : null };
  } catch {
    return projectError('CLIPBOARD_UNAVAILABLE', 'Forge could not read the system clipboard.');
  }
}, { needsCore: false });

bridge('import-assets', async (input, timing) => {
  if (choosingDirectory || activeImport) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  if (!openedProjectId || input?.projectId !== openedProjectId) {
    return projectError('PROJECT_CHANGED', 'Open the project again before importing files.');
  }
  if (typeof input.operationId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.operationId)) {
    return projectError('INVALID_INPUT', 'Invalid import operation ID.');
  }
  const operation = { projectId: input.projectId, operationId: input.operationId, committing: false, cancelRequested: false };
  activeImport = operation;
  let releaseWorkflow;
  let clipboardDirectory;
  let clipboardFile;
  try {
    let paths;
    if (input.agentImport) {
      const { id, paths: requested } = input.agentImport;
      if (!agents.authorized(id, 'import_files') || !validImportPaths(requested) ||
          requested.some(file => !/^[a-z]:[\\/]/i.test(file) || file.slice(2).includes(':') || /[\x00-\x1f]/.test(file))) {
        return projectError('INVALID_INPUT', 'Choose up to 50 local file paths.');
      }
      paths = await Promise.all(requested.map(file => realpath(file)));
      if (paths.some(file => !/^[a-z]:[\\/]/i.test(file)) || new Set(paths).size !== paths.length ||
          !(await Promise.all(paths.map(async file => (await stat(file)).isFile()))).every(Boolean)) {
        return projectError('INVALID_INPUT', 'Choose distinct local files.');
      }
      const answer = await dialog.showMessageBox(window, {
        title: 'Forge · Agent import', type: 'question', message: 'Import these files into the open project?',
        detail: paths.join('\n'), buttons: ['Cancel', 'Import'], defaultId: 0, cancelId: 0,
      });
      if (answer.response !== 1 || !agents.authorized(id, 'import_files')) return projectError('IMPORT_CANCELED', 'Import declined.');
    } else if (input.clipboardImageToken !== undefined) {
      const image = pendingClipboardImage;
      if (!image || input.clipboardImageToken !== image.token || image.projectId !== openedProjectId || image.expiresAt < Date.now()) {
        return projectError('INVALID_INPUT', 'The clipboard image has expired. Paste again.');
      }
      pendingClipboardImage = undefined;
      clipboardDirectory = await mkdtemp(path.join(await projectWorkingDirectory(input.projectId, tmpdir()), 'forge-clipboard-'));
      clipboardFile = path.join(clipboardDirectory, 'Clipboard image.' + image.extension);
      await writeFile(clipboardFile, image.bytes, { flag: 'wx' });
      paths = [clipboardFile];
    } else if (input.dropToken !== undefined) {
      const drop = pendingDrops.get(input.dropToken);
      pendingDrops.delete(input.dropToken);
      if (!drop || drop.projectId !== openedProjectId || drop.expiresAt < Date.now()) {
        return projectError('INVALID_INPUT', 'The drop has expired. Drop the files again.');
      }
      paths = drop.paths;
    } else {
      const selected = await dialog.showOpenDialog(window, {
        title: input.layoutId ? 'Import images into Framework' : input.galleryId ? 'Import media into Gallery' : input.datasetCell ? 'Attach files to cell' : input.schemeId ? 'Import files into Schematic' : 'Import files into Space',
        properties: input.datasetCell ? ['openFile'] : ['openFile', 'multiSelections'],
        filters: [input.layoutId ? { name: 'Raster and vector images', extensions: layoutImageFormats.flatMap(assetExtensions) } : input.galleryId
          ? { name: 'Gallery media', extensions: galleryExtensions }
          : { name: 'Supported files', extensions: supportedAssetFormats.flatMap(assetExtensions) }],
      });
      if (selected.canceled) return { ok: true, value: null };
      paths = selected.filePaths;
    }
    timing.started = performance.now();
    if (!validImportPaths(paths)) return projectError('INVALID_INPUT', 'Select between 1 and 50 local files.');
    if (input.datasetCell && paths.length !== 1) return projectError('INVALID_INPUT', 'Choose one file for the cell.');
    releaseWorkflow = await workflow.reserveImport();
    if (operation.cancelRequested) return projectError('IMPORT_CANCELED', 'Import canceled.');
    const current = await core.request({ kind: 'view', renderEditorOutputs: false });
    if (!current.ok) return current;
    if (current.value.space.projectId !== input.projectId) return projectError('PROJECT_CHANGED', 'The project changed before import.');
    if (input.agentImport && (input.baseRevision !== current.value.revision || !agents.authorized(input.agentImport.id, 'import_files'))) {
      return projectError('PROJECT_CHANGED', 'The revision changed. Read the project again.');
    }
    const observations = input.clipboardImageToken === undefined ? await importedFiles.observe(paths) : undefined;
    if (operation.cancelRequested) return projectError('IMPORT_CANCELED', 'Import canceled.');
    const imported = await core.request({
      kind: 'importAssets',
      galleryId: input.layoutId ?? input.galleryId,
      schemeId: input.schemeId,
      datasetCell: input.datasetCell,
      request: { operationId: input.operationId, baseRevision: current.value.revision, paths, position: input.position },
    }, {
      onProgress(progress) {
        operation.committing = progress.phase === 'committing';
        if (window && !window.isDestroyed()) window.webContents.send('forge:project:import-progress', {
          ...progress, operationId: operation.operationId,
        });
      },
    });
    if (imported.ok && observations) {
      await importedFiles.record(paths, imported.value.items, input.schemeId, observations).catch(() => {});
    }
    if (imported.ok && !input.layoutId && !input.galleryId && !input.datasetCell) {
      for (const [index, { asset }] of imported.value.items.entries()) {
        if (asset && modelFormats.includes(asset.format)) {
          await captureModelCompanions(openedDirectory, paths[index], asset).catch(() => {});
        }
      }
    }
    if (input.galleryId && imported.ok && imported.value.items.some(item => item.asset)) {
      await assetOpen.invalidateVideos(input.galleryId);
    }
    return imported;
  } finally {
    if (clipboardFile) await unlink(clipboardFile).catch(() => {});
    if (clipboardDirectory) await rmdir(clipboardDirectory).catch(() => {});
    activeImport = undefined;
    releaseWorkflow?.();
  }
});

bridge('cancel-import', async input => {
  const operation = activeImport;
  if (!operation || input?.operationId !== operation.operationId || input?.projectId !== operation.projectId ||
      operation.committing || operation.cancelRequested) return { ok: true, value: false };
  operation.cancelRequested = true;
  try {
    await core.cancelImport(operation.operationId);
    return { ok: true, value: true };
  } catch (error) {
    operation.cancelRequested = false;
    throw error;
  }
}, { needsCore: false });
function currentAsset(input, acceptedDraft = false) {
  if (choosingDirectory && !acceptedDraft) return projectError('PROJECT_BUSY', 'Wait for the current project operation to finish.');
  if (!openedProjectId || input?.projectId !== openedProjectId) {
    return projectError('PROJECT_CHANGED', 'Open the project again before reading its files.');
  }
  return { ok: true };
}

function coreRequestWhenAvailable(input, command, options) {
  const requester = core;
  const directory = openedDirectory;
  return requester.whenAvailable(() => {
    const current = currentAsset(input, command.kind === 'saveLiveEditorDraft');
    if (!current.ok) return current;
    if (requester !== core || directory !== openedDirectory) {
      return projectError('PROJECT_CHANGED', 'Open the project again before reading its files.');
    }
    return requester.request(command, options);
  }, options);
}

async function withPrivacySlot(input, run, { signal, background = false } = {}) {
  const active = currentAsset(input);
  if (!active.ok) return active;
  const directory = openedDirectory;
  const timeout = AbortSignal.timeout(180_000);
  const waiting = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let release;
  try {
    release = await privacyQueue.acquire(input.projectId, { signal: waiting, background });
    waiting.throwIfAborted();
  } catch (error) {
    release?.();
    if (signal?.aborted) return projectError('CANCELLED', 'The local analysis was canceled.');
    if (timeout.aborted) return projectError('PRIVACY_QUEUE_TIMEOUT', 'The privacy analysis queue reached its waiting time limit.');
    if (error.code === 'PRIVACY_QUEUE_FULL') return projectError(error.code, error.message);
    throw error;
  }
  try {
    const current = currentAsset(input);
    if (!current.ok) return current;
    if (directory !== openedDirectory) return projectError('PROJECT_CHANGED', 'Open the project again before reading its files.');
    return await run();
  } finally { release(); }
}

function assetFilter(format) {
  return { name: format.toUpperCase(), extensions: assetExtensions(format) };
}

bridge('directory-list', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return core.request({ kind: 'directoryList', nodeId: input.nodeId, folder: input.folder, metadataOnly: input.metadataOnly === true });
});

bridge('directory-selection-version', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return core.request({ kind: 'directorySelectionVersion', nodeId: input.nodeId, entry: input.entry });
});

bridge('directory-preview', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, entry } = input;
  return assetPreviewForRenderer(await core.request({ kind: 'directoryPreview', nodeId, entry }));
});

bridge('directory-video-open', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, entry } = input;
  return presentProjectVideo(input, { kind: 'exportDirectoryVideo', nodeId, entry });
});

function currentGit(input) {
  const current = currentAsset(input);
  if (!current.ok) return current;
  if (typeof input.nodeId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input.nodeId)) {
    return projectError('INVALID_INPUT', 'Open a Git card in this project.');
  }
  return current;
}

async function projectGitBindings(projectId) {
  return draftProjects.contains(authorizedProjects.get(projectId))
    ? new GitBindings(await draftProjects.staging(projectId)) : gitBindings;
}

async function readProjectGitBinding(projectId, nodeId) {
  const repository = await (await projectGitBindings(projectId)).read(projectId, nodeId);
  if (repository || !draftProjects.containsLegacy(authorizedProjects.get(projectId))) return repository;
  return gitBindings.read(projectId, nodeId);
}

bridge('git-bind', async input => {
  const current = currentGit(input);
  if (!current.ok) return current;
  const { projectId, nodeId } = input;
  choosingDirectory = true;
  try {
    const card = await core.request({ kind: 'gitCheck', nodeId });
    if (!card.ok) return card;
    const choice = input.agentRequestId ? await agentPath(input, 'git', input.directory, 'Connect this repository')
      : await dialog.showOpenDialog(window, {
      title: 'Choose the root of a local Git working tree', properties: ['openDirectory'],
    });
    if (choice.canceled) return { ok: true, value: null };
    const binding = await gitBindings.candidate(choice.filePaths[0]);
    if (!binding) return projectError('GIT_REPOSITORY', 'Choose a Git working tree with its own .git directory.');
    const state = await core.request({ kind: 'gitRead', nodeId, repository: binding.directory });
    if (state.ok) await (await projectGitBindings(projectId)).save(projectId, nodeId, binding);
    return state;
  } finally {
    choosingDirectory = false;
  }
});

bridge('git-unbind', async input => {
  const current = currentGit(input);
  if (!current.ok) return current;
  choosingDirectory = true;
  try {
    const { projectId, nodeId } = input;
    const card = await core.request({ kind: 'gitCheck', nodeId });
    if (!card.ok) return card;
    await (await projectGitBindings(projectId)).remove(projectId, nodeId);
    if (draftProjects.containsLegacy(authorizedProjects.get(projectId))) await gitBindings.remove(projectId, nodeId);
    return { ok: true, value: null };
  } finally {
    choosingDirectory = false;
  }
});

async function gitRequest(input, kind, fields = {}) {
  const current = currentGit(input);
  if (!current.ok) return current;
  const { projectId, nodeId } = input;
  const repository = await readProjectGitBinding(projectId, nodeId);
  const active = currentGit(input);
  if (!active.ok) return active;
  if (!repository) return kind === 'gitRead'
    ? { ok: true, value: null }
    : projectError('GIT_NOT_BOUND', 'Choose a local Git repository for this card.');
  return core.request({ kind, nodeId, repository, ...fields });
}

bridge('git-read', input => gitRequest(input, 'gitRead'));
bridge('git-diff', input => gitRequest(input, 'gitDiff', { path: input?.path, side: input?.side, revision: input?.revision }));
bridge('git-mutate', input => gitRequest(input, 'gitMutate', { revision: input?.revision, action: input?.action }));

bridge('gallery-page', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, sourceRevision, offset, limit } = input;
  return core.request({ kind: 'galleryPage', nodeId, sourceRevision, offset, limit,
    includeImageDimensions: input.includeImageDimensions === true });
});

bridge('gallery-preview', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, sourceRevision, versionId, thumbnailEdge } = input;
  const result = await core.request({ kind: 'galleryPreview', nodeId, sourceRevision, versionId, thumbnailEdge });
  return assetPreviewForRenderer(result);
});

bridge('gallery-open-image', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { projectId, nodeId, sourceRevision, versionId, format } = input;
  if (!imageFormats.includes(format)) return projectError('INVALID_INPUT', 'Choose a Gallery image.');
  try {
    const displayFormat = displayImageFormats.includes(format) ? 'png' : format;
    const copy = await copyProjectAsset(projectId, displayFormat, destination =>
      core.request({ kind: 'exportGalleryImage', nodeId, sourceRevision, versionId, destination }));
    if (!copy.ok) return copy;
    if (projectId !== openedProjectId) {
      await assetOpen.discard(copy.value.directory);
      return projectError('PROJECT_CHANGED', 'Open the Gallery again.');
    }
    return { ok: true, value: { src: await assetOpen.presentImage(copy.value) } };
  } catch {
    return projectError('OPEN_IO_ERROR', 'Forge could not open the Gallery image.');
  }
});

bridge('video-open', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, versionId, sourceRevision } = input;
  const command = sourceRevision === undefined
    ? { kind: input.viewer === true ? 'exportViewerAsset' : 'exportAsset', nodeId, versionId }
    : { kind: 'exportGalleryVideo', nodeId, versionId, sourceRevision };
  return presentProjectVideo(input, command, input.viewer === true || input.inline === true, input.countFrames === true);
});

async function presentProjectVideo({ projectId, nodeId, format, compatibility, viewer, timeline }, command, retained = false, countFrames = false) {
  if (!videoFormats.includes(format) || (compatibility !== undefined && !['poster', 'scope', 'playback', 'scopePlayback'].includes(compatibility))) {
    return projectError('INVALID_INPUT', 'Choose a WebM, MP4, MOV or MKV video.');
  }
  const seen = assetOpen.videoRevision(nodeId);
  const isCurrent = () => projectId === openedProjectId && seen === assetOpen.videoRevision(nodeId);
  const copy = await copyProjectAsset(projectId, format, destination => coreRequestWhenAvailable({ projectId }, { ...command, destination }));
  if (!copy.ok) return copy;
  try {
    const tracks = timeline === true ? await videoTimelineInfo(ffmpeg(), { file: copy.value.file, format }, copy.value.directory) : undefined;
    const media = compatibility ? await compatibleVideo(copy.value, format, compatibility, isCurrent, projectId, viewer === true || timeline === true) : copy.value;
    if (!media || !isCurrent()) {
      await assetOpen.discard(copy.value.directory);
      return projectError('SOURCE_CHANGED', 'The video source changed. Choose it again.');
    }
    const playbackFormat = compatibility ? 'webm' : format;
    const frames = countFrames ? await videoFrameInfo(ffmpeg(), { file: media.file, format: playbackFormat }, media.directory) : undefined;
    const src = await assetOpen.presentVideo(media, playbackFormat, nodeId, retained);
    if (!isCurrent()) {
      await assetOpen.releaseVideo(src);
      return projectError('SOURCE_CHANGED', 'The video source changed. Choose it again.');
    }
    return { ok: true, value: { src, ...(frames && { frames }), ...(tracks && { timeline: tracks }) } };
  } catch (error) {
    await assetOpen.discard(copy.value.directory);
    return projectError('VIDEO_UNAVAILABLE', compatibility ? error.message : 'Forge could not open the video.');
  }
}

bridge('video-release', async src => {
  await assetOpen.releaseVideo(src);
  return { ok: true, value: null };
}, { needsCore: false });

bridge('media-waveform', async src => {
  try {
    return { ok: true, value: await mediaWaveform(assetOpen.mediaCopy(src)) ?? null };
  } catch {
    if (!assetOpen.mediaCopy(src)) return { ok: true, value: null };
    return projectError('MEDIA_WAVEFORM_UNAVAILABLE', 'Could not read audio for the playback waveform.');
  }
}, { needsCore: false });

const audioScopeCopies = new Map();
let audioOverviewQueue = Promise.resolve();
let oscilloscopeQueue = Promise.resolve();

async function prepareAudioScopeSource(input) {
  const { projectId, nodeId, versionId } = input;
  const details = await coreRequestWhenAvailable(input, { kind: 'viewerDetails', nodeId, versionId });
  if (!details.ok) return details;
  const format = details.value.format;
  if (!supportsAudioScope(format)) return projectError('AUDIO_SCOPE_UNAVAILABLE', 'Connect one audio or video file.');
  const copy = await copyProjectAsset(projectId, format, destination =>
    coreRequestWhenAvailable(input, { kind: 'exportViewerAsset', nodeId, versionId, destination }));
  if (!copy.ok) return copy;
  try {
    return { ok: true, value: { copy: copy.value, source: await openAudioScopeSource(copy.value, format) } };
  } catch (error) {
    await assetOpen.discard(copy.value.directory);
    throw error;
  }
}

async function discardAudioScopeCopy(entry) {
  if (audioScopeCopies.get(entry.key) === entry) audioScopeCopies.delete(entry.key);
  clearTimeout(entry.timer);
  const prepared = await entry.prepared.catch(() => undefined);
  if (prepared?.ok) await assetOpen.discard(prepared.value.copy.directory);
}

function clearAudioScopeCopies() {
  const entries = [...audioScopeCopies.values()];
  audioScopeCopies.clear();
  for (const entry of entries) entry.retired = true;
  return Promise.all(entries.filter(entry => !entry.users).map(discardAudioScopeCopy));
}

async function withAudioScopeSource(input, directory, operation) {
  const current = currentAsset(input);
  if (!current.ok) return current;
  if (directory !== openedDirectory) return projectError('PROJECT_CHANGED', 'Open the file again.');
  const { projectId, nodeId, versionId } = input;
  const key = JSON.stringify([projectId, directory, nodeId, versionId]);
  const entry = audioScopeCopies.get(key) ?? { key, users: 0, prepared: prepareAudioScopeSource(input) };
  audioScopeCopies.delete(key);
  audioScopeCopies.set(key, entry);
  clearTimeout(entry.timer);
  entry.users++;
  try {
    const prepared = await entry.prepared;
    if (!prepared.ok) { entry.retired = true; return prepared; }
    const value = await operation(prepared.value.source);
    return projectId === openedProjectId && directory === openedDirectory
      ? { ok: true, value } : projectError('PROJECT_CHANGED', 'Open the file again.');
  } catch (error) {
    entry.retired = true;
    const code = error.code === 'AUDIO_TRACK_MISSING' ? error.code : 'AUDIO_SCOPE_UNAVAILABLE';
    return projectError(code, error.message);
  } finally {
    if (--entry.users === 0) {
      if (entry.retired) await discardAudioScopeCopy(entry);
      else {
        entry.timer = setTimeout(() => { void discardAudioScopeCopy(entry).catch(() => {}); }, 30_000).unref();
        const idle = [...audioScopeCopies.values()].filter(item => item.users === 0);
        for (const stale of idle.slice(0, -2)) await discardAudioScopeCopy(stale);
      }
    }
  }
}

bridge('audio-scope', input => {
  const directory = openedDirectory;
  const fftSize = input?.fftSize ?? 4096;
  if (![1024, 2048, 4096, 8192].includes(fftSize)) return projectError('INVALID_INPUT', 'Choose a supported FFT size.');
  const pending = audioOverviewQueue.then(() => withAudioScopeSource(input, directory, source => source.measure(fftSize)));
  audioOverviewQueue = pending.catch(() => {});
  return pending;
});

bridge('oscilloscope-segment', input => {
  const { second } = input ?? {};
  if (!Number.isSafeInteger(second) || second < 0) return projectError('INVALID_INPUT', 'Choose a valid analysis position.');
  const directory = openedDirectory;
  const pending = oscilloscopeQueue.then(() => withAudioScopeSource(input, directory, source => source.samplesAt(second)));
  oscilloscopeQueue = pending.catch(() => {});
  return pending;
});

bridge('model-open', async input => {
  const root = openedDirectory;
  const { nodeId, versionId, projectId } = input ?? {};
  const details = await coreRequestWhenAvailable(input, { kind: 'viewerDetails', nodeId, versionId });
  if (!details.ok) return details;
  const { format, bytes } = details.value;
  if (!modelFormats.includes(format) || bytes > 128 * 1024 * 1024) {
    return projectError('MODEL_UNAVAILABLE', 'The 3D viewer supports models up to 128 MiB.');
  }
  const copy = await copyProjectAsset(projectId, format, destination =>
    coreRequestWhenAvailable(input, { kind: 'exportViewerAsset', nodeId, versionId, destination }));
  if (!copy.ok) return copy;
  try {
    const model = await modelPreview.present(copy.value, { ...details.value, versionId }, root, input.thumbnail === true);
    if (root !== openedDirectory || projectId !== openedProjectId) {
      await modelPreview.release(model.id);
      return projectError('PROJECT_CHANGED', 'Open the model in its project.');
    }
    return { ok: true, value: model };
  } catch (error) {
    await assetOpen.discard(copy.value.directory);
    return projectError('MODEL_UNAVAILABLE', error.message);
  }
});

bridge('model-release', async id => {
  await modelPreview.release(id);
  return { ok: true, value: null };
}, { needsCore: false });

function projectExportFolder(root, directory) {
  const relative = path.relative(root, directory);
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) {
    throw new Error('Choose a folder inside the project.');
  }
  const folder = relativeFolder(relative === 'root' ? './root' : relative, 'root').join('/');
  return folder === 'root' ? './root' : folder || 'root';
}

bridge('choose-export-path', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  choosingDirectory = true;
  try {
    const root = await realpath(openedDirectory);
    let defaultPath = root;
    try {
      const destination = saverExportFolder(root, typeof input.folder === 'string' ? input.folder : 'root');
      const candidate = destination.external ? destination.folder : path.join(root, ...destination.segments);
      const resolved = await realpath(candidate);
      if ((await stat(resolved)).isDirectory()) defaultPath = resolved;
    } catch {}
    const choice = await dialog.showOpenDialog(window, {
      title: 'Choose export folder', buttonLabel: 'Choose', defaultPath, properties: ['openDirectory'],
    });
    if (openedProjectId !== input.projectId) return projectError('PROJECT_CHANGED', 'The active project changed.');
    if (choice.canceled || !choice.filePaths[0]) return { ok: true, value: null };
    const directory = await realpath(choice.filePaths[0]);
    if (!(await stat(directory)).isDirectory()) throw new Error('Choose an existing export folder.');
    return { ok: true, value: saverExportFolder(root, directory).folder };
  } catch (error) {
    return projectError('INVALID_INPUT', error.message);
  } finally { choosingDirectory = false; }
}, { observe: false });

bridge('project-setup', async input => {
  const agentId = input?.agentRequestId;
  const authorized = () => !agentId || (agents.authorized(agentId, 'project_setup') &&
    ['history', 'readme', 'agents'].includes(input.action));
  if (!authorized()) return projectError('FORBIDDEN', 'Project Setup access denied.');
  const current = currentAsset(input);
  if (!current.ok) return current;
  const directory = openedDirectory;
  if (draftProjects.contains(directory)) return projectError('SETUP_FAILED', 'Save the project before creating setup files.');
  const view = await coreRequestWhenAvailable(input, { kind: 'view', renderEditorOutputs: false });
  if (!view.ok) return view;
  if (directory !== openedDirectory || !currentAsset(input).ok || !view.value.space.nodes.some(node =>
    node.id === input.nodeId && node.content.kind === 'portal' && node.content.typeId === 'forge.project-setup' &&
    node.content.schemaVersion === 1)) {
    return projectError('PROJECT_CHANGED', 'Open Project Setup in the current project and try again.');
  }
  if (!authorized()) return projectError('FORBIDDEN', 'Project Setup access ended.');
  const result = await setupProject(directory, input.action, input.name);
  if (result.error) return projectError(result.conflict ? 'SETUP_EXISTS' : 'SETUP_FAILED', result.error);
  const correlationId = randomUUID();
  const activatedBy = agentId ? 'Agent (' + agents.client(agentId) + ')' : 'User';
  const labels = { history: 'Create journal guide', readme: 'Create README example',
    agents: 'Create agent instructions', ssh: 'Create SSH key pair' };
  const event = 'setup' + input.action[0].toUpperCase() + input.action.slice(1);
  const reply = await projectHistoryReply({ ok: true, value: result.message, correlationId }, directory,
    event, 'Project Setup · ' + labels[input.action], activatedBy);
  return reply;
});
bridge('terminal-settings', async () => ({ ok: true, value: await terminal.settings() }), { needsCore: false, observe: false });
bridge('terminal-stop', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return { ok: true, value: terminal.stop(input.projectId, input.nodeId) };
}, { needsCore: false, observe: false });
bridge('agent-run', async input => {
  const { projectId, nodeId, baseRevision, id, client } = input;
  if (!agents.authorized(id, 'run_workflow') || agents.client(id) !== client) return projectError('FORBIDDEN', 'Agent access has ended.');
  const view = await coreRequestWhenAvailable({ projectId }, { kind: 'view', renderEditorOutputs: false });
  if (!view.ok) return view;
  if (view.value.revision !== baseRevision) return projectError('PROJECT_CHANGED', 'Read the latest graph first.');
  const nodes = view.value.space.nodes;
  const targets = new Set([nodeId]);
  for (const source of targets) {
    for (const link of view.value.resolvedLinks ?? view.value.space.links ?? []) {
      if (link.dataType === 'Signal' && link.source.nodeId === source) targets.add(link.target.nodeId);
    }
  }
  const steps = nodes.filter(node => targets.has(node.id));
  const start = steps.find(node => node.id === nodeId);
  if (!start || !window || window.isDestroyed()) return projectError('INVALID_INPUT', 'Choose an available workflow.');
  const { layoutExport } = input;
  if (layoutExport !== undefined && (start.content.typeId !== 'forge.layout' || !validLayoutExport(layoutExport))) {
    return projectError('INVALID_INPUT', 'Choose a valid Framework export.');
  }
  const agent = { client: agents.client(id), signal: agents.signal(id), authorized: () => agents.authorized(id, 'run_workflow') };
  if (agents.workflowPermission(id)) {
    return workflow.run(projectId, nodeId, 'Manual', undefined, undefined, layoutExport, baseRevision, agent);
  }
  const summary = await Promise.all(steps.map(async node => {
    if (node.content.kind !== 'portal') return node.label;
    const config = JSON.parse(node.content.payload)?.config ?? {};
    const destinations = node.id === nodeId && layoutExport?.mode === 'quick' ? [layoutExport.folder]
      : node.content.typeId === 'forge.layout' && config.layoutJobs && layoutExport?.mode !== 'svg'
      ? JSON.parse(config.layoutJobs).filter(job => layoutExport?.jobId ? job.id === layoutExport.jobId : job.active).map(job => job.folder)
      : config.folder ? [config.folder] : [];
    const file = node.content.typeId === 'forge.terminal' && (view.value.resolvedLinks ?? view.value.space.links ?? [])
      .find(link => link.target.nodeId === node.id && link.target.portId === 'files');
    let script;
    if (file) {
      const source = await coreRequestWhenAvailable({ projectId }, {
        kind: 'linkedAssets', targetId: node.id, linkId: file.id, offset: 0, limit: 1,
      });
      if (!source.ok || source.value.total !== 1 || source.value.items[0]?.format !== 'py') {
        throw new Error('Connect one Python file before running Terminal.');
      }
      script = source.value.items[0].name;
    }
    return [node.label + ' · ' + node.content.typeId, script, ...destinations].filter(Boolean).join('\n');
  }));
  const answer = await dialog.showMessageBox(window, {
    type: 'warning', title: 'Forge · Agent workflow',
    message: 'Allow ' + client + ' to run “' + start.label + '”?',
    detail: 'This run may execute Python and write outside the project. Allow for profile lets this client run future workflows, including other scripts and destinations in any open project, without asking again. Disconnect agents revokes access.\n\n' +
      summary.join('\n\n'),
    buttons: ['Deny', 'Allow once', 'Allow for profile'], defaultId: 0, cancelId: 0,
  });
  if (![1, 2].includes(answer.response) || !agents.authorized(id, 'run_workflow')) {
    void diagnostics.agentPermission(client, 'Workflow', 'denied');
    return projectError('CANCELLED', 'Run declined.');
  }
  if (answer.response === 2) agents.workflowPermission(id, true);
  void diagnostics.agentPermission(client, answer.response === 2 ? 'WorkflowProfile' : 'WorkflowOnce', 'success');
  return workflow.run(projectId, nodeId, 'Manual', undefined, undefined, layoutExport, baseRevision, agent);
});
bridge('workflow-run', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  if (typeof input.nodeId !== 'string' || !siteIdPattern.test(input.nodeId)) return projectError('INVALID_INPUT', 'Choose a workflow object.');
  if (input.layoutExport !== undefined && !validLayoutExport(input.layoutExport)) {
    return projectError('INVALID_INPUT', 'Choose valid Framework export settings.');
  }
  for (const preview of redactionPreviews.values()) {
    if (preview.projectId === input.projectId && preview.background) preview.controller.abort();
  }
  return metadataAutoScan.foreground(() =>
    workflow.run(input.projectId, input.nodeId, 'Manual', undefined, undefined, input.layoutExport));
});

bridge('linked-assets', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, linkId, sourceRevision, offset, limit } = input;
  return core.request({ kind: 'linkedAssets', targetId, linkId, sourceRevision, offset, limit });
});

bridge('converter-formats', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const result = await coreRequestWhenAvailable(input, { kind: 'converterInputFormats', targetId: input.targetId });
  return result.ok ? { ok: true, value: result.value.map(source => ({ source, targets: conversionTargets(source) })) } : result;
}, { observe: false });

bridge('documentary-files', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, sourceRevision, offset, limit } = input;
  return core.request({ kind: 'documentaryFiles', targetId, sourceRevision, offset, limit });
}, { observe: false });

bridge('documentary-preview', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, sourceRevision, versionId } = input;
  const result = await core.request({ kind: 'documentaryPreview', targetId, sourceRevision, versionId });
  return result.ok && result.value ? assetPreviewForRenderer(result) : result;
}, { observe: false });

bridge('linked-text', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, linkId, sourceRevision } = input;
  return core.request({ kind: 'linkedText', targetId, linkId, sourceRevision });
});

bridge('research-status', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return core.request({ kind: 'researchStatus', targetId: input.targetId });
});

bridge('model-review', input => {
  const current = currentAsset(input);
  return current.ok ? intelligent.review(input) : current;
});
bridge('model-send', input => {
  const current = currentAsset(input);
  return current.ok ? intelligent.send(input) : current;
});
bridge('model-cancel', input => intelligent.cancel(input), { needsCore: false });
bridge('model-save', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const result = intelligent.result(input);
  if (!result) return projectError('MODEL_RESULT_UNAVAILABLE', 'The completed result is no longer available to save.');
  return core.request({ kind: 'apply', request: { operationId: input.operationId, baseRevision: input.baseRevision,
    change: { kind: 'saveIntelligentResult', id: input.targetId, result, datasetTargetId: input.datasetTargetId } } });
});

bridge('transcription-review', input => {
  const current = currentAsset(input);
  return current.ok ? transcription.review(input) : current;
});
bridge('transcription-start', input => {
  const current = currentAsset(input);
  return current.ok ? transcription.start(input) : current;
});
bridge('transcription-cancel', input => transcription.cancel(input), { needsCore: false });
bridge('transcription-save', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const result = transcription.result(input);
  if (!result) return projectError('TRANSCRIPTION_RESULT_UNAVAILABLE', 'The completed transcript is unavailable.');
  const action = { kind: 'setProviderTranscript', sourceId: result.sourceId, revision: result.origin.sourceRevision,
    segments: result.segments, origin: result.origin };
  return core.request({ kind: 'apply', request: { operationId: input.operationId, baseRevision: input.baseRevision,
    change: { kind: 'editResearch', id: input.targetId, action } } });
});

bridge('research-preview', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, sourceId, revision } = input;
  return assetPreviewForRenderer(await core.request({ kind: 'researchPreview', targetId, sourceId, revision }));
});

bridge('research-audio', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { projectId, targetId, sourceId, revision } = input;
  const result = await copyProjectAsset(projectId, 'wav', destination => core.request({
    kind: 'exportResearchAudio', projectId, targetId, sourceId, revision, destination,
  }));
  if (!result.ok) return result;
  try {
    const src = await assetOpen.presentAudio(result.value);
    if (openedProjectId !== projectId) {
      await assetOpen.releaseAudio(src);
      return projectError('PROJECT_CHANGED', 'Open the project again before playing its recording.');
    }
    return { ok: true, value: { src } };
  } catch {
    await assetOpen.discard(result.value.directory);
    return projectError('OPEN_IO_ERROR', 'Forge could not prepare the recording for playback.');
  }
});

bridge('release-research-audio', async src => {
  await assetOpen.releaseAudio(src);
  return { ok: true, value: null };
}, { needsCore: false });

bridge('checklist-completions', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, sourceRevision, offset, limit } = input;
  return core.request({ kind: 'checklistCompletions', nodeId, sourceRevision, offset, limit });
});

bridge('dataset-read', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return pickDatasetFile();
});

async function pickDatasetFile() {
  choosingDirectory = true;
  try {
    const pick = await dialog.showOpenDialog(window, {
      title: 'Choose a Dataset file', properties: ['openFile'],
      filters: [{ name: 'Tables', extensions: ['csv', 'tsv', 'xlsx'] }],
    });
    return pick.canceled ? { ok: true, value: null } : await core.request({ kind: 'datasetRead', path: pick.filePaths[0] });
  } finally {
    choosingDirectory = false;
  }
}

bridge('dataset-preview', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { text, options } = input;
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > 512 * 1024) {
    return projectError('DATASET_LIMIT', 'CSV and TSV input is limited to 512 KiB.');
  }
  return core.request({ kind: 'datasetPreview', text, options });
});

bridge('dataset-page', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, query } = input;
  return core.request({ kind: 'datasetPage', nodeId, query });
});

bridge('dataset-workbook', input =>
  coreRequestWhenAvailable(input, { kind: 'datasetWorkbook', nodeId: input?.nodeId }));

bridge('linked-dataset', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, linkId, sourceRevision } = input;
  return core.request({ kind: 'linkedDataset', targetId, linkId, sourceRevision });
});

bridge('export-workbook', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  if (choosingDirectory) return projectError('PROJECT_BUSY', 'Wait for the file picker to close.');
  const { nodeId, sourceRevision, sheet, title } = input;
  if (!Number.isSafeInteger(sheet) || sheet < 0 || typeof sourceRevision !== 'string' || !/^[a-f0-9]{64}$/.test(sourceRevision)) {
    return projectError('INVALID_INPUT', 'Choose a saved worksheet.');
  }
  const name = typeof title === 'string' ? title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').slice(0, 160) : '';
  choosingDirectory = true;
  try {
    const pick = input.agentRequestId ? await agentPath(input, 'export_node', input.destination, 'Export Dataset', true)
      : await dialog.showSaveDialog(window, {
      title: 'Export Dataset', defaultPath: (name || 'Untitled') + '.xlsx',
      filters: [
        { name: 'Excel workbook', extensions: ['xlsx'] },
        { name: 'CSV (current sheet)', extensions: ['csv'] },
        { name: 'TSV (current sheet)', extensions: ['tsv'] },
      ],
    });
    if (pick.canceled) return { ok: true, value: false };
    const result = await core.request({ kind: 'exportWorkbook', nodeId, sourceRevision, sheet, destination: pick.filePath });
    return result.ok ? { ok: true, value: true } : result;
  } finally {
    choosingDirectory = false;
  }
});

bridge('dataset-attachment-preview', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { cell, versionId } = input;
  return assetPreviewForRenderer(await core.request({ kind: 'datasetAttachmentPreview', cell, versionId }));
});

bridge('open-dataset-attachment', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { projectId, cell, versionId, format } = input;
  if (!supportedAssetFormats.includes(format) || format === 'exe' || format === 'dll') {
    return projectError('INVALID_INPUT', 'Unsupported attachment format.');
  }
  const copy = await copyProjectAsset(projectId, format, destination =>
    core.request({ kind: 'exportDatasetAttachment', cell, versionId, destination }));
  if (!copy.ok) return copy;
  if (await shell.openPath(copy.value.file)) {
    await assetOpen.discard(copy.value.directory);
    return projectError('VIEWER_UNAVAILABLE', 'Windows could not open the attachment.');
  }
  assetOpen.keepDocument(copy.value.directory);
  return { ok: true, value: true };
});

bridge('dataset-export', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, sourceRevision, delimiter } = input;
  if (!['comma', 'tab'].includes(delimiter) || typeof sourceRevision !== 'string'
      || !/^[a-f0-9]{64}$/.test(sourceRevision)) {
    return projectError('INVALID_INPUT', 'Choose a saved Dataset and an export delimiter.');
  }
  const extension = delimiter === 'comma' ? 'csv' : 'tsv';
  choosingDirectory = true;
  try {
    const pick = await dialog.showSaveDialog(window, {
      title: 'Export Dataset', defaultPath: 'Dataset.' + extension,
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    if (pick.canceled) return { ok: true, value: false };
    const saved = await core.request({ kind: 'datasetExport', nodeId, sourceRevision, delimiter, destination: pick.filePath });
    return saved.ok ? { ok: true, value: true } : saved;
  } finally {
    choosingDirectory = false;
  }
});

bridge('scheme-read', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  choosingDirectory = true;
  try {
    const pick = await dialog.showOpenDialog(window, {
      title: 'Open Schematic JSON', properties: ['openFile'],
      filters: [{ name: 'Schematic JSON', extensions: ['json'] }],
    });
    return pick.canceled ? { ok: true, value: null }
      : await core.request({ kind: 'schemeRead', path: pick.filePaths[0] });
  } finally {
    choosingDirectory = false;
  }
});

bridge('scheme-graph', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, sourceRevision } = input;
  return core.request({ kind: 'schemeGraph', nodeId, sourceRevision });
});

bridge('scheme-export', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, baseRevision } = input;
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) {
    return projectError('INVALID_INPUT', 'Choose a saved Schematic revision.');
  }
  choosingDirectory = true;
  try {
    const pick = input.agentRequestId ? await agentPath(input, 'export_node', input.destination, 'Export Schematic JSON', true)
      : await dialog.showSaveDialog(window, {
      title: 'Export Schematic JSON', defaultPath: 'Schematic.forge-scheme.json',
      filters: [{ name: 'Schematic JSON', extensions: ['json'] }],
    });
    if (pick.canceled) return { ok: true, value: false };
    const saved = await core.request({ kind: 'schemeExport', nodeId, baseRevision, destination: pick.filePath });
    return saved.ok ? { ok: true, value: true } : saved;
  } finally {
    choosingDirectory = false;
  }
});

const schemePrintCss = `
  :root { font: 14px 'Segoe UI', sans-serif; color: #111110; }
  body { background: #fff; }
  svg { overflow: hidden; }
  [data-space-color] { color: var(--accent); }
  [data-space-color=red] { --accent: #a43b34; }
  [data-space-color=amber] { --accent: #8a580d; }
  [data-space-color=green] { --accent: #2e6842; }
  [data-space-color=teal] { --accent: #19696c; }
  [data-space-color=blue] { --accent: #315f9b; }
  [data-space-color=violet] { --accent: #784899; }
  .scheme-figure, .scheme-check-frame { fill: #fff; stroke: currentColor; stroke-width: 1.25px; }
  .scheme-preview-group[data-space-color] > rect { fill: color-mix(in srgb, currentColor 8%, white); }
  .scheme-note-rule, .scheme-legacy-line { fill: none; stroke: currentColor; stroke-width: 1.5; }
  .arrow-line { stroke-width: 1.5; vector-effect: none; }
  svg text { fill: currentColor; font-size: 12px; }
  .scheme-preview-text, .scheme-check-preview { box-sizing: border-box; padding: 3px 9px; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.35; }
  .scheme-preview-centered { display: grid; place-items: center; width: 100%; height: 100%; text-align: center; }
  .scheme-check-preview > div { display: flex; gap: 6px; align-items: baseline; margin-top: 4px; }
  .scheme-check-preview i { flex: 0 0 10px; height: 10px; border: 1px solid currentColor; }
  .scheme-check-preview i[data-done=true] { background: currentColor; }
  .scheme-print-file { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 13px 'Segoe UI', sans-serif; }
`;

let exportingSchemePdf = false;
bridge('scheme-export-pdf', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { projectId, nodeId, baseRevision, width, height, svg } = input;
  if (exportingSchemePdf) return projectError('PROJECT_BUSY', 'Wait for the current Schematic PDF export.');
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 0 ||
      ![width, height].every(value => Number.isInteger(value) && value > 0 && value <= 12_000) ||
      typeof svg !== 'string' || svg.length > 4 * 1024 * 1024 || !/^<svg[ >]/.test(svg) || !svg.endsWith('</svg>')) {
    return projectError('INVALID_INPUT', 'Choose a saved Schematic to export.');
  }
  const view = await coreRequestWhenAvailable(input, { kind: 'view', renderEditorOutputs: false });
  if (!view.ok) return view;
  const node = view.value.space.nodes.find(candidate => candidate.id === nodeId && candidate.content.typeId === 'forge.scheme');
  if (!node || view.value.revision !== baseRevision) return projectError('SOURCE_CHANGED', 'The Schematic has changed. Export it again.');
  if (choosingDirectory || exportingSchemePdf) return projectError('PROJECT_BUSY', 'Wait for the current export or file picker.');
  const assets = new Map(JSON.parse(node.content.payload).elements.flatMap(item =>
    item.asset ? [[item.asset.versionId, item.asset]] : []));
  const placeholders = /href="forge-scheme-image:([0-9a-f-]{36})"/g;
  const images = new Map();
  const directory = openedDirectory;
  let scratch;
  exportingSchemePdf = true;
  try {
    choosingDirectory = true;
    let pick;
    try {
      pick = input.agentRequestId ? await agentPath(input, 'export_node', input.destination, 'Export Schematic PDF', true)
        : await dialog.showSaveDialog(window, { title: 'Export Schematic PDF', defaultPath: 'Schematic.pdf',
        filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    } finally { choosingDirectory = false; }
    if (pick.canceled || !pick.filePath) return { ok: true, value: false };
    if (path.extname(pick.filePath).toLowerCase() !== '.pdf') return projectError('INVALID_INPUT', 'Choose a PDF filename.');
    let remaining = 128 * 1024 * 1024;
    for (const [, versionId] of svg.matchAll(placeholders)) {
      if (images.has(versionId)) continue;
      const asset = assets.get(versionId);
      if (!asset) return projectError('SOURCE_CHANGED', 'An image is no longer associated with this Schematic.');
      if (asset.format === 'svg' || asset.format === 'svgz') {
        const preview = await coreRequestWhenAvailable(input, { kind: 'previewAsset', nodeId, versionId });
        if (!preview.ok) return preview;
        const data = preview.value.kind === 'svg' ? preview.value.base64 : undefined;
        if (!data) return projectError('INVALID_INPUT', 'Forge could not read a vector file in this Schematic.');
        remaining -= Math.ceil(data.length * .75);
        images.set(versionId, 'data:image/svg+xml;base64,' + data);
      } else if (imageFormats.includes(asset.format)) {
        const copy = await copyProjectAsset(projectId, 'png', destination =>
          coreRequestWhenAvailable(input, { kind: 'exportViewerAsset', nodeId, versionId, destination, asImage: true }));
        if (!copy.ok) return copy;
        try {
          remaining -= (await stat(copy.value.file)).size;
          if (remaining >= 0) images.set(versionId, 'data:image/png;base64,' + (await readFile(copy.value.file)).toString('base64'));
        } finally { await assetOpen.discard(copy.value.directory); }
      } else return projectError('INVALID_INPUT', 'The Schematic image format cannot be printed.');
      if (remaining < 0) return projectError('INVALID_INPUT', 'The Schematic contains too many full-resolution image bytes to print together.');
    }
    const artwork = svg.replace(placeholders, (_, id) => 'href="' + images.get(id) + '"');
    scratch = await mkdtemp(path.join(await projectWorkingDirectory(projectId, tmpdir()), 'forge-scheme-pdf-'));
    const pdf = await printVectorCanvas({ width, height, svg: artwork, css: schemePrintCss }, scratch);
    if (projectId !== openedProjectId || directory !== openedDirectory) return projectError('PROJECT_CHANGED', 'Return to the Schematic and export it again.');
    const latest = await coreRequestWhenAvailable(input, { kind: 'view', renderEditorOutputs: false });
    if (!latest.ok) return latest;
    if (latest.value.revision !== baseRevision) return projectError('SOURCE_CHANGED', 'The Schematic has changed. Export it again.');
    await writeFile(pick.filePath, pdf, { flag: 'wx' });
    return { ok: true, value: true };
  } catch (error) {
    return projectError('PROJECT_IO_ERROR', error.code === 'EEXIST' ? 'Choose a new filename for the Schematic PDF.' : 'Could not save the Schematic PDF.');
  } finally {
    exportingSchemePdf = false;
    if (scratch) await rmdir(scratch).catch(() => {});
  }
});

async function runAnalysis(input, kind, options = {}) {
  if (input.agentRequestId && !agents.authorized(input.agentRequestId, 'analyze_node')) return projectError('FORBIDDEN', 'Agent access ended.');
  const current = currentAsset(input);
  if (!current.ok) return current;
  if (activeAnalysis) return projectError('PROJECT_BUSY', 'Wait for the current analysis to finish.');
  const { projectId, operationId, baseRevision, targetId } = input;
  const operation = { projectId, operationId, cancelRequested: false };
  activeAnalysis = operation;
  try {
    return await core.request({ kind, request: { operationId, baseRevision, targetId, ...options } });
  } finally {
    activeAnalysis = undefined;
  }
}

bridge('run-palette', input => {
  const frame = input?.frame;
  if (frame === undefined) return runAnalysis(input, 'runPalette', { colors: input?.colors });
  const { versionId, timeUs, width, height, rgba } = frame ?? {};
  if (typeof versionId !== 'string' || !Number.isSafeInteger(timeUs) || timeUs < 0 ||
      ![width, height].every(value => Number.isInteger(value) && value >= 1 && value <= 256) ||
      !(rgba instanceof Uint8ClampedArray) || rgba.length !== width * height * 4) {
    return projectError('INVALID_INPUT', 'Invalid video frame pixels.');
  }
  return runAnalysis(input, 'runPalette', {
    colors: input.colors,
    frame: { versionId, timeUs, width, height, rgba: Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength).toString('base64') },
  });
});
bridge('run-metadata', async input => {
  const result = await runAnalysis(input, 'runMetadata');
  if (result.ok && input.projectId === openedProjectId) metadataAutoScan.observe(input, result.value);
  return result;
});
bridge('run-comparison', input => runAnalysis(input, 'runComparison', { left: input?.left, right: input?.right }));

bridge('editor-preview', async input => {
  const preview = await runAnalysis(input, 'editorPreview', { graph: input?.graph, selection: input?.selection });
  if (!preview.ok) return preview;
  const { width, height, image } = preview.value;
  return { ok: true, value: { width, height, src: assetPreviewForRenderer({ ok: true, value: image }).value.src } };
});

bridge('editor-export', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  if (activeAnalysis) return projectError('PROJECT_BUSY', 'Wait for the current analysis to finish.');
  const { name, format, repeatVersion } = input;
  if (typeof name !== 'string' || !name.trim() || name.length > 192 || !['png', 'jpeg'].includes(format)) {
    return projectError('INVALID_INPUT', 'Enter an output name and choose PNG or JPEG.');
  }
  choosingDirectory = true;
  let confirmed;
  try {
    ({ response: confirmed } = await dialog.showMessageBox(window, {
      type: 'question',
      title: 'Export Editor image',
      message: 'Create a new image in this project?',
      detail: name.trim() + '.' + format,
      buttons: ['Cancel', 'Export'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }));
  } finally {
    choosingDirectory = false;
  }
  if (confirmed !== 1) return { ok: true, value: null };
  return runAnalysis(input, 'editorExport', { name, format, repeatVersion });
});

bridge('cancel-analysis', async input => {
  const operation = activeAnalysis;
  if (!operation || operation.projectId !== input?.projectId || operation.operationId !== input?.operationId ||
      operation.cancelRequested) return { ok: true, value: false };
  operation.cancelRequested = true;
  try {
    await core.cancelAnalysis(operation.operationId);
    return { ok: true, value: true };
  } catch (error) {
    operation.cancelRequested = false;
    throw error;
  }
});

bridge('palette-status', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return coreRequestWhenAvailable(input, { kind: 'paletteStatus', targetId: input.targetId });
});

bridge('palette-history', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return coreRequestWhenAvailable(input, { kind: 'paletteHistory', targetId: input.targetId, before: input.before });
});

bridge('palette-files', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, resultId, offset, limit } = input;
  return coreRequestWhenAvailable(input, { kind: 'paletteFiles', targetId, resultId, offset, limit });
});

bridge('metadata-status', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const result = await core.request({ kind: 'metadataStatus', targetId: input.targetId });
  if (result.ok && input.projectId === openedProjectId) {
    metadataAutoScan.observe(input, result.value.state === 'current' ? result.value.latest : undefined);
    if (result.value.state === 'current') await refreshMetadataReaders(input);
  }
  return result;
});

bridge('metadata-auto-status', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const readers = await refreshMetadataReaders(input);
  return readers.ok ? { ok: true, value: metadataAutoScan.status(input) } : readers;
}, { observe: false });

bridge('metadata-history', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return core.request({ kind: 'metadataHistory', targetId: input.targetId, before: input.before });
});

bridge('metadata-files', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, resultId, offset, limit } = input;
  return core.request({ kind: 'metadataFiles', targetId, resultId, offset, limit });
});

bridge('metadata-preview', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, resultId, versionId } = input;
  const result = await core.request({ kind: 'metadataPreview', targetId, resultId, versionId, embedded: input.embedded === true });
  return result.ok && result.value ? assetPreviewForRenderer(result) : result;
}, { observe: false });

bridge('metadata-location', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, resultId, versionId } = input;
  return core.request({ kind: 'metadataLocation', targetId, resultId, versionId });
});

function metadataDetails(input, kind, details = {}, options) {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, resultId, versionId } = input;
  return coreRequestWhenAvailable(input, { kind, ...details, targetId, resultId, versionId }, options);
}

bridge('metadata-comparison-preview', input => metadataAutoScan.foreground(() => withPrivacySlot(input, async () => {
  const result = await metadataDetails(input, 'metadataComparisonPreview', {
    fileSha256: input.fileSha256, side: input.side,
  });
  return assetPreviewForRenderer(result);
})), { observe: false });

bridge('metadata-layer-page', input => metadataAutoScan.foreground(() => withPrivacySlot(input, async () => {
  if (!validLayerPage(input.page)) return projectError('INVALID_INPUT', 'Choose a page from the layer findings.');
  const work = await privacyWork.create();
  try {
    const destination = path.join(work.directory, 'comparison.pdf');
    const staged = await metadataDetails(input, 'metadataSemantic', { destination });
    if (!staged.ok) return staged;
    if (staged.value.kind !== 'pdf' || staged.value.status !== 'complete') {
      return projectError('METADATA_COMPARISON_UNAVAILABLE', 'The PDF is outside the available comparison profile.');
    }
    if (staged.value.sha256 !== input.fileSha256) {
      return projectError('SOURCE_CHANGED', 'The PDF changed. Run Forensic again before comparing it.');
    }
    const pair = await reviewPdfLayerPage(rendererDirectory, destination, input.page, staged.value.sha256);
    return pair ? { ok: true, value: pair }
      : projectError('METADATA_COMPARISON_UNAVAILABLE', 'A whole-page comparison could not be rendered.');
  } finally {
    await work.close();
  }
})), { observe: false });

function notifyMetadataReports(projectId) {
  if (projectId === openedProjectId && window && !window.isDestroyed()) {
    window.webContents.send('forge:project:metadata-report-ready', projectId);
  }
}

async function refreshMetadataReaders(input, signal) {
  const readers = await coreRequestWhenAvailable(input, { kind: 'metadataReaderProfiles' }, { signal });
  if (!readers.ok || signal?.aborted || input.projectId !== openedProjectId) return readers;
  const previous = metadataReaderProfiles;
  metadataReaderProfiles = readers.value;
  if (previous && Object.keys(previous).some(kind => previous[kind] !== readers.value[kind])) {
    if (previous.intelligence !== readers.value.intelligence) void metadataIntelligence.clear().catch(() => {});
    metadataAutoScan.readersChanged();
    notifyMetadataReports(input.projectId);
  }
  return readers;
}

function savedMetadataReport(input, reportKind, staged, signal, expectedReaders) {
  const { targetId, resultId, versionId } = input;
  return coreRequestWhenAvailable(input, { kind: 'metadataReport', targetId, resultId, versionId, reportKind, staged, expectedReaders }, { signal });
}

async function publishMetadataReport(input, kind, reply, expectedReaders, signal) {
  if (!reply.ok) return reply;
  if (signal?.aborted) return projectError('CANCELLED', 'The local analysis was canceled.');
  const work = await privacyWork.create();
  const staging = path.join(work.directory, 'report.json');
  try {
    const payload = { ...reply.value, review: metadataPassReview(kind, reply.value),
      ...(signal && { automaticProfile: 'bounded-v1' }) };
    await writeFile(staging, JSON.stringify(payload), { flag: 'wx', mode: 0o600 });
    const stored = await savedMetadataReport(input, kind, staging, signal, expectedReaders);
    if (!stored.ok) return stored;
    if (!signal) metadataAutoScan.replaceReport(input, kind, reply);
    notifyMetadataReports(input.projectId);
    return reply;
  } finally {
    await work.close();
  }
}

async function runMetadataReport(input, kind, analyze) {
  const readers = await refreshMetadataReaders(input);
  return readers.ok ? publishMetadataReport(input, kind, await analyze(), readers.value[kind]) : readers;
}

async function loadIntelligenceReport(input) {
  const saved = await savedMetadataReport(input, 'intelligence');
  if (saved.ok && saved.value?.timeline?.exportable) {
    const timeline = await metadataIntelligence.timeline(input);
    if (!timeline.ok) saved.value.timeline.exportable = false;
  }
  return saved;
}

bridge('metadata-report', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  if (!['deep', 'forensic', 'intelligence'].includes(input.reportKind)) return projectError('INVALID_INPUT', 'Choose a Metadata report.');
  return input.reportKind === 'intelligence' ? loadIntelligenceReport(input) : savedMetadataReport(input, input.reportKind);
}, { observe: false });

bridge('metadata-cleaner-status', input => {
  const current = currentAsset(input);
  return current.ok ? core.request({ kind: 'metadataCleanerStatus', targetId: input.targetId }) : current;
}, { observe: false });

bridge('redaction-inputs', input => coreRequestWhenAvailable(input, {
  kind: 'redactionInputs', targetId: input.targetId,
}), { observe: false });
bridge('redaction-preview', requestRedactionPreview, { observe: false });
bridge('redaction-cancel-preview', input => {
  const preview = redactionPreviews.get(input?.operationId);
  if (!preview || preview.projectId !== input.projectId || preview.targetId !== input.targetId) return { ok: true, value: false };
  preview.controller.abort();
  return { ok: true, value: true };
}, { needsCore: false, observe: false });
bridge('redaction-edit-draft', input => coreRequestWhenAvailable(input, {
  kind: 'editRedactionDraft', targetId: input.targetId, sourceVersion: input.sourceVersion, page: input.page,
  binding: input.binding, revision: input.revision, action: input.action, draftMode: input.draftMode === true,
}), { observe: false });
bridge('redaction-copy-mask', copyRedactionMask, { observe: false });
bridge('redaction-find-masks', suggestRedactionMasks);
bridge('redaction-thumbnails', loadRedactionThumbnails, { observe: false });
bridge('redaction-cancel-copy', cancelRedactionReview, { needsCore: false, observe: false });
bridge('redaction-cancel-scan', cancelRedactionReview, { needsCore: false, observe: false });
bridge('redaction-cancel-thumbnails', cancelRedactionReview, { needsCore: false, observe: false });

function cancelRedactionReview(input) {
  const job = typeof input?.targetId === 'string' && redactionReviewJobs.get(input.targetId.toLowerCase());
  if (!job || job.projectId !== input.projectId || job.operationId !== input.operationId) {
    return { ok: true, value: false };
  }
  job.controller.abort();
  return { ok: true, value: true };
}
bridge('redaction-approve', input => withPrivacySlot(input, () => input.page !== undefined ? reviewRedactionDocument(input, true) : coreRequestWhenAvailable(input, {
  kind: 'approveRedaction', targetId: input.targetId, sourceVersion: input.sourceVersion,
  regions: input.regions, approvalToken: input.approvalToken, contextReviewed: input.contextReviewed === true,
})), { observe: false });
bridge('redaction-revoke', input => coreRequestWhenAvailable(input, {
  kind: input.page === undefined ? 'revokeRedaction' : 'revokeRedactionPdfPage',
  targetId: input.targetId, sourceVersion: input.sourceVersion, page: input.page,
}), { observe: false });

const redactionPreviews = new Map();
const redactionReviewJobs = new Map();
const validRedactionId = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const validCanonicalPage = value => Number.isSafeInteger(value) && value >= 1 && value <= documentLimits.pages;

async function requestRedactionPreview(input) {
  const { operationId, projectId, targetId } = input;
  const background = input.background === true;
  if ((background && !operationId) || operationId !== undefined &&
    (!validRedactionId(operationId) || redactionPreviews.has(operationId))) {
    return projectError('INVALID_INPUT', 'Choose a new preview request.');
  }
  const controller = operationId === undefined ? undefined : new AbortController();
  const signal = controller?.signal;
  if (controller) redactionPreviews.set(operationId, { projectId, targetId, controller, background });
  try {
    const preview = () => withPrivacySlot(input, () => input.page !== undefined ? reviewRedactionDocument(input, false, { signal })
      : coreRequestWhenAvailable(input, { kind: 'redactionPreview', targetId, sourceVersion: input.sourceVersion,
        regions: input.regions }, { signal }), { signal, background });
    const result = await (background ? preview() : metadataAutoScan.foreground(preview));
    return signal?.aborted ? projectError('CANCELLED', 'Preview canceled.') : result;
  } finally {
    if (controller) redactionPreviews.delete(operationId);
  }
}

async function stageRedactionPreview(input, destination, signal) {
  const { targetId, sourceVersion } = input;
  const reply = await coreRequestWhenAvailable(input, { kind: 'stageRedactionDocument', targetId, sourceVersion, destination }, { signal });
  if (!reply.ok) throw Object.assign(new Error(reply.error.message), { reply });
  signal?.throwIfAborted();
  return reply.value;
}

async function loadRedactionThumbnails(input) {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { projectId, targetId, sourceVersion, operationId, source, pages } = input;
  if (![targetId, sourceVersion, operationId].every(validRedactionId)
      || typeof source !== 'string' || !/^[a-f0-9]{64}$/.test(source)
      || !Array.isArray(pages) || !pages.length || pages.length > documentLimits.pages
      || !pages.every(validCanonicalPage) || new Set(pages).size !== pages.length) {
    return projectError('INVALID_INPUT', 'Choose valid pages or frames to preview.');
  }
  const key = targetId.toLowerCase();
  if (redactionReviewJobs.has(key)) return projectError('PROJECT_BUSY', 'Another review operation is in progress.');
  const controller = new AbortController();
  const timeout = AbortSignal.timeout(180_000);
  const signal = AbortSignal.any([controller.signal, timeout]);
  redactionReviewJobs.set(key, { projectId, operationId, controller });
  let work;
  let release;
  try {
    release = await privacyQueue.acquire(projectId, { signal });
    signal.throwIfAborted();
    work = await privacyWork.create();
    const value = await withRedactionDocumentSource(path.join(work.directory, 'source.snapshot'),
      destination => stageRedactionPreview(input, destination, signal),
      (file, snapshot) => renderRedactionThumbnails(rendererDirectory, file, snapshot, source, pages, signal));
    signal.throwIfAborted();
    const active = currentAsset(input);
    return active.ok ? { ok: true, value } : active;
  } catch (error) {
    if (controller.signal.aborted) return projectError('CANCELLED', 'Preview loading cancelled.');
    if (timeout.aborted) return projectError('LIMIT', 'Preview loading reached the time limit.');
    if (error.reply) return error.reply;
    if (error.code === 'PRIVACY_QUEUE_FULL') return projectError(error.code, error.message);
    if (error.code === 'SOURCE_CHANGED') return projectError(error.code, error.message);
    return projectError('REDACTION_RENDER_UNSUPPORTED', 'The page previews could not be prepared.');
  } finally {
    redactionReviewJobs.delete(key);
    await work?.close();
    release?.();
  }
}

async function suggestRedactionMasks(input) {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { projectId, targetId, sourceVersion, operationId, page, binding, kind, query, documentSource, quick } = input;
  const document = documentSource !== undefined;
  const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (![targetId, sourceVersion, operationId].every(validRedactionId)
      || !(document ? digest(documentSource) && page === undefined : digest(binding))
      || (page !== undefined && !validCanonicalPage(page))
      || !['text', 'faces'].includes(kind)
      || (quick !== undefined && (quick !== true || !document || kind !== 'text'))
      || (kind === 'text' && (typeof query !== 'string' || !query.trim() || query.length > 128))) {
    return projectError('REDACTION_MASK_INVALID', 'Choose a valid preview and mask search.');
  }
  const key = targetId.toLowerCase();
  if (redactionReviewJobs.has(key)) return projectError('PROJECT_BUSY', 'Another review operation is in progress.');
  const controller = new AbortController();
  const timeout = AbortSignal.timeout(document ? 180_000 : 90_000);
  const signal = AbortSignal.any([controller.signal, timeout]);
  redactionReviewJobs.set(key, { projectId, operationId, controller });
  let work;
  let release;
  const ocr = [];
  try {
    release = await privacyQueue.acquire(projectId, { signal });
    signal.throwIfAborted();
    work = await privacyWork.create();
    const runtime = path.join(objectRuntime, 'ocr');
    const inspectPage = (preview, worker = 0) => findRedactionMasks(preview, { kind, query }, {
      runtime, scratch: work.directory, signal,
      ocr: document && kind === 'text' ? (ocr[worker] ??= visibleOcrSession(runtime, signal)) : undefined,
    });
    if (document) {
      let reportedAt = -Infinity;
      const options = {
        textSearch: kind === 'text',
        quickQuery: quick ? query : undefined,
        reportProgress(processed, total) {
          const now = performance.now();
          if (processed !== total && now - reportedAt < 200) return;
          reportedAt = now;
          if (!signal.aborted && openedProjectId === projectId && window && !window.isDestroyed()) {
            window.webContents.send('forge:project:redaction-search-progress', { projectId, targetId, operationId, processed, total });
          }
        },
      };
      const value = await withRedactionDocumentSource(path.join(work.directory, 'source.snapshot'),
        destination => stageRedactionPreview(input, destination, signal),
        (source, snapshot) => searchRedactionDocument(rendererDirectory, source, snapshot, documentSource, inspectPage, signal, options));
      signal.throwIfAborted();
      const active = currentAsset(input);
      return active.ok ? { ok: true, value } : active;
    }
    const inputForPreview = { projectId, targetId, sourceVersion, page, regions: [] };
    const preview = page === undefined
      ? await coreRequestWhenAvailable(inputForPreview, { kind: 'redactionPreview', targetId, sourceVersion, regions: [] }, { signal })
      : await reviewRedactionDocument(inputForPreview, false, { signal, inspectPage });
    signal.throwIfAborted();
    if (!preview.ok) return preview;
    if (preview.value.draft.binding !== binding) {
      return projectError('REDACTION_DRAFT_CHANGED', 'The source preview changed. Reopen this review.');
    }
    const { width, height, png, inspection } = preview.value;
    const result = inspection ?? await inspectPage({ png: Buffer.from(png, 'base64'), width, height });
    signal.throwIfAborted();
    const active = currentAsset(input);
    return active.ok ? { ok: true, value: result } : active;
  } catch (error) {
    if (controller.signal.aborted) return projectError('CANCELLED', 'Mask search cancelled.');
    if (error.reply) return error.reply;
    if (error.code === 'SOURCE_CHANGED') return projectError(error.code, error.message);
    if (error.code === 'PRIVACY_QUEUE_FULL') return projectError(error.code, error.message);
    return projectError(timeout.aborted ? 'LIMIT' : 'REDACTION_SCAN_UNAVAILABLE',
      timeout.aborted ? 'Mask search reached the time limit.' : 'Mask search is unavailable for this preview.');
  } finally {
    redactionReviewJobs.delete(key);
    await Promise.all(ocr.map(session => session.close()));
    await work?.close();
    release?.();
  }
}

async function copyRedactionMask(input) {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { projectId, targetId, sourceVersion, operationId, request } = input;
  const destination = request?.destination;
  const selected = destination?.kind === 'selected' && Array.isArray(destination.pages)
    && destination.pages.length > 0 && destination.pages.length < documentLimits.pages
    && new Set(destination.pages).size === destination.pages.length
    && destination.pages.every(page => validCanonicalPage(page) && page !== request.page);
  const validRevision = value => validRedactionId(value) || (typeof value === 'string' && /^[a-f0-9]{64}$/.test(value));
  if (![targetId, sourceVersion, operationId].every(validRedactionId) || !validCanonicalPage(request?.page) || !validRevision(request.revision)
      || typeof request.binding !== 'string' || !/^[0-9a-f]{64}$/.test(request.binding)
      || !Number.isInteger(request.index) || request.index < 0 || request.index >= 256
      || (!selected && destination?.kind !== 'all')) {
    return projectError('REDACTION_MASK_INVALID', 'Choose a mask and available destination pages or frames.');
  }
  const copy = { page: request.page, binding: request.binding, revision: request.revision, index: request.index,
    destination: selected ? { kind: 'selected', pages: destination.pages } : { kind: 'all' } };
  const key = targetId.toLowerCase();
  if (redactionReviewJobs.has(key)) return projectError('PROJECT_BUSY', 'Another review operation is in progress.');
  const controller = new AbortController();
  const deadline = AbortSignal.timeout(180_000);
  const signal = AbortSignal.any([controller.signal, deadline]);
  redactionReviewJobs.set(key, { projectId, operationId, controller });
  let work;
  let release;
  try {
    release = await privacyQueue.acquire(projectId, { signal });
    signal.throwIfAborted();
    work = await privacyWork.create();
    const rendered = await withRedactionDocumentSource(path.join(work.directory, 'source.snapshot'),
      destination => stageRedactionPreview(input, destination, signal),
      (source, snapshot) => renderRedactionDraftPages(rendererDirectory, source, snapshot, copy, signal));
    return await coreRequestWhenAvailable(input, { kind: 'copyRedactionMask', targetId, sourceVersion, request: copy, rendered }, { signal });
  } catch (error) {
    if (controller.signal.aborted) return projectError('CANCELLED', 'Mask copy cancelled.');
    if (deadline.aborted || error.name === 'TimeoutError') return projectError('LIMIT', 'Mask copy reached the rendering time limit.');
    if (error.reply) return error.reply;
    if (error.code === 'PRIVACY_QUEUE_FULL') return projectError(error.code, error.message);
    const safeCode = ['RENDER_MISMATCH', 'SOURCE_CHANGED', 'LIMIT', 'REDACTION_RENDER_UNSUPPORTED',
      'REDACTION_OFFICE_RUNTIME_UNAVAILABLE', 'REDACTION_OFFICE_CONVERSION'].includes(error.code);
    return projectError(safeCode ? error.code : 'REDACTION_RENDER_UNSUPPORTED',
      safeCode ? error.message : 'The destination pages could not be rendered completely.');
  } finally {
    redactionReviewJobs.delete(key);
    await work?.close();
    release?.();
  }
}

async function reviewRedactionDocument(input, approving = false, { signal, inspectPage } = {}) {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, sourceVersion, page, regions, approvalToken } = input;
  if (!validCanonicalPage(page) || !Array.isArray(regions) || regions.length > 256 || regions.some(region =>
    !region || Object.keys(region).length !== 4 || !['x0', 'y0', 'x1', 'y1'].every(key => Number.isSafeInteger(region[key]) && region[key] >= 0)) ||
    approving && (typeof approvalToken !== 'string' || !/^[a-f0-9]{64}$/.test(approvalToken))) {
    return projectError('REDACTION_MASK_INVALID', 'Choose a page and valid mask rectangles.');
  }
  const work = await privacyWork.create();
  const scratch = work.directory;
  const originalRaster = path.join(scratch, 'page.rgb');
  try {
    const { png, render, animated, inspection, thumbnail } = await withRedactionDocumentSource(path.join(scratch, 'source.snapshot'),
      destination => stageRedactionPreview(input, destination, signal),
      (source, snapshot) => reviewRedactionDocumentPage(rendererDirectory, source, snapshot, page, regions, originalRaster, { signal, inspectPage }));
    const reply = await coreRequestWhenAvailable(input, { kind: 'reviewRedactionPdf', targetId, sourceVersion, regions, render, originalRaster,
      ...(approving && { approvalToken }) }, { signal });
    if (!reply.ok || approving) return reply;
    return { ok: true, value: { ...reply.value, png, width: render.pixels.width, height: render.pixels.height,
      pageCount: render.pageCount, animated, rasterOutput: render.rasterOutput, thumbnail,
      pixelSha256: render.pixels.pixelSha256, ...(inspection && { inspection }) } };
  } catch (error) {
    if (error.reply) return error.reply;
    const safeCode = ['RENDER_MISMATCH', 'SOURCE_CHANGED', 'LIMIT', 'REDACTION_MASK_INVALID', 'REDACTION_TEXT_ENCODING', 'REDACTION_OFFICE_RUNTIME_UNAVAILABLE',
      'REDACTION_OFFICE_CONVERSION'].includes(error.code);
    return projectError(safeCode ? error.code : 'REDACTION_RENDER_UNSUPPORTED',
      safeCode ? error.message : 'The document could not be rendered completely.');
  } finally { await work.close(); }
}

bridge('metadata-intelligence', input => metadataAutoScan.foreground(async () => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const customObjects = input.defaultProfile !== true && Array.isArray(input.objectQueries)
    && input.objectQueries.some(query => typeof query === 'string' && query.trim());
  if (input.defaultProfile !== true) {
    if (customObjects && !fixtureVocabulary && !await components.installed('owlVit')) {
      return projectError('COMPONENT_OWL_VIT_REQUIRED', componentRequired('owlVit').message);
    }
    if (input.transcribe === true && !fixtureWhisper && !speechPort && !await components.installed('whisper')) {
      return projectError('COMPONENT_WHISPER_REQUIRED', componentRequired('whisper').message);
    }
  }
  const speechOnly = input.defaultProfile !== true && input.transcribe === true && !customObjects;
  if (!speechOnly) {
    try { await installedMetadata?.ensure(); }
    catch {
      return projectError('METADATA_RUNTIME_UNAVAILABLE',
        'Forge could not prepare the signed Metadata runtime. Retry from File analysis or run the full Forge installer.');
    }
  }
  const active = currentAsset(input);
  const options = input.defaultProfile === true
    ? { ...input, fullVideo: false, language: 'auto', transcribe: true, objectQueries: [], speechLimitMs: undefined }
    : input;
  return active.ok ? runMetadataReport(input, 'intelligence', () => metadataIntelligence.run(options)) : active;
}));
bridge('metadata-intelligence-cancel', input => {
  const current = currentAsset(input);
  return current.ok ? metadataIntelligence.cancel(input) : current;
}, { observe: false });
bridge('metadata-intelligence-progress', input => {
  const current = currentAsset(input);
  return current.ok ? metadataIntelligence.progress(input) : current;
}, { observe: false });
bridge('metadata-export-intelligence', input =>
  exportMetadataReport(input, 'intelligence', 'Export content analysis summary', 'content-summary.json'));
bridge('metadata-export-video-timeline', async input => {
  async function currentTimeline() {
    const readers = await refreshMetadataReaders(input);
    return readers.ok ? metadataIntelligence.timeline(input) : readers;
  }
  const report = await currentTimeline();
  if (!report.ok) return report;
  const choice = await dialog.showSaveDialog(window, { title: 'Export video coverage timeline',
    defaultPath: 'video-coverage.jsonl', filters: [{ name: 'JSON Lines', extensions: ['jsonl'] }] });
  if (choice.canceled || !choice.filePath) return { ok: true, value: false };
  const current = await currentTimeline();
  if (!current.ok) return current;
  if (current.value !== report.value) return projectError('SOURCE_CHANGED', 'The video report changed while the save dialog was open.');
  let directory, staged;
  try {
    directory = await mkdtemp(path.join(path.dirname(choice.filePath), '.forge-export-'));
    staged = path.join(directory, 'video.jsonl');
    await writePublicTimeline(report.value, staged);
    const verified = await currentTimeline();
    if (!verified.ok) return verified;
    if (verified.value !== report.value) return projectError('SOURCE_CHANGED', 'The video report changed while the timeline was being exported.');
    await link(staged, choice.filePath);
    return { ok: true, value: true };
  } catch (error) {
    return projectError('PROJECT_IO_ERROR', error.code === 'EEXIST'
      ? 'Choose a new filename for the timeline.' : 'Could not save the video timeline.');
  } finally {
    if (staged) await unlink(staged).catch(() => {});
    if (directory) await rmdir(directory).catch(() => {});
  }
});

bridge('metadata-deep', input => metadataAutoScan.foreground(async () =>
  runMetadataReport(input, 'deep', () => withPrivacySlot(input, () => metadataDetails(input, 'metadataDeep')))));

bridge('metadata-protected-tag', input => metadataAutoScan.foreground(async () =>
  withPrivacySlot(input, () => metadataDetails(input, 'metadataProtectedTag', {
    fileSha256: input.fileSha256, reader: input.reader, key: input.key,
  }))), { observe: false });

bridge('metadata-export-artifact', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  if (typeof input.artifactId !== 'string' || !/^[a-f0-9]{64}$/.test(input.artifactId)) {
    return projectError('INVALID_INPUT', 'Choose an embedded asset.');
  }
  const { targetId, resultId, versionId, artifactId } = input;
  const name = path.win32.basename(typeof input.name === 'string' ? input.name.slice(0, 512) : '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 150);
  const selected = await dialog.showSaveDialog(window, { title: 'Export embedded asset', defaultPath: name || 'embedded.bin' });
  if (selected.canceled || !selected.filePath) return { ok: true, value: false };
  const stillCurrent = currentAsset(input);
  if (!stillCurrent.ok) return stillCurrent;
  const reply = await core.request({ kind: 'metadataExportArtifact', targetId, resultId, versionId, artifactId, destination: selected.filePath });
  return reply.ok ? { ok: true, value: true } : reply;
});

bridge('metadata-origin', async input => {
  const asset = await metadataDetails(input, 'metadataImportAsset');
  if (!asset.ok) return asset;
  return { ok: true, value: asset.value ? await importedFiles.evidence(input.projectId, asset.value) : [] };
});

async function metadataForensic(input, signal) {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const report = await metadataDetails(input, 'metadataForensic', {}, { signal });
  if (!report.ok) return report;
  const asset = await metadataDetails(input, 'metadataImportAsset', {}, { signal });
  if (!asset.ok) return asset;
  const origin = asset.value ? await importedFiles.evidence(input.projectId, asset.value) : [];
  const importAttributes = ({ state }) => ({
    createdAt: state.createdAt,
    modifiedAt: state.modifiedAt,
    zoneId: state.zone.zoneId,
    sidecars: state.sidecars ?? [],
  });
  const evidence = origin.map(({ first, last }) => ({
    firstObservedAt: first.observedAt,
    lastObservedAt: last.observedAt,
    zoneStatus: last.state.zone.status,
    zoneChanged: JSON.stringify(first.state.zone) !== JSON.stringify(last.state.zone),
    timesChanged: first.state.createdAt !== last.state.createdAt || first.state.modifiedAt !== last.state.modifiedAt,
    sidecarsChanged: JSON.stringify(first.state.sidecars ?? []) !== JSON.stringify(last.state.sidecars ?? []),
    firstAttributes: importAttributes(first),
    lastAttributes: importAttributes(last),
  })).slice(0, 32);
  const value = { ...report.value, origin: evidence };
  if (value.fileSha256 && (value.pdfPageTree || value.checks.some(check => check.name === 'PDF revision recovery'))) {
    let work;
    let comparison;
    try {
      work = await privacyWork.create();
      const source = path.join(work.directory, 'review.pdf');
      const staged = await metadataDetails(input, 'metadataSemantic', { destination: source }, { signal });
      if (!staged.ok) return staged;
      if (staged.value.status === 'complete' && staged.value.sha256 !== value.fileSha256) {
        return projectError('SOURCE_CHANGED', 'The PDF changed during forensic analysis.');
      }
      comparison = staged.value.kind === 'pdf' && staged.value.status === 'complete'
        ? await inspectPdfLayers(rendererDirectory, source, work.directory, path.join(objectRuntime, 'ocr'),
          { signal, sourceSha256: value.fileSha256, compareCatalogAttachments: value.pdfCatalogAttachments?.coverage === 'complete' }) : undefined;
      if (comparison) {
        value.pdfLayers = comparison.layers;
        value.pdfLayerImages = comparison.images;
      }
      value.checks.push({ name: 'PDF page layers', status: !comparison ? 'limit' : comparison.layers.partial ? 'partial'
        : comparison.layers.comparablePages || comparison.layers.rasterOnlyPages ? 'complete' : 'unsupported',
      detail: comparison && comparison.layers.rasterOnlyPages === comparison.layers.pages
        ? 'Every page consists of a single raster with no separate page overlays.'
        : 'Compares a page-sized embedded raster with the final page. OCR transcriptions are estimates. Pages without a comparable raster are skipped.' });
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.code === 'SOURCE_CHANGED') return projectError('SOURCE_CHANGED', 'The PDF changed during forensic analysis.');
      value.checks.push({ name: 'PDF page layers', status: 'unavailable', detail: 'The PDF pages could not be compared.' });
    } finally {
      await work?.close();
    }
    comparePdfParsers(value, comparison);
  }
  return { ok: true, value };
}

async function runAutomaticMetadata(pass, input, signal) {
  if (pass === 'origin') {
    const result = await metadataDetails(input, 'metadataImportAsset', {}, { signal });
    if (!result.ok) return result;
    const observations = result.value ? await importedFiles.evidence(input.projectId, result.value) : [];
    const recorded = observations.length > 0;
    return { ok: true, value: { recorded, status: {
      status: recorded ? 'ready' : 'unsupported',
      detail: recorded ? 'Import observations are available in the private Origin view.' : 'No import observations are available for this source.',
    } } };
  }
  const readers = await refreshMetadataReaders(input, signal);
  if (!readers.ok) return readers;
  signal.throwIfAborted();
  const saved = await savedMetadataReport(input, pass, undefined, signal);
  if (!saved.ok || saved.value) return saved;
  const reply = pass === 'deep' || pass === 'forensic'
    ? await withPrivacySlot(input, () => pass === 'deep' ? metadataDetails(input, 'metadataDeep', {}, { signal })
      : metadataForensic(input, signal), { signal, background: true })
      : await metadataIntelligence.run({ ...input, language: 'auto', transcribe: true }, signal);
  return publishMetadataReport(input, pass, reply, readers.value[pass], signal);
}

bridge('metadata-forensic', input => metadataAutoScan.foreground(async () => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  await installedMetadata?.ensure().catch(() => {});
  return runMetadataReport(input, 'forensic', () => withPrivacySlot(input, () => metadataForensic(input)));
}));

bridge('metadata-export-recovered', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, resultId, versionId, resourceId } = input;
  if (typeof resourceId !== 'string' || !/^[a-f0-9]{64}$/.test(resourceId)) {
    return projectError('INVALID_INPUT', 'Choose a recovered resource.');
  }
  const name = typeof input.name === 'string' && /^(?:recovered-\d+\.(?:jpg|png|pdf|zip)|revision-\d+\.pdf)$/.test(input.name) ? input.name : 'recovered.bin';
  const selected = await dialog.showSaveDialog(window, { title: 'Export recovered resource', defaultPath: name });
  if (selected.canceled || !selected.filePath) return { ok: true, value: false };
  const stillCurrent = currentAsset(input);
  if (!stillCurrent.ok) return stillCurrent;
  const reply = await core.request({ kind: 'metadataExportRecovered', targetId, resultId, versionId, resourceId, destination: selected.filePath });
  return reply.ok ? { ok: true, value: true } : reply;
});

async function exportMetadataReport(input, kind, title, filename) {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const selected = await dialog.showSaveDialog(window, {
    title, defaultPath: filename,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (selected.canceled || !selected.filePath) return { ok: true, value: false };
  const result = await metadataDetails(input, 'metadataPublicReport', { reportKind: kind });
  if (!result.ok) return result;
  let staging;
  let staged;
  try {
    staging = await mkdtemp(path.join(path.dirname(selected.filePath), '.report-'));
    staged = path.join(staging, 'metadata.json');
    await writeFile(staged, JSON.stringify(result.value, null, 2) + '\n', { flag: 'wx', flush: true });
    await link(staged, selected.filePath);
    return { ok: true, value: true };
  } catch (error) {
    return projectError('PROJECT_IO_ERROR', error.code === 'EEXIST'
      ? 'Choose a new filename for the export.' : 'Could not save the metadata export.');
  } finally {
    if (staged) await unlink(staged).catch(() => {});
    if (staging) await rmdir(staging).catch(() => {});
  }
}

bridge('metadata-export-deep', input =>
  exportMetadataReport(input, 'deep', 'Export inspection summary', 'inspection-summary.json'));
bridge('metadata-export-forensic', input =>
  exportMetadataReport(input, 'forensic', 'Export evidence summary', 'evidence-summary.json'));

bridge('comparison-choices', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, linkId, sourceRevision, offset, limit } = input;
  return core.request({ kind: 'comparisonChoices', targetId, linkId, sourceRevision, offset, limit });
});

bridge('comparison-media', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return core.request({ kind: 'comparisonMedia', targetId: input.targetId, linkId: input.linkId });
}, { observe: false });

function comparisonMediaSelection(input) {
  const { targetId, linkId, sourceRevision, versionId, format } = input;
  return { targetId, linkId, sourceRevision, versionId, format };
}

bridge('comparison-thumbnail', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return assetPreviewForRenderer(await core.request({ kind: 'comparisonThumbnail', selection: comparisonMediaSelection(input) }));
}, { observe: false });

bridge('comparison-media-open', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { projectId, targetId, format } = input;
  const command = { kind: 'exportComparisonMedia', selection: comparisonMediaSelection(input) };
  if (videoFormats.includes(format)) return presentProjectVideo({ ...input, nodeId: targetId }, command, true, input.countFrames === true);
  if (!imageFormats.includes(format)) return projectError('INVALID_INPUT', 'Choose supported media from Comparison.');
  const display = displayImageFormats.includes(format) ? 'png' : format;
  const copy = await copyProjectAsset(projectId, display, destination => core.request({ ...command, destination }));
  if (!copy.ok) return copy;
  if (projectId !== openedProjectId) {
    await assetOpen.discard(copy.value.directory);
    return projectError('PROJECT_CHANGED', 'Open Comparison again.');
  }
  try {
    return { ok: true, value: { src: await assetOpen.presentImage(copy.value) } };
  } catch {
    await assetOpen.discard(copy.value.directory);
    return projectError('OPEN_IO_ERROR', 'Could not open the Comparison image.');
  }
}, { observe: false });

bridge('comparison-status', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return core.request({ kind: 'comparisonStatus', targetId: input.targetId });
});

bridge('comparison-history', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return core.request({ kind: 'comparisonHistory', targetId: input.targetId, before: input.before });
});

bridge('comparison-lines', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, resultId, offset, limit } = input;
  return core.request({ kind: 'comparisonLines', targetId, resultId, offset, limit });
});

bridge('comparison-preview', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, resultId, side } = input;
  return assetPreviewForRenderer(await core.request({ kind: 'comparisonPreview', targetId, resultId, side }));
});

bridge('directory-change', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, baseRevision, change } = input;
  choosingDirectory = true;
  try {
    if (change?.kind === 'delete') {
      if (typeof change.name !== 'string' || !change.name || change.name.length > 240) {
        return projectError('INVALID_INPUT', 'Choose a project file or an empty folder.');
      }
      const confirmed = await confirmFileAction('Delete ' + change.name + '?',
        'This removes the selected file or empty folder. Space Undo does not restore files deleted in Directory.', 'Delete');
      if (!confirmed) return { ok: true, value: false };
    }
    const result = await core.request({ kind: 'directoryChange', nodeId, baseRevision, change });
    return result.ok ? { ok: true, value: true } : result;
  } finally {
    choosingDirectory = false;
  }
});

function editSummary(edit, currentVersion) {
  return edit ? { stale: edit.versionId !== currentVersion } : null;
}

function staleEdit() {
  return projectError('EDIT_COPY_STALE', 'The card has a newer version. Open the copy folder to recover the edited file.');
}

async function confirmFileAction(message, detail, action) {
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning', title: 'Forge', message, detail, buttons: ['Cancel', action], defaultId: 0, cancelId: 0, noLink: true,
  });
  return response === 1;
}

bridge('document-edit-state', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return { ok: true, value: editSummary(documentEdits.get(input), input.versionId) };
}, { needsCore: false });

bridge('open-edit-copy', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  let edit = documentEdits.get(input);
  if (edit && edit.versionId !== input.versionId) return staleEdit();
  const existing = !!edit;
  const { nodeId, versionId } = input;
  choosingDirectory = 'document-editor';
  try {
    const details = await core.request({ kind: 'assetDetails', nodeId, versionId });
    if (!details.ok) return details;
    if (!documentEditorFormat(details.value.format)) return projectError('INVALID_INPUT', 'Edit copy is available for PDF and DOCX.');
    if (!edit) {
      const confirmed = await confirmFileAction('Open a writable copy?', 'Select an installed editor in Windows. Save changes to the copy and return to Forge to import them.', 'Choose editor');
      if (!confirmed) return { ok: true, value: null };
      const workingDirectory = draftProjects.contains(openedDirectory) ? await draftProjects.staging(input.projectId, true) : undefined;
      const prepared = await documentEdits.create(input, details.value.format, destination =>
        core.request({ kind: 'exportAsset', nodeId, versionId, destination }), workingDirectory);
      if (!prepared.ok) return prepared;
      edit = prepared.value;
    }
    const file = await documentEdits.source(edit);
    const chooser = fixtureMode && globalThis.forgeQualification?.chooseDocumentEditor;
    const selection = chooser ? await chooser(file) : await chooseDocumentEditor(coreExecutable, window, file);
    if (selection.outcome === 'chosen') return { ok: true, value: editSummary(edit, versionId) };
    if (!existing) await documentEdits.discard(edit);
    if (selection.outcome === 'canceled') return { ok: true, value: null };
    const failure = selection.windowsFailure;
    const detail = failure
      ? (failure.operation === 'initialize' ? 'Windows editor selection setup' : 'The Windows editor chooser') +
        ' returned ' + failure.hresult + '. '
      : '';
    const retry = existing
      ? 'Use Open copy folder to recover your working file.'
      : 'Try Edit copy again, or edit a downloaded copy and use Replace file.';
    return projectError('EDITOR_UNAVAILABLE', 'Windows could not open an editor. ' + detail + retry);
  } catch {
    return projectError('EDIT_COPY_IO_ERROR', 'Forge could not prepare or open the edit copy. Check its folder and try again.');
  } finally {
    choosingDirectory = false;
  }
});

bridge('import-edit-copy', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const edit = documentEdits.get(input);
  if (!edit) return projectError('EDIT_COPY_UNAVAILABLE', 'Open an edit copy before importing changes.');
  if (edit.versionId !== input.versionId) return staleEdit();
  choosingDirectory = true;
  try {
    const confirmed = await confirmFileAction('Import saved changes?', 'Save and close the copy in the editor first. Forge will validate it and create a new version on this card.', 'Import new version');
    if (!confirmed) return { ok: true, value: null };
    const source = await documentEdits.source(edit);
    const result = await core.request({ kind: 'importEditedDocument', request: {
      operationId: input.operationId, baseRevision: input.baseRevision, nodeId: edit.nodeId, versionId: edit.versionId, source,
    } });
    if (result.ok) await importedFiles.forget(edit.nodeId).catch(() => {});
    return result;
  } catch {
    return projectError('EDIT_COPY_IO_ERROR', 'Forge could not read the edit copy. Save and close it in the editor and try again.');
  } finally {
    choosingDirectory = false;
  }
});

bridge('reveal-edit-copy', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const edit = documentEdits.get(input);
  if (!edit) return projectError('EDIT_COPY_UNAVAILABLE', 'The edit copy is unavailable.');
  try {
    const error = await shell.openPath(await documentEdits.folder(edit));
    if (!error) return { ok: true, value: null };
  } catch {
    // Report filesystem and shell failures consistently without disclosing the working path.
  }
  return projectError('EDIT_COPY_IO_ERROR', 'Windows could not open the copy folder.');
}, { needsCore: false });

bridge('discard-edit-copy', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const edit = documentEdits.get(input);
  if (!edit) return { ok: true, value: false };
  choosingDirectory = true;
  try {
    const confirmed = await confirmFileAction('Discard the edit copy?', 'This removes the working copy and its unimported changes. Project versions are preserved.', 'Discard copy');
    if (!confirmed) return { ok: true, value: false };
    await documentEdits.discard(edit);
    return { ok: true, value: true };
  } catch {
    return projectError('EDIT_COPY_IO_ERROR', 'Forge could not remove the copy. Close it in the editor and try again.');
  } finally {
    choosingDirectory = false;
  }
}, { needsCore: false });

bridge('preview-asset', async input => {
  if (input?.videoFrame === true) {
    const current = currentAsset(input);
    if (!current.ok) return current;
    const { projectId, nodeId, versionId } = input;
    const details = await coreRequestWhenAvailable(input, { kind: 'assetDetails', nodeId, versionId });
    if (!details.ok) return details;
    const { format } = details.value;
    if (!videoFormats.includes(format)) return projectError('INVALID_INPUT', 'Choose a video file for the first frame.');
    const copy = await copyProjectAsset(projectId, format, destination =>
      coreRequestWhenAvailable(input, { kind: 'exportAsset', nodeId, versionId, destination }));
    if (!copy.ok) return copy;
    try {
      const destination = path.join(copy.value.directory, 'layout-frame.png');
      await runWorkflowMedia(layoutRasterArguments(copy.value.file, destination, true), copy.value.directory);
      if (projectId !== openedProjectId) return projectError('PROJECT_CHANGED', 'Open the file again.');
      return assetPreviewForRenderer({ ok: true, value: { kind: 'image', png: await readFile(destination) } });
    } catch {
      return projectError('VIDEO_UNAVAILABLE', 'Forge could not prepare the first video frame.');
    } finally {
      await assetOpen.discard(copy.value.directory);
    }
  }
  const result = await coreRequestWhenAvailable(input, { kind: 'previewAsset', nodeId: input?.nodeId, versionId: input?.versionId });
  return assetPreviewForRenderer(result);
});

bridge('html-preview', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { projectId, nodeId, versionId } = input;
  const details = await coreRequestWhenAvailable(input, { kind: 'assetDetails', nodeId, versionId });
  if (!details.ok) return details;
  if (details.value.format !== 'html') return projectError('INVALID_INPUT', 'Choose an HTML file.');
  const directory = openedDirectory;
  const copy = await copyProjectAsset(projectId, 'html', destination =>
    coreRequestWhenAvailable(input, { kind: 'exportViewerAsset', nodeId, versionId, destination }));
  if (!copy.ok) return copy;
  if (projectId !== openedProjectId || directory !== openedDirectory) {
    await assetOpen.discard(copy.value.directory);
    return projectError('PROJECT_CHANGED', 'Open the HTML file again.');
  }
  const src = htmlPreviews.open(projectId, copy.value, details.value.bytes);
  if (!src) await assetOpen.discard(copy.value.directory);
  return src ? { ok: true, value: src } : projectError('CORE_BUSY', 'Close an HTML preview to open another.');
});

bridge('html-release', async src => {
  await htmlPreviews.release(src);
  return { ok: true, value: true };
}, { needsCore: false, observe: false });

const layoutMaskJobs = new Set();
bridge('layout-auto-mask', async input => {
  if (input.agentRequestId && !agents.authorized(input.agentRequestId, 'analyze_node')) return projectError('FORBIDDEN', 'Agent access ended.');
  const state = currentAsset(input);
  if (!state.ok) return state;
  const { projectId, nodeId, versionId } = input;
  const initial = await coreRequestWhenAvailable(input, { kind: 'view', renderEditorOutputs: false });
  if (!initial.ok) return initial;
  const layout = initial.value.space.nodes.find(node => node.id === nodeId && node.content.typeId === 'forge.layout');
  if (!layout || !JSON.parse(layout.content.payload).layoutImports?.some(item => item.versionId === versionId)) {
    return projectError('INVALID_INPUT', 'Choose an image from this Framework’s imported files.');
  }
  const details = await coreRequestWhenAvailable(input, { kind: 'assetDetails', nodeId, versionId });
  if (!details.ok) return details;
  const source = details.value;
  if (!layoutImageFormats.includes(source.format)) return projectError('INVALID_INPUT', 'Choose an image for Auto Mask.');
  const key = JSON.stringify([projectId, nodeId, versionId]);
  if (layoutMaskJobs.has(key)) return projectError('PROJECT_BUSY', 'Auto Mask is already running for this image.');
  const directory = openedDirectory;
  const format = displayImageFormats.includes(source.format) ? 'png' : source.format;
  layoutMaskJobs.add(key);
  let copy;
  let releaseWorkflow;
  let operation;
  try {
    copy = await copyProjectAsset(projectId, format, destination =>
      coreRequestWhenAvailable(input, { kind: 'exportViewerAsset', nodeId, versionId, destination }));
    if (!copy.ok) return copy;
    const name = path.parse(source.name).name.slice(0, 80).trim() || 'Image';
    const output = path.join(copy.value.directory, name + ' - Auto Mask.png');
    let raster = copy.value.file;
    if (vectorFormats.includes(source.format)) {
      raster = path.join(copy.value.directory, 'auto-mask-input.png');
      const image = await layoutImage({ file: copy.value.file, format }, copy.value.directory, rendererDirectory, true);
      await rasterizeLayoutArtwork(image, raster, copy.value.directory);
    }
    await components.cutout(raster, output);
    if (openedProjectId !== projectId || openedDirectory !== directory) {
      return projectError('PROJECT_CHANGED', 'Open the same Framework to apply Auto Mask.');
    }
    if (activeImport || choosingDirectory) return projectError('PROJECT_BUSY', 'Finish the current import before applying Auto Mask.');
    operation = { projectId, operationId: randomUUID(), committing: true, cancelRequested: false };
    activeImport = operation;
    releaseWorkflow = await workflow.reserveImport();
    const current = await core.request({ kind: 'view', renderEditorOutputs: false });
    if (!current.ok) return current;
    return await core.request({ kind: 'importAssets', galleryId: nodeId,
      request: { operationId: operation.operationId, baseRevision: current.value.revision, paths: [output], position: { x: 0, y: 0 } } });
  } catch (error) {
    return projectError('LAYOUT_AUTO_MASK_FAILED', error.message);
  } finally {
    if (copy?.ok) await assetOpen.discard(copy.value.directory);
    if (operation && activeImport === operation) activeImport = undefined;
    releaseWorkflow?.();
    layoutMaskJobs.delete(key);
  }
});

bridge('layout-input-preview', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { projectId, targetId, linkId, sourceRevision, versionId, format } = input;
  if (!layoutMediaFormats.includes(format)) return projectError('INVALID_INPUT', 'Choose an image or video for Framework.');
  const displayImage = displayImageFormats.includes(format);
  const stagedFormat = displayImage ? 'png' : format;
  const copy = await copyProjectAsset(projectId, stagedFormat, destination =>
    coreRequestWhenAvailable(input, { kind: 'exportLinkedWorkflowFile', targetId, linkId, sourceRevision, versionId, destination, displayImage }));
  if (!copy.ok) return copy;
  try {
    const image = await layoutImage({ file: copy.value.file, format: stagedFormat }, copy.value.directory, rendererDirectory);
    if (projectId !== openedProjectId) return projectError('PROJECT_CHANGED', 'Open the file again.');
    return { ok: true, value: { kind: 'image', src: image.src } };
  } catch (error) {
    return projectError('LAYOUT_PREVIEW_FAILED', error.message);
  } finally { await assetOpen.discard(copy.value.directory); }
}, { observe: false });

bridge('pool-contents', input => coreRequestWhenAvailable(input, { kind: 'poolContents', nodeId: input?.nodeId }));
bridge('file-filter-ports', input => coreRequestWhenAvailable(input, { kind: 'fileFilterPorts' }));
bridge('office-pages', input => coreRequestWhenAvailable(input, { kind: 'officePages', nodeId: input?.nodeId, versionId: input?.versionId }));
bridge('viewer-table', input => coreRequestWhenAvailable(input, { kind: 'viewerTable', nodeId: input?.nodeId,
  versionId: input?.versionId, sheet: input?.sheet, row: input?.row, column: input?.column }), { observe: false });
bridge('viewer-excerpt', async input => {
  if (input?.docxPage === true) {
    const details = await coreRequestWhenAvailable(input, { kind: 'viewerDetails', nodeId: input.nodeId, versionId: input.versionId });
    if (!details.ok) return details;
    if (details.value.format === 'docx' && details.value.bytes <= docxPreviewLimit) {
      const result = await projectDocxThumbnail(input.projectId + ':' + input.versionId, async () => {
        const copy = await copyProjectAsset(input.projectId, 'docx', destination =>
          coreRequestWhenAvailable(input, { kind: 'exportViewerAsset', nodeId: input.nodeId, versionId: input.versionId, destination }));
        return copy.ok ? { ok: true, value: { ...copy.value, dispose: () => assetOpen.discard(copy.value.directory) } } : copy;
      });
      if (!result.ok || result.value) return result;
    }
  }
  const result = await coreRequestWhenAvailable(input, { kind: 'viewerExcerpt', nodeId: input?.nodeId, versionId: input?.versionId });
  return result.ok && result.value ? assetPreviewForRenderer(result) : result;
});
const projectDocxThumbnail = (key, prepare) => docxThumbnail(rendererDirectory, key, prepare);
const viewerMediaMime = new Map([
  ['pdf', 'application/pdf'], ['ai', 'application/pdf'],
  ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['gif', 'image/gif'], ['webp', 'image/webp'],
  ['txt', 'text/plain'], ['md', 'text/plain'], ['json', 'application/json'],
  ['wav', 'audio/wav'], ['mp3', 'audio/mpeg'], ['flac', 'audio/flac'],
  ['aac', 'audio/aac'], ['m4a', 'audio/mp4'],
]);
bridge('copy-asset-image', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, versionId, projectId } = input;
  const directory = openedDirectory;
  const copy = await copyProjectAsset(projectId, 'png', destination =>
    coreRequestWhenAvailable(input, { kind: 'exportViewerAsset', nodeId, versionId, destination, asImage: true }));
  if (!copy.ok) return copy;
  try {
    const png = await readFile(copy.value.file);
    if (projectId !== openedProjectId || directory !== openedDirectory) {
      return projectError('PROJECT_CHANGED', 'Open the image again before copying.');
    }
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
    return { ok: true, value: true };
  } catch {
    return projectError('CLIPBOARD_UNAVAILABLE', 'Forge could not write the image to the system clipboard.');
  } finally {
    await assetOpen.discard(copy.value.directory);
  }
});

bridge('viewer-asset', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, versionId, projectId } = input;
  const directory = openedDirectory;
  const details = await coreRequestWhenAvailable(input, { kind: 'viewerDetails', nodeId, versionId });
  if (!details.ok) return details;
  const { format } = details.value;
  const mime = viewerMediaMime.get(format);
  const office = !mime && officeRenderer(format);
  if (!office && !mime && !imageFormats.includes(format)) return projectError('VIEWER_UNAVAILABLE', 'This file has no visual preview.');
  const displayFormat = displayImageFormats.includes(format) ? 'png' : format;
  const copy = await copyProjectAsset(projectId, displayFormat, destination =>
    coreRequestWhenAvailable(input, { kind: 'exportViewerAsset', nodeId, versionId, destination }));
  if (!copy.ok) return copy;
  try {
    const rendering = office ? await renderOfficePdf(office, copy.value, await projectWorkingDirectory(projectId, tmpdir())) : undefined;
    if (projectId !== openedProjectId || directory !== openedDirectory) {
      await assetOpen.discard(copy.value.directory);
      return projectError('PROJECT_CHANGED', 'Open the file again.');
    }
    if (rendering) {
      const src = await assetOpen.presentViewerMedia({ ...copy.value, file: rendering.file }, 'application/pdf', nodeId);
      return { ok: true, value: { src, media: true, pdf: true, bytes: rendering.bytes } };
    }
    const useCompatibleAudio = input.audioCompatibility === true && mime?.startsWith('audio/');
    const samples = useCompatibleAudio ? await compatibleAudio({ ...copy.value, mime }) : copy.value;
    const src = mime ? await assetOpen.presentViewerMedia(samples, useCompatibleAudio ? 'audio/flac' : mime, nodeId)
      : await assetOpen.presentImage({ ...copy.value, editorPixels: input.editorPixels === true }, true);
    return { ok: true, value: { src, media: Boolean(mime), bytes: details.value.bytes } };
  } catch (error) {
    await assetOpen.discard(copy.value.directory);
    throw error;
  }
});

bridge('live-editor-open', input => {
  const current = currentAsset(input);
  return current.ok ? liveEditors.open(input) : current;
});

bridge('live-editor-update', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  if (input.agentRequestId && !agents.authorized(input.agentRequestId, 'edit_python') &&
      !(agents.authorized(input.agentRequestId, 'editor_action') && ['media', 'table', 'text', 'selectClip', 'document'].includes(input.change?.kind))) return projectError('FORBIDDEN', 'Agent access ended.');
  if (input.change?.kind !== 'renderVideo') return liveEditors.update(input);
  const key = input.projectId + ':' + input.nodeId + ':' + input.versionId;
  const running = editorRenderRequests.get(key);
  if (running) return running;
  const pending = workflow.run(input.projectId, input.nodeId, 'Manual', undefined, input.versionId).then(reply => {
    if (!reply.ok) return reply;
    const { editorRender, editorRenderError } = reply.value;
    return editorRender ? { ok: true, value: editorRender }
      : projectError('EDITOR_RENDER', editorRenderError ?? 'Could not render the video.');
  }).finally(() => editorRenderRequests.delete(key));
  editorRenderRequests.set(key, pending);
  return pending;
});

bridge('live-editor-scope-output', input => {
  const current = currentAsset(input);
  return current.ok ? liveEditors.scopeOutput(input) : current;
}, { observe: false });

bridge('live-editor-card-preview', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  if (input.docxPage === true) {
    const picture = await liveEditors.cardDocx(input, projectDocxThumbnail);
    if (!picture.ok || picture.value) return picture;
  }
  if (input.photo === true) return liveEditors.cardPhoto(input);
  const result = input.video === true ? await liveEditors.cardVideo(input) :
    await coreRequestWhenAvailable(input, { kind: 'liveEditorExcerpt', id: input.nodeId, version: input.versionId });
  return result.ok && result.value ? assetPreviewForRenderer(result) : result;
}, { observe: false });

function assetPreviewForRenderer(result) {
  if (!result.ok || result.value.kind !== 'image') return result;
  const png = Buffer.from(result.value.png).toString('base64');
  return { ok: true, value: { kind: 'image', src: 'data:image/png;base64,' + png } };
}

bridge('open-asset', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { projectId, nodeId, versionId } = input;
  choosingDirectory = true;
  try {
    const details = await core.request({ kind: 'assetDetails', nodeId, versionId });
    if (!details.ok) return details;
    const { format } = details.value;
    if (format === 'exe' || format === 'dll') {
      return projectError('VIEWER_UNAVAILABLE', 'Use Download original for executable files and libraries.');
    }
    const copy = await copyProjectAsset(projectId, format, destination => core.request({ kind: 'exportAsset', nodeId, versionId, destination }));
    if (!copy.ok) return copy;
    if (copy.value.mime) {
      const src = await assetOpen.presentImage(copy.value);
      return { ok: true, value: { kind: 'image', src } };
    }
    const opened = await shell.openPath(copy.value.file).then(error => !error, () => false);
    if (!opened) {
      await assetOpen.discard(copy.value.directory);
      return projectError('VIEWER_UNAVAILABLE', 'Windows could not open the file. Set a default app for this format or download the original.');
    }
    assetOpen.keepDocument(copy.value.directory);
    return { ok: true, value: { kind: 'external' } };
  } catch {
    return projectError('OPEN_IO_ERROR', 'Forge could not prepare the file for opening.');
  } finally {
    choosingDirectory = false;
  }
});

async function openScopePixels(input, command, render) {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const directory = openedDirectory;
  const copy = await copyProjectAsset(input.projectId, 'rgba', render ?? (destination =>
    coreRequestWhenAvailable(input, { ...command, destination })));
  if (!copy.ok) return copy;
  if (input.projectId !== openedProjectId || directory !== openedDirectory) {
    await assetOpen.discard(copy.value.directory);
    return projectError('PROJECT_CHANGED', 'The image source changed.');
  }
  const src = await assetOpen.presentImage({ ...copy.value, mime: 'application/octet-stream' }, true, pixelsScheme);
  return { ok: true, value: { src } };
}

const scopeSampleMode = input => ['fullDisplay', 'exposure', 'native'].includes(input?.sampleMode) ? input.sampleMode : 'display';

bridge('scope-pixels', input => openScopePixels(input, {
  kind: 'exportScopePixels', nodeId: input?.nodeId, versionId: input?.versionId, sampleMode: scopeSampleMode(input),
}));
bridge('pipeline-scope-pixels', input => {
  const { draft, scopeId } = input ?? {};
  const directory = openedDirectory;
  if (draft !== undefined && !validPipelineDraft(draft)) return pipelineDraftLimit();
  return openScopePixels(input, {
    kind: 'exportPipelineScopePixels', targetId: input?.targetId, scopeId, sampleMode: scopeSampleMode(input),
  }, draft && (destination => renderPipelinePreview({ ...input, viewId: scopeId, previewEdge: 1536 }, destination, directory, true)));
});

bridge('monitor-backend', input => {
  if (input?.projectId && input.projectId === openedProjectId) diagnostics.monitorBackend(input);
  return { ok: true, value: null };
}, { needsCore: false, observe: false });

bridge('release-image', async src => {
  await assetOpen.releaseImage(src);
  return { ok: true, value: null };
}, { needsCore: false });

bridge('read-asset-text', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return core.request({ kind: 'readAssetText', nodeId: input.nodeId, versionId: input.versionId });
});

bridge('editor-open-image', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { projectId, nodeId, versionId } = input;
  const details = await core.request({ kind: 'assetDetails', nodeId, versionId });
  if (!details.ok) return details;
  const { format } = details.value;
  if (format !== 'jpeg' && format !== 'png') {
    return projectError('VIEWER_UNAVAILABLE', 'Editor accepts JPG and PNG images.');
  }
  const copy = await copyProjectAsset(projectId, format, destination => core.request({ kind: 'exportAsset', nodeId, versionId, destination }));
  if (!copy.ok) return copy;
  if (projectId !== openedProjectId) {
    await assetOpen.discard(copy.value.directory);
    return projectError('PROJECT_CHANGED', 'The image source changed.');
  }
  return { ok: true, value: { src: await assetOpen.presentImage(copy.value, true) } };
});

bridge('editor-image-dimensions', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, versionId } = input;
  return core.request({ kind: 'editorImageDimensions', nodeId, versionId });
});

bridge('editor-fonts', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  return core.request({ kind: 'editorFonts' });
});

bridge('editor-corrector-scopes', input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, correctorId } = input;
  return core.request({ kind: 'editorCorrectorScopes', targetId, correctorId });
}, { observe: false });

bridge('editor-curves-input', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, curvesId, colorSpace, at } = input;
  const result = await core.request({ kind: 'editorCurvesInput', targetId, curvesId, colorSpace, at });
  const active = currentAsset(input);
  if (!active.ok) return active;
  return result.ok && result.value ? assetPreviewForRenderer(result) : result;
}, { observe: false });

bridge('pipeline-batch', async input => {
  if (input.agentRequestId && !agents.authorized(input.agentRequestId, 'run_pipeline_batch')) return projectError('FORBIDDEN', 'Agent access ended.');
  const current = currentAsset(input);
  if (!current.ok) return current;
  const result = await components.track('sam3', () =>
    core.request({ kind: 'runPipelineBatch', id: input.nodeId, operationId: input.operationId, baseRevision: input.baseRevision }));
  if (!result.ok || input.projectId !== openedProjectId) return result;
  return core.request({ kind: 'view' });
});

bridge('pipeline-source-info', input => {
  const current = currentAsset(input);
  return current.ok ? core.request({ kind: 'pipelineSourceInfo', nodeId: input.nodeId, versionId: input.versionId }) : current;
});

function validPipelineDraft(draft) {
  return draft && typeof draft === 'object' && Buffer.byteLength(JSON.stringify(draft)) <= 512 * 1024;
}

function pipelineDraftLimit() {
  return projectError('INVALID_INPUT', 'The Pipeline preview exceeds the canvas limit.');
}

function renderPipelinePreview(input, destination, directory, scope = false) {
  const { projectId, targetId, viewId, draft, previewEdge, inputPort } = input;
  const key = JSON.stringify([projectId, targetId, viewId, inputPort, scope ? scopeSampleMode(input) : null]);
  const ticket = Symbol();
  pipelinePreviewRequests.set(key, ticket);
  const render = pipelinePreviewQueue.then(() => {
    if (pipelinePreviewRequests.get(key) !== ticket) return projectError('PREVIEW_SUPERSEDED', 'A newer preview was requested.');
    const current = currentAsset(input);
    if (!current.ok) return current;
    if (directory !== openedDirectory) return projectError('PROJECT_CHANGED', 'The image source changed.');
    if (!pipelinePreviewCore?.pid) pipelinePreviewCore = new CoreClient(coreExecutable);
    return components.track('sam3', () => pipelinePreviewCore.request({
      kind: 'exportPipelineDraft', directory, projectId, targetId, viewId, destination, draft, hardwareAcceleration, inputPort,
      previewEdge: Number.isInteger(previewEdge) ? Math.max(128, Math.min(2304, previewEdge)) : undefined, scope, sampleMode: scopeSampleMode(input),
    }));
  });
  pipelinePreviewQueue = render.catch(() => {});
  return render.finally(() => {
    if (pipelinePreviewRequests.get(key) === ticket) pipelinePreviewRequests.delete(key);
  });
}

bridge('editor-open-canvas-image', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { projectId, targetId, viewId, draft, inputPort } = input;
  if (draft !== undefined && !validPipelineDraft(draft)) return pipelineDraftLimit();
  if (inputPort !== undefined && (!draft || !['image', 'reference', 'depth'].includes(inputPort))) {
    return projectError('INVALID_INPUT', 'Choose an input on the Pipeline preview.');
  }
  const directory = openedDirectory;
  let frame;
  const copy = await copyProjectAsset(projectId, 'png', async destination => {
    if (!draft) return components.track('sam3', () =>
      coreRequestWhenAvailable(input, { kind: 'exportEditorCanvasImage', targetId, viewId, destination }));
    const rendered = await renderPipelinePreview(input, destination, directory);
    if (rendered.ok) frame = rendered.value ?? undefined;
    return rendered;
  });
  if (!copy.ok) return copy;
  if (projectId !== openedProjectId || directory !== openedDirectory) {
    await assetOpen.discard(copy.value.directory);
    return projectError('PROJECT_CHANGED', 'The image source changed.');
  }
  return { ok: true, value: { src: await assetOpen.presentImage({ ...copy.value, editorPixels: input.pixelReadable === true }, true), frame } };
});

bridge('edit-text-asset', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, versionId, baseRevision, operationId, text } = input;
  if (typeof text !== 'string' || !text.isWellFormed()) {
    return projectError('INVALID_INPUT', 'Enter valid UTF-8 text.');
  }
  if (Buffer.byteLength(text, 'utf8') > 256 * 1024) {
    return projectError('INVALID_INPUT', 'The text exceeds the 256 KiB editor limit.');
  }
  const result = await core.request({ kind: 'editTextAsset', request: { nodeId, versionId, baseRevision, operationId, text } });
  if (result.ok) await importedFiles.forget(nodeId).catch(() => {});
  return result;
});

bridge('download-asset', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, versionId } = input;
  choosingDirectory = true;
  try {
    const details = await core.request({ kind: 'assetDetails', nodeId, versionId });
    if (!details.ok) return details;
    const { name, format } = details.value;
    const selection = await dialog.showSaveDialog(window, {
      title: 'Download original file',
      defaultPath: path.join(app.getPath('downloads'), name),
      filters: [assetFilter(format)],
    });
    if (selection.canceled) return { ok: true, value: false };
    const result = await core.request({ kind: 'exportAsset', nodeId, versionId, destination: selection.filePath });
    return result.ok ? { ok: true, value: true } : result;
  } finally {
    choosingDirectory = false;
  }
});

bridge('replace-asset', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { nodeId, versionId, baseRevision, operationId } = input;
  choosingDirectory = true;
  try {
    const details = await core.request({ kind: 'assetDetails', nodeId, versionId });
    if (!details.ok) return details;
    const selected = await dialog.showOpenDialog(window, {
      title: 'Replace file', properties: ['openFile'], filters: [assetFilter(details.value.format)],
    });
    if (selected.canceled) return { ok: true, value: null };
    if (!validImportPaths(selected.filePaths) || selected.filePaths.length !== 1) {
      return projectError('INVALID_INPUT', 'Choose one local file.');
    }
    const replaced = await core.request({ kind: 'replaceAsset', request: { nodeId, versionId, baseRevision, operationId, source: selected.filePaths[0] } });
    if (replaced.ok) {
      await importedFiles.forget(nodeId).catch(() => {});
      await assetOpen.invalidateVideos(nodeId);
    }
    return replaced;
  } finally {
    choosingDirectory = false;
  }
});

const siteIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const cinemaType = 'forge.cinema-viewer';
const siteNodeType = type => type === 'forge.site' || type === cinemaType;
const sourcePreviews = new Map();
const sourceCaptures = new Map();
const sourceGateStatus = new Map();
const sourceGateWrites = new Map();
let sourceRouteGeneration = 0;
const inspectingLinks = new Map();
const inspectionSessions = new Map();
const inspectionReads = new Map();
const sourceApprovals = new Map();
const blockedHostsPath = path.join(app.getPath('userData'), 'blocked-hosts.txt');
function setBlockedHosts(hosts) {
  profileBlockedHosts.clear();
  for (const host of hosts) profileBlockedHosts.add(host);
}
if (existsSync(blockedHostsPath)) setBlockedHosts(parseBlockedHosts(readFileSync(blockedHostsPath, 'utf8')));

bridge('blocked-hosts', () => ({ ok: true, value: [...profileBlockedHosts].join('\n') }), { needsCore: false, observe: false });
bridge('save-blocked-hosts', async text => {
  let hosts;
  try { hosts = parseBlockedHosts(text); }
  catch { return projectError('INVALID_INPUT', 'Enter one valid domain per line, up to 32 KiB.'); }
  const staged = blockedHostsPath + '-' + randomUUID() + '.tmp';
  try {
    await writeFile(staged, [...hosts].join('\n'), { flag: 'wx', mode: 0o600 });
    await rename(staged, blockedHostsPath);
    setBlockedHosts(hosts);
    const manual = [...inspectionSessions.entries()].filter(([, session]) => session.manual);
    invalidateSourceRoutes();
    for (const [id, session] of manual) {
      const rows = session.urls.map(raw => localReport(raw, { ...linkOptions, expected: session.expected,
        expectedObject: session.expectedObject, source: 'manual' }));
      inspectionSessions.set(id, { ...session, context: randomUUID(), rows, controller: undefined, logged: false, started: performance.now(),
        key: JSON.stringify([session.urls, session.expected, session.expectedObject, session.origin, [], session.sourceRevision, sourceRouteGeneration]) });
    }
    if (!window.isDestroyed()) window.webContents.send('forge:link:policy');
    for (const browser of siteBrowsers.values()) browser.refreshPolicy();
    return { ok: true, value: [...hosts].join('\n') };
  } catch {
    await unlink(staged).catch(() => {});
    return projectError('INVALID_INPUT', 'Could not save the local host list.');
  }
}, { needsCore: false });
const linkInspectionType = 'forge.link-inspection';
const linkOptions = { fixture: fixtureMode && Boolean(process.env.FORGE_FIXTURE_CERTIFICATE_FINGERPRINT) };

bridge('check-link', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  if (input.agentRequestId && !agents.authorized(input.agentRequestId, 'check_link')) {
    return projectError('FORBIDDEN', 'Agent access ended.');
  }
  const started = performance.now();
  if ([input.expected, input.expectedObject].some(field => field !== undefined && (typeof field !== 'string' || field.length > 255))) {
    return projectError('INVALID_INPUT', 'Use an expected host or repository name.');
  }
  const value = localReport(input.address, { ...linkOptions, expected: input.expected, expectedObject: input.expectedObject });
  if (input.agentRequestId) {
    const report = publicReport(value);
    const warning = await recordLinkActivity(diagnostics, openedDirectory, { projectId: input.projectId,
      action: 'local', rows: [report], runId: value.runId, started, client: agents.client(input.agentRequestId) });
    return { ok: true, value: { ...report, unicode: value.unicode, sensitive: value.sensitive, historyWarning: warning } };
  }
  if (input.sourceId && siteIdPattern.test(input.sourceId)) {
    sourceApprovals.delete(input.sourceId);
    if (value.level === 'yellow') {
      value.approval = randomUUID();
      sourceApprovals.set(input.sourceId, { id: value.approval, address: value.address, expires: Date.now() + 60000 });
    }
    void diagnostics.linkInspection(input.projectId, input.sourceId, value.level);
  }
  return { ok: true, value };
}, { observe: false });

function inspectionValue(context, revision, agent = false) {
  const { urls, sourceRevision, rows } = context;
  const visible = agent ? [] : rows.map(({ capture, ...row }) => row);
  return { urls: agent ? [] : urls, sourceRevision, revision, rows: visible, report: rows.map(publicReport), context: context.context };
}

bridge('link-inspection', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { targetId, address, expected, expectedObject } = input;
  const readOnly = !!input.agentRequestId;
  const started = performance.now();
  const agent = input.agentRequestId;
  if (agent && !agents.authorized(agent, 'analyze_node') && !agents.authorized(agent, 'inspect_node')) {
    return projectError('FORBIDDEN', 'Agent access ended.');
  }
  const readId = randomUUID();
  if (!readOnly) inspectionReads.set(targetId, readId);
  const result = await coreRequestWhenAvailable(input, { kind: 'linkInspectionInputs', id: targetId });
  if (!result.ok) return result;
  if (!readOnly && inspectionReads.get(targetId) !== readId) return projectError('SOURCE_CHANGED', 'The link changed.');
  const { urls, sourceRevision, revision, origins } = result.value;
  if (address !== undefined && (urls.length || typeof address !== 'string' || address.length > 4096) ||
      [expected, expectedObject].some(value => value !== undefined && (typeof value !== 'string' || value.length > 255))) {
    return projectError('INVALID_INPUT', 'Inspect one address or use connected links.');
  }
  const selected = address === undefined ? urls : address ? [address] : [];
  const previous = inspectionSessions.get(targetId);
  if (agent && !agents.client(agent)) return projectError('FORBIDDEN', 'Agent access ended.');
  if (agent && agents.authorized(agent, 'inspect_node') && previous?.sourceRevision === sourceRevision) {
    const value = inspectionValue(previous, revision, true);
    await recordLinkActivity(diagnostics, openedDirectory, { projectId: input.projectId, nodeId: targetId,
      action: 'read', rows: value.report, runId: agent, started, client: agents.client(agent) });
    return { ok: true, value };
  }
  if (!readOnly && previous && previous.sourceRevision === sourceRevision && address === undefined && !urls.length && previous.manual) {
    return { ok: true, value: inspectionValue(previous, revision) };
  }
  const key = JSON.stringify([selected, expected, expectedObject, input.origin, origins, sourceRevision, sourceRouteGeneration]);
  if (!readOnly && previous?.key === key) return { ok: true, value: inspectionValue(previous, revision) };
  if (!readOnly) previous?.controller?.abort();
  const rows = selected.map((raw, index) => localReport(raw, { ...linkOptions, expected, expectedObject,
    source: address === undefined ? origins?.[index] ?? 'linked' : 'manual' }));
  const context = { key, context: randomUUID(), sourceRevision, urls: selected, rows, expected, started,
    expectedObject, origin: input.origin, manual: address !== undefined };
  if (!readOnly) inspectionSessions.set(targetId, context);
  const value = inspectionValue(context, revision, readOnly);
  if (agent && !input.deep) {
    const action = agents.authorized(agent, 'inspect_node') ? 'read' : 'local';
    value.historyWarning = await recordLinkActivity(diagnostics, openedDirectory, { projectId: input.projectId, nodeId: targetId,
      action, rows: value.report, runId: agent, started, client: agents.client(agent) });
  }
  return { ok: true, value };
}, { observe: false });

bridge('link-inspection-cancel', input => {
  inspectingLinks.get(input?.runId)?.abort();
  return { ok: true, value: true };
}, { needsCore: false, observe: false });

bridge('link-inspection-run', async input => {
  const current = currentAsset(input);
  if (!current.ok) return current;
  const { projectId, targetId, runId, sourceRevision, index, address, operation = 'visit' } = input;
  const context = inspectionSessions.get(targetId);
  if (input.agentRequestId || !context || input.context !== context.context) {
    if (agents.authorized(input.agentRequestId, 'analyze_node')) {
      await recordLinkActivity(diagnostics, openedDirectory, { projectId, nodeId: targetId, action: 'visit',
        runId: input.agentRequestId, started: performance.now(), client: agents.client(input.agentRequestId),
        outcome: 'denied', errorCode: 'LINK_CONSENT_REQUIRED' });
    }
    return projectError('consent_required', 'Approve this operation in Link Inspection.');
  }
  if (context.urls[index] !== address || !['visit', 'catalog', 'repository', 'qr'].includes(operation)) {
    return projectError('SOURCE_CHANGED', 'The link or operation changed.');
  }
  if (context.controller) return projectError('PROJECT_BUSY', 'Wait for the active link inspection.');
  if (!siteIdPattern.test(runId ?? '') || inspectingLinks.size >= 2 || inspectingLinks.has(runId)) {
    return projectError('PROJECT_BUSY', 'Wait for the active link inspection.');
  }
  const controller = new AbortController();
  inspectingLinks.set(runId, controller);
  context.controller = controller;
  const started = performance.now();
  const activity = { projectId, nodeId: targetId, action: operation, runId, started };
  const directory = openedDirectory;
  try {
    const read = () => coreRequestWhenAvailable(input, { kind: 'linkInspectionInputs', id: targetId });
    const result = await read();
    if (!result.ok) return result;
    const { urls } = result.value;
    if (result.value.sourceRevision !== sourceRevision || !Number.isInteger(index) || index < 0 ||
        (urls.length ? urls[index] !== address : index !== 0) || typeof address !== 'string') {
      return projectError('SOURCE_CHANGED', 'The link input changed. Check it again.');
    }
    const upstream = [];
    if (urls.length) {
      const graph = await readSources(projectId, targetId, linkInspectionType);
      if (!graph) return projectError('SOURCE_CHANGED', 'The link input changed.');
      for (const [id, node] of graph.nodes) {
        if (node.typeId !== sourcesType && node.typeId !== 'forge.site') continue;
        const entry = await sourceEntry(projectId, targetId, id, address, graph);
        if (!entry) continue;
        const connections = [...entry.upstream];
        if (!entry.linked) {
          const local = new SiteProfileState(undefined, path.join(app.getPath('userData'), 'Source preferences', entry.sourceKey));
          connections.push({ required: local.proxyRequired, link: local.proxy });
        }
        const hops = connections.filter(hop => hop.required);
        if (hops.length > 0 && upstream.length > 0 && JSON.stringify(hops) !== JSON.stringify(upstream)) {
          return projectError('WEB_PROXY_NOT_APPLIED', 'The same link has multiple proxy routes.');
        }
        if (hops.length && !upstream.length) upstream.push(...hops);
      }
    }
    if (!urls.length && context.origin) {
      const { nodeId, sourceId, sourceUrl } = context.origin;
      const graph = await coreRequestWhenAvailable(input, { kind: 'view', renderEditorOutputs: false });
      if (!graph.ok) return graph;
      const node = graph.value.space.nodes.find(node => node.id === nodeId);
      if (!node || !siteIdPattern.test(nodeId)) return projectError('SOURCE_CHANGED', 'The original node is unavailable.');
      if (sourceId && sourceUrl) {
        const entry = await sourceEntry(projectId, sourceId, nodeId, sourceUrl);
        if (!entry) return projectError('SOURCE_CHANGED', 'The original link or proxy route changed.');
        upstream.push(...entry.upstream);
        const local = new SiteProfileState(undefined, path.join(app.getPath('userData'), 'Source preferences', entry.sourceKey));
        upstream.push({ required: local.proxyRequired, link: local.proxy });
      } else if (node.content.typeId === sourcesType) {
        const gate = sourceGate(projectId, nodeId);
        upstream.push({ required: gate.proxyRequired, link: sourceGateWrites.has(nodeId) ? undefined : gate.proxy });
      } else if (siteNodeType(node.content.typeId)) {
        const anonymous = JSON.parse(node.content.payload).anonymous === true || draftProjects.contains(openedDirectory);
        upstream.push(readSiteProxy(projectId, node.content.plainId, anonymous));
      } else return projectError('SOURCE_CHANGED', 'The original site is unavailable.');
    }
    const currentRow = context.rows[index];
    if (currentRow.level === 'red' && operation !== 'qr') return projectError('FORBIDDEN', 'The address is blocked.');
    const object = currentRow.object;
    const isApi = ['catalog', 'repository'].includes(operation);
    const provider = operation === 'catalog' ? 'addons.mozilla.org' : 'api.github.com';
    if (input.revision && (operation !== 'repository' || !/^[a-zA-Z0-9._-]{1,128}$/.test(input.revision))) {
      return projectError('INVALID_INPUT', 'Choose a public revision name or commit ID.');
    }
    if (isApi && (!object || object.kind === 'unknown' || currentRow.sensitive || profileBlockedHosts.has(provider) || (operation === 'catalog') !== (object.kind === 'addon') ||
        currentRow.findings.some(item => item.code === 'expected_object' || item.code === 'expected_host'))) {
      return projectError('FORBIDDEN', 'Select a public object with a matching identity.');
    }
    const present = () => !controller.signal.aborted && inspectionSessions.get(targetId) === context &&
      openedProjectId === projectId;
    const progress = (phase, fraction) => {
      if (present() && !window.isDestroyed()) window.webContents.send('forge:link:progress', { runId, phase, fraction });
    };
    const row = operation === 'visit'
      ? localReport(address, { ...linkOptions, expected: context.expected, expectedObject: context.expectedObject, source: currentRow.source })
      : structuredClone(currentRow);
    if (operation === 'qr') {
      if (!row.capture) return projectError('INVALID_INPUT', 'No current page capture is available.');
      const reply = await coreRequestWhenAvailable(input, { kind: 'decodeLinkQr', png: Buffer.from(row.capture).toString('base64') });
      if (!reply.ok) return reply;
      const targets = reply.value.map(url => localReport(url, linkOptions));
      if (targets.length) {
        const comparisons = targets.map(target => compareQr(address, target.address || address));
        row.qr = { count: targets.length, sameObject: comparisons.every(item => item.sameObject) && targets.every(item => item.level !== 'red'),
          sameUrl: comparisons.every(item => item.sameUrl) && targets.every(item => item.level !== 'red'),
          hosts: targets.map(item => item.host) };
        if (!row.qr.sameObject) record(row, 'Redirect', 'The QR target differs from this object or is blocked.', 'high', 'yellow', 'qr_mismatch');
      }
      step(row, 'qr', targets.length ? 'complete' : 'unavailable', targets.length, 0, targets.length ? '' : 'no_code');
    } else {
      const action = isApi ? (operation === 'catalog' ? 'Inspect add-on' : 'Inspect repository') : 'Inspect page';
      const route = upstream.length ? 'Required proxy route' : 'System network';
      const detail = isApi
        ? provider + ' receives the public object name ' + object.name + (input.revision ? ' and revision ' + input.revision : '') +
          '. Up to 12 JSON requests, 2 MiB, 12 seconds. No installation or execution.'
        : currentRow.host + ' and permitted page resources receive requests. Up to 80 requests, 8 redirects, 12 seconds.' +
          (currentRow.sensitive ? ' The link may disclose private data or activate a one-time action.' : '');
      const { response } = await dialog.showMessageBox(window, {
        title: 'Link Inspection', type: 'warning', message: action + ' · ' + route, detail,
        buttons: ['Cancel', action], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (response !== 1 || !present()) {
        if (!controller.signal.aborted) await recordLinkActivity(diagnostics, directory, { ...activity, outcome: 'canceled' });
        return projectError('consent_required', 'The operation was not approved.');
      }
      const grant = { operation, expires: Date.now() + 12000 };
      const verified = await read();
      if (!verified.ok || verified.value.sourceRevision !== sourceRevision || !present() || consentRequired(operation, grant)) {
        return projectError('SOURCE_CHANGED', 'The inspection context changed before the visit.');
      }
      if (isApi) {
        if (upstream.length) {
          await recordLinkActivity(diagnostics, directory, { ...activity, outcome: 'denied', errorCode: 'LINK_ROUTE_UNVERIFIED' });
          return projectError('route_unverified', 'The required proxy cannot verify the API destination.');
        }
        progress('Reading public metadata', .3);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
        try {
          const request = publicApi(provider, signal);
          if (operation === 'catalog') await inspectCatalog(row, request);
          else await inspectRepository(row, request, input.revision);
        } catch (error) {
          const reason = signal.aborted ? 'timeout' : ['limit', 'rate_limit', 'invalid_response'].includes(error.message) ? error.message : 'unavailable';
          if (row.repository) row.repository.partial = true;
          step(row, operation, 'unavailable', 0, 0, reason);
        }
      } else {
        await inspectPage(address, {
          signal: controller.signal, upstream: upstream.filter(hop => hop.required), xrayExecutable, fixture: linkOptions.fixture,
          expected: context.expected, initial: row, configureCertificate: fixtureMode ? useFixtureCertificate : undefined,
          onProgress: progress,
        });
      }
    }
    if (controller.signal.aborted) return projectError('CANCELLED', 'Inspection canceled or the proxy route changed.');
    const latest = await read();
    if (!latest.ok || latest.value.sourceRevision !== sourceRevision || controller.signal.aborted) {
      return projectError('SOURCE_CHANGED', 'The link input changed during inspection.');
    }
    if (!present()) return projectError('SOURCE_CHANGED', 'The link changed during inspection.');
    const next = [...context.rows];
    next[index] = row;
    if (Buffer.byteLength(JSON.stringify(next.map(publicReport))) > 1024 * 1024 - 256) {
      return projectError('LIMIT', 'The report exceeds the project limit. Inspect a smaller group of links.');
    }
    context.rows = next;
    const { capture, ...visible } = row;
    const report = publicReport(row);
    const historyWarning = await recordLinkActivity(diagnostics, directory, { ...activity, rows: [report] });
    return { ok: true, value: { row: visible, report, historyWarning } };
  } finally {
    if (controller.signal.aborted) await recordLinkActivity(diagnostics, directory, { ...activity, outcome: 'canceled' });
    inspectingLinks.delete(runId);
    if (context.controller === controller) context.controller = undefined;
  }
}, { observe: false });

function sourceProfileKey(projectId, nodeId, address) {
  return createHash('sha256').update(JSON.stringify([projectId, nodeId, address])).digest('hex');
}

async function closeSourceBrowser(projectId, plainId, browser) {
  try { await browser?.close(); }
  finally { await purgeSiteBrowser(projectId, plainId, true); }
}

function closeActiveSite() {
  const binding = activeSite;
  activeSite = undefined;
  if (binding?.temporaryId) {
    if (binding.browser) void closeSourceBrowser(binding.projectId, binding.temporaryId, binding.browser).catch(() => {});
  } else binding?.browser?.detach();
}

function closeSiteBrowser(nodeId) {
  if (activeSite?.nodeId === nodeId) closeActiveSite();
  openingSites.delete(nodeId);
  siteBrowsers.get(nodeId)?.close();
  siteBrowsers.delete(nodeId);
}

async function discardSiteBrowser(projectId, nodeId, content) {
  const sameProject = openedProjectId === projectId;
  if (sameProject && activeSite?.nodeId === nodeId) closeActiveSite();
  const browser = sameProject ? siteBrowsers.get(nodeId) : undefined;
  if (sameProject) { openingSites.delete(nodeId); siteBrowsers.delete(nodeId); }
  const { anonymous = false } = JSON.parse(content.payload);
  await purgeSiteBrowser(projectId, content.plainId, anonymous || draftProjects.contains(authorizedProjects.get(projectId)), browser);
}

function invalidateSourceRoutes() {
  sourceRouteGeneration++;
  sourceApprovals.clear();
  for (const controller of inspectingLinks.values()) controller.abort();
  inspectionSessions.clear();
  inspectionReads.clear();
  for (const { browser } of sourceCaptures.values()) void browser.close().catch(() => {});
  sourceCaptures.clear();
  sourcePreviews.clear();
}

function closeProjectSites() {
  void htmlPreviews.clear();
  closeActiveSite();
  for (const operation of sourceGateWrites.values()) operation.abort();
  sourceGateWrites.clear();
  sourceGateStatus.clear();
  invalidateSourceRoutes();
  openingSites.clear();
  for (const browser of siteBrowsers.values()) browser.close();
  siteBrowsers.clear();
}

const sourcesType = 'forge.sources';

async function readSources(projectId, id, type = sourcesType) {
  if (!siteIdPattern.test(id ?? '') || projectId !== openedProjectId) return null;
  const reply = await coreRequestWhenAvailable({ projectId }, { kind: 'view', renderEditorOutputs: false });
  if (!reply.ok || projectId !== openedProjectId || reply.value.space.projectId !== projectId) return null;
  const { space, resolvedLinks } = reply.value;
  const nodes = new Map(space.nodes.map(node => [node.id, node.content]));
  if (nodes.get(id)?.typeId !== type) return null;
  return { nodes, links: resolvedLinks ?? space.links ?? [] };
}

function sourceGate(projectId, id) {
  return new SiteProfileState(undefined, path.join(app.getPath('userData'), 'Source preferences',
    sourceProfileKey(projectId, id, 'gate')));
}

function sourceGateState(projectId, id) {
  const local = sourceGate(projectId, id);
  return sourceGateStatus.get(id) ?? (local.proxyRequired ? local.proxy ? 'on' : 'error' : 'off');
}

async function sourceEntry(projectId, sourcesId, ownerId, address, inspectionGraph) {
  if (typeof address !== 'string' || allowedSiteUrl(address) !== address || !siteIdPattern.test(ownerId ?? '')) return null;
  const graph = inspectionGraph ?? await readSources(projectId, sourcesId);
  if (!graph) return null;
  const { nodes, links } = graph;
  const owner = nodes.get(ownerId);
  if (owner?.schemaVersion !== 1) return null;
  const content = JSON.parse(owner.payload);
  const linked = owner.typeId === 'forge.site';
  if (linked ? (content.url ?? content.reference?.url) !== address
    : owner.typeId !== sourcesType || !content.links?.some(link => link.url === address)) return null;
  const inputs = new Map();
  for (const link of links) {
    const provider = nodes.get(link.source.nodeId)?.typeId;
    if (link.target.portId !== 'links' && (link.target.portId !== 'assets' ||
       (link.dataType !== 'LinkCollection' && !(provider === 'forge.pool' && link.source.portId === 'out') &&
         !(provider === 'forge.site' && link.source.portId === 'url')))) continue;
    if (!inputs.has(link.target.nodeId)) inputs.set(link.target.nodeId, []);
    inputs.get(link.target.nodeId).push(link.source.nodeId);
  }
  const visited = new Set();
  const pending = [{ id: sourcesId, upstream: [] }];
  for (let index = 0; index < pending.length; index++) {
    const { id, upstream } = pending[index];
    if (visited.has(id)) continue;
    visited.add(id);
    const type = nodes.get(id)?.typeId;
    const local = type === sourcesType ? sourceGate(projectId, id) : undefined;
    const state = local && sourceGateStatus.get(id);
    const blocked = state === 'connecting' || state === 'error';
    const hops = local && (local.proxyRequired || blocked)
      ? [...upstream, { required: true, link: blocked || sourceGateWrites.has(id) ? undefined : local.proxy }] : upstream;
    if (id === ownerId) {
      const connection = linked ? [readSiteProxy(projectId, owner.plainId, content.anonymous === true || draftProjects.contains(openedDirectory))] : [];
      return { linked, upstream: [...hops, ...connection], sourceKey: sourceProfileKey(projectId, ownerId, address) };
    }
    if (type === sourcesType || type === 'forge.pool' || type === linkInspectionType) {
      for (const next of inputs.get(id) ?? []) pending.push({ id: next, upstream: hops });
    }
  }
  return null;
}

bridge('source-gate-status', async input => {
  const { projectId, nodeId } = input ?? {};
  if (!await readSources(projectId, nodeId)) return projectError('INVALID_INPUT', 'Choose a Sources node.');
  return { ok: true, value: sourceGateState(projectId, nodeId) };
});

async function approveAgentProxy(input, nodeId, link) {
  const id = input.agentRequestId;
  if (!agents.authorized(id, 'site_action') || !window || window.isDestroyed()) return false;
  const target = link === null ? 'Disable the proxy and allow direct access' : 'Enable the supplied proxy';
  let host = '';
  if (link !== null) {
    try { host = new URL(link).host; } catch { return false; }
  }
  const answer = await dialog.showMessageBox(window, {
    title: 'Forge · Agent proxy', type: 'question', message: target + '?',
    detail: [agents.client(id), nodeId, host].filter(Boolean).join('\n'),
    buttons: ['Deny', 'Allow once'], defaultId: 0, cancelId: 0,
  });
  return answer.response === 1 && agents.authorized(id, 'site_action');
}

bridge('source-gate-set', async (input, timing) => {
  const { projectId, nodeId, link } = input ?? {};
  if ((link !== null && typeof link !== 'string') || !await readSources(projectId, nodeId)) {
    return projectError('INVALID_INPUT', 'Choose a Sources node and enter a vless:// link.');
  }
  if (input.agentRequestId && !await approveAgentProxy(input, nodeId, link)) return projectError('CANCELLED', 'Proxy change declined.');
  if (sourceGateWrites.has(nodeId)) return projectError('PROJECT_BUSY', 'The Sources proxy is connecting.');
  const operation = new AbortController();
  sourceGateWrites.set(nodeId, operation);
  const local = sourceGate(projectId, nodeId);
  let applied = false;
  try {
    // Existing direct sockets must stop before the new path can be used.
    if (activeSite?.sourceRoot) closeActiveSite();
    invalidateSourceRoutes();
    if (link === null) {
      local.save({ proxy: null });
      sourceGateStatus.set(nodeId, 'off');
    } else {
      local.save({ proxy: null, proxyRequired: true });
      vlessOutbound(link);
      local.save({ proxy: link });
      sourceGateStatus.set(nodeId, 'connecting');
      const tunnel = await startVless(xrayExecutable, link, operation.signal, () => {});
      tunnel.close();
      operation.signal.throwIfAborted();
      sourceGateStatus.set(nodeId, 'on');
    }
    applied = true;
    return { ok: true, value: sourceGateState(projectId, nodeId) };
  } catch {
    if (!operation.signal.aborted) sourceGateStatus.set(nodeId, 'error');
    return projectError('SITE_UNAVAILABLE', 'The Sources proxy could not connect. Access remains restricted until you reconnect or disconnect VLESS.');
  } finally {
    if (sourceGateWrites.get(nodeId) === operation) sourceGateWrites.delete(nodeId);
    void diagnostics.webProxy({ projectId, nodeId, sourceKey: true }, link !== null, applied, timing.started);
  }
}, { observe: false });

function projectWorkingDirectory(projectId, fallback) {
  return draftProjects.contains(authorizedProjects.get(projectId)) ? draftProjects.staging(projectId) : fallback;
}

async function copyProjectAsset(projectId, format, exportAsset) {
  const changed = () => projectError('PROJECT_CHANGED', 'Open the file again.');
  if (!projectId || projectId !== openedProjectId) return changed();
  const directory = openedDirectory;
  const workingDirectory = await projectWorkingDirectory(projectId, app.getPath('userData'));
  if (directory !== openedDirectory) return changed();
  return assetOpen.copy(format, destination => directory === openedDirectory ? exportAsset(destination) : changed(), workingDirectory);
}

function temporarySourceBrowser(projectId, plainId, profileDirectory, sourceKey, url, upstream, onProxyFailure, onInspection) {
  return new SiteBrowser(window, {
    projectId, plainId, url, anonymous: true, profileDirectory, xrayExecutable, upstream, onProxyFailure, onInspection,
    preferencesDirectory: path.join(app.getPath('userData'), 'Source preferences', sourceKey),
    configureTestCertificate: fixtureMode ? useFixtureCertificate : undefined,
    trackAlt: trackLeftAlt, leftAltDown: () => leftAltPressed,
  });
}

function browserForSite(projectId, nodeId, createEmpty = false) {
  const cached = siteBrowsers.get(nodeId);
  if (cached) return Promise.resolve({ ok: true, value: cached });
  const opening = openingSites.get(nodeId);
  if (opening) return opening;
  const pending = (async () => {
    const reply = await core.request({ kind: 'view' });
    if (!reply.ok) return reply;
    if (openedProjectId !== projectId || reply.value.space.projectId !== projectId || openingSites.get(nodeId) !== pending) {
      return projectError('PROJECT_CHANGED', 'This Web card no longer belongs to the open project.');
    }
    const content = reply.value.space.nodes.find(node => node.id === nodeId)?.content;
    if (content?.kind !== 'portal' || !siteNodeType(content.typeId) || content.schemaVersion !== 1) {
      return projectError('INVALID_INPUT', 'Choose a Web card from Space.');
    }
    const { url, reference, anonymous } = JSON.parse(content.payload);
    if (!createEmpty && !(url || reference?.url)) return { ok: true, value: null };
    const profileDirectory = await projectWorkingDirectory(projectId, app.getPath('userData'));
    if (openedProjectId !== projectId || openingSites.get(nodeId) !== pending) {
      return projectError('PROJECT_CHANGED', 'This Web card no longer belongs to the open project.');
    }
    const browser = new SiteBrowser(window, {
      projectId, plainId: content.plainId, anonymous: anonymous === true || draftProjects.contains(openedDirectory),
      cinema: content.typeId === cinemaType,
      profileDirectory,
      xrayExecutable,
      configureTestCertificate: fixtureMode ? useFixtureCertificate : undefined,
      trackAlt: trackLeftAlt, leftAltDown: () => leftAltPressed,
      url: url ?? reference?.url,
      onInspection: level => { void diagnostics.linkInspection(projectId, nodeId, level); },
      onHardReload: () => { void diagnostics.webHardReload({ projectId, nodeId, cinema: content.typeId === cinemaType }); },
    });
    siteBrowsers.set(nodeId, browser);
    return { ok: true, value: browser };
  })().catch(() => projectError('SITE_UNAVAILABLE', 'The Web browser could not open. Return to Space and try again.'))
    .finally(() => { if (openingSites.get(nodeId) === pending) openingSites.delete(nodeId); });
  openingSites.set(nodeId, pending);
  return pending;
}

bridge('site-attach', async input => {
  if (choosingDirectory || !openedProjectId || input?.projectId !== openedProjectId) {
    return projectError('PROJECT_CHANGED', 'Open the project before browsing in Web.');
  }
  if (typeof input.lease !== 'string' || !siteIdPattern.test(input.lease) ||
      typeof input.nodeId !== 'string' || !siteIdPattern.test(input.nodeId)) {
    return projectError('INVALID_INPUT', 'Choose a Web card from Space.');
  }
  closeActiveSite();
  const binding = { lease: input.lease, nodeId: input.nodeId, projectId: openedProjectId,
    temporaryId: input.sourceUrl === undefined ? undefined : randomUUID() };
  activeSite = binding;
  try {
    if (binding.temporaryId) {
      const generation = sourceRouteGeneration;
      binding.sourceRoot = input.sourceId ?? binding.nodeId;
      let source;
      if (input.sourceDraft && binding.sourceRoot === binding.nodeId &&
          await readSources(binding.projectId, binding.nodeId)) {
        const approval = sourceApprovals.get(binding.nodeId);
        sourceApprovals.delete(binding.nodeId);
        if (approval?.id !== input.sourceDraft || approval.address !== input.sourceUrl || approval.expires < Date.now()) {
          return projectError('SOURCE_CHANGED', 'The address or route has changed. Check the link again.');
        }
        const gate = sourceGate(binding.projectId, binding.nodeId);
        const required = gate.proxyRequired || ['connecting', 'error'].includes(sourceGateState(binding.projectId, binding.nodeId));
        source = { linked: false, upstream: [{ required, link: sourceGateWrites.has(binding.nodeId) ? undefined : gate.proxy }],
          sourceKey: sourceProfileKey(binding.projectId, binding.nodeId, input.sourceUrl) };
      } else source = await sourceEntry(binding.projectId, binding.sourceRoot, binding.nodeId, input.sourceUrl);
      if (!source) return projectError('INVALID_INPUT', 'Choose a link from this Sources node.');
      binding.sourceKey = source.sourceKey;
      binding.linkedWeb = source.linked;
      const profileDirectory = await projectWorkingDirectory(binding.projectId, app.getPath('userData'));
      if (activeSite === binding && !choosingDirectory && generation === sourceRouteGeneration) {
        binding.browser = temporarySourceBrowser(binding.projectId, binding.temporaryId, profileDirectory,
          binding.sourceKey, input.sourceDraft ? undefined : input.sourceUrl, source.upstream, () => invalidateSourceRoutes(),
          level => { void diagnostics.linkInspection(binding.projectId, binding.nodeId, level); });
        if (input.sourceDraft) {
          void diagnostics.linkDecision(binding.projectId, binding.nodeId, 'approveLink');
          await binding.browser.navigate(input.sourceUrl, true);
        }
      }
    } else {
      let reply = await browserForSite(binding.projectId, binding.nodeId, true);
      if (reply.ok && !reply.value) reply = await browserForSite(binding.projectId, binding.nodeId, true);
      if (!reply.ok) return reply;
      binding.browser = reply.value;
    }
    if (!binding.browser || activeSite !== binding || openedProjectId !== binding.projectId || choosingDirectory) {
      return projectError('PROJECT_CHANGED', 'This Web card is no longer open.');
    }
    binding.browser.attach({
      update: state => {
        if (activeSite === binding && !window.isDestroyed()) window.webContents.send('forge:site:state', { lease: binding.lease, state });
      },
      onEscape: () => {
        if (activeSite === binding && !window.isDestroyed()) window.webContents.send('forge:site:escape', binding.lease);
      },
      onWheelBack: () => {
        if (activeSite === binding && !window.isDestroyed()) window.webContents.send('forge:site:wheel-back', binding.lease);
      },
      onCinemaShortcut: action => {
        if (activeSite === binding && !window.isDestroyed()) {
          window.webContents.send('forge:cinema:shortcut', { lease: binding.lease, action });
        }
      },
    });
    if (binding.bounds) binding.browser.setBounds(binding.bounds, binding.cinemaChat);
    return { ok: true, value: true };
  } catch {
    if (activeSite === binding) closeActiveSite();
    return projectError('SITE_UNAVAILABLE', 'The Web browser could not open. Return to Space and try again.');
  } finally {
    if (activeSite === binding && !binding.browser) closeActiveSite();
  }
});

bridge('site-detach', lease => {
  if (activeSite && activeSite.lease === lease) closeActiveSite();
  return { ok: true, value: true };
}, { needsCore: false });

bridge('site-bounds', input => {
  if (!activeSite || input?.lease !== activeSite.lease) return { ok: true, value: false };
  const box = input.bounds;
  if (box !== null && (!box ||
      ![box.x, box.y, box.width, box.height].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 16384))) {
    return projectError('INVALID_INPUT', 'Invalid Web view bounds.');
  }
  const zoom = window.webContents.getZoomFactor();
  const bounds = box && {
    x: Math.round(box.x * zoom), y: Math.round(box.y * zoom),
    width: Math.round(box.width * zoom), height: Math.round(box.height * zoom),
  };
  activeSite.bounds = bounds;
  activeSite.cinemaChat = input.cinemaChat === true;
  activeSite.browser?.setBounds(bounds, activeSite.cinemaChat);
  return { ok: true, value: true };
}, { needsCore: false });

bridge('site-foreground', async input => {
  const binding = activeSite;
  if (!binding?.browser || input?.lease !== binding.lease) return { ok: true, value: false };
  const rectangles = input.rectangles;
  if (!Array.isArray(rectangles) || rectangles.length > 8 || rectangles.some(box => !box ||
      ![box.x, box.y, box.width, box.height].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 16384))) {
    return projectError('INVALID_INPUT', 'Invalid Web foreground bounds.');
  }
  const zoom = window.webContents.getZoomFactor();
  await binding.browser.setForeground(rectangles.map(box => ({
    x: Math.round(box.x * zoom), y: Math.round(box.y * zoom),
    width: Math.round(box.width * zoom), height: Math.round(box.height * zoom),
  })));
  return { ok: true, value: true };
}, { needsCore: false, observe: false });

bridge('site-preview', async input => {
  if (!openedProjectId || input?.projectId !== openedProjectId ||
      typeof input.nodeId !== 'string' || !siteIdPattern.test(input.nodeId) || window.isMinimized() || !window.isVisible() ||
      activeSite?.nodeId === input.nodeId || choosingDirectory) return { ok: true, value: null };
  const reply = await browserForSite(input.projectId, input.nodeId);
  if (!reply.ok) return reply;
  const browser = reply.value;
  if (!browser) return { ok: true, value: null };
  const image = await browser.preview(input.loaded === true);
  if (!image) return { ok: true, value: null };
  return { ok: true, value: { image } };
}, { observe: false });

bridge('source-preview', async input => {
  if (!openedProjectId || choosingDirectory || window.isMinimized() || !window.isVisible()) return { ok: true, value: null };
  const generation = sourceRouteGeneration;
  const root = input?.sourceId ?? input?.nodeId;
  const address = input?.url;
  if (localReport(address, linkOptions).level !== 'green') return { ok: true, value: null };
  const source = await sourceEntry(input?.projectId, root, input?.nodeId, address);
  if (!source || choosingDirectory || generation !== sourceRouteGeneration) return { ok: true, value: null };
  const graph = await readSources(input.projectId, root);
  if (!graph) return { ok: true, value: null };
  const queue = [root];
  const visited = new Set(queue);
  for (const id of queue) {
    for (const link of graph.links) {
      if (link.source.nodeId !== id || visited.has(link.target.nodeId)) continue;
      const kind = graph.nodes.get(link.target.nodeId)?.typeId;
      if (kind === linkInspectionType) return { ok: true, value: null };
      if (kind === sourcesType || kind === 'forge.pool') {
        visited.add(link.target.nodeId);
        queue.push(link.target.nodeId);
      }
    }
  }
  const { sourceKey, upstream } = source;
  const previewKey = root + ':' + sourceKey;
  const cached = sourcePreviews.get(previewKey);
  if (cached && cached.expires > Date.now()) return { ok: true, value: cached.value };
  const existing = sourceCaptures.get(previewKey);
  if (existing) return existing.work;
  const profileDirectory = await projectWorkingDirectory(input.projectId, app.getPath('userData'));
  if (openedProjectId !== input.projectId || choosingDirectory || generation !== sourceRouteGeneration ||
      activeSite?.sourceKey === sourceKey) return { ok: true, value: null };
  if (sourceCaptures.has(previewKey)) return sourceCaptures.get(previewKey).work;
  if (sourceCaptures.size >= 4) return { ok: true, value: null };
  const plainId = randomUUID();
  const browser = temporarySourceBrowser(input.projectId, plainId, profileDirectory, sourceKey, undefined, upstream);
  const work = (async () => {
    let deadline;
    try {
      const value = await Promise.race([
        browser.snapshot(address),
        new Promise(resolve => { deadline = setTimeout(() => resolve(null), 8000); }),
      ]);
      if (openedProjectId !== input.projectId || generation !== sourceRouteGeneration || sourceCaptures.get(previewKey)?.browser !== browser) {
        return { ok: true, value: null };
      }
      if (value) {
        sourcePreviews.delete(previewKey);
        sourcePreviews.set(previewKey, { value, expires: Date.now() + 120_000 });
        if (sourcePreviews.size > 64) sourcePreviews.delete(sourcePreviews.keys().next().value);
      }
      return { ok: true, value };
    } finally {
      clearTimeout(deadline);
      if (sourceCaptures.get(previewKey)?.browser === browser) sourceCaptures.delete(previewKey);
      void closeSourceBrowser(input.projectId, plainId, browser).catch(() => {});
    }
  })();
  sourceCaptures.set(previewKey, { browser, work });
  return work;
}, { observe: false });

bridge('agent-site', async input => {
  const binding = activeSite;
  if (!agents.authorized(input.id, 'site_action') || !binding?.browser || binding.nodeId !== input.nodeId ||
      binding.projectId !== openedProjectId) return projectError('SITE_UNAVAILABLE', 'Open this site in Forge first.');
  return { ok: true, value: { lease: binding.lease, cinema: binding.browser.cinema, status: binding.browser.agentStatus } };
}, { needsCore: false, observe: false });
bridge('site-command', async (input, timing) => {
  const binding = activeSite;
  const browser = binding?.browser;
  if (!browser || input?.lease !== binding.lease || binding.projectId !== openedProjectId || choosingDirectory) {
    return projectError('SITE_UNAVAILABLE', 'Open the active Web card before browsing.');
  }
  try {
    if (input.action === 'cinema-focus' && browser.cinema) browser.focusCinema(input.journal === true);
    else if (input.action === 'cinema-expand' && browser.cinema) return { ok: true, value: await browser.expandCinema() };
    else if (input.action === 'cinema-restore' && browser.cinema) browser.leaveCinemaFullscreen();
    else if (input.action === 'cinema-notice' && browser.cinema) browser.showCinemaNotice(input.png);
    else if ((input.action === 'cinema-play' || input.action === 'cinema-pause') && browser.cinema) {
      const play = input.action === 'cinema-play';
      if (!await browser.controlCinema(play ? 'play' : 'pause').catch(() => false)) {
        void diagnostics.cinemaAction(binding, play ? 'cinemaPlay' : 'cinemaPause', timing.started, 'CINEMA_PLAYER');
        return projectError('CINEMA_PLAYER', 'No controllable video was found. Use the controls on the page and try again.');
      }
    }
    else if (input.action === 'mute') browser.toggleMute();
    else if (input.action === 'set-proxy' || input.action === 'disable-proxy') {
      const enabled = input.action === 'set-proxy';
      if (enabled && typeof input.link !== 'string') return projectError('INVALID_INPUT', 'Enter a vless:// link.');
      if (binding.linkedWeb) return projectError('INVALID_INPUT', 'Change this proxy in the connected Web node.');
      if (input.agentRequestId && !await approveAgentProxy(input, binding.nodeId, enabled ? input.link : null)) {
        return projectError('CANCELLED', 'Proxy change declined.');
      }
      if (binding !== activeSite) return projectError('SITE_UNAVAILABLE', 'The active Web node changed.');
      invalidateSourceRoutes();
      let applied = false;
      try {
        applied = await browser.setProxy(enabled ? input.link : null);
        return { ok: true, value: applied };
      } finally {
        void diagnostics.webProxy(binding, enabled, applied, timing.started);
      }
    }
    else if (input.action === 'link-decision') {
      const accepted = browser.decide(input.id, input.open === true);
      if (accepted) void diagnostics.linkDecision(binding.projectId, binding.nodeId, input.open === true ? 'approveLink' : 'dismissLink');
      return { ok: true, value: accepted };
    }
    else if (input.action === 'go') await browser.navigate(input.address);
    else if (['back', 'forward', 'reload', 'hard-reload'].includes(input.action)) browser.history(input.action);
    else if (input.action === 'login') return { ok: true, value: browser.startLogin() };
    else if (input.action === 'discard-login') browser.discardLogin();
    else if (input.action === 'save-download') return { ok: true, value: await browser.saveDownload() };
    else if (input.action === 'cancel-download') browser.cancelDownload();
    else if (input.action === 'dismiss-download') browser.dismissDownload();
    else if (input.action === 'clear') {
      if (activeSite.sourceKey) invalidateSourceRoutes();
      return { ok: true, value: await browser.clear() };
    }
    else return projectError('INVALID_INPUT', 'Unknown Web command.');
    return { ok: true, value: true };
  } catch (error) {
    const message = error.message;
    return projectError('SITE_UNAVAILABLE', /^(?:Enter |Choose |This VLESS |This REALITY |The operating system )/.test(message)
      ? message : 'The Web settings could not be updated.');
  }
}, { needsCore: false });

bridge('cinema-palette', input => {
  const current = currentAsset(input);
  return current.ok ? coreRequestWhenAvailable(input, { kind: 'cinemaPalette', id: input.nodeId }, { interactive: true }) : current;
}, { observe: false });

bridge('cinema-edit', async (input, timing) => {
  const binding = activeSite;
  const browser = binding?.browser;
  const address = browser?.cinemaAddress;
  if (!address || input?.lease !== binding.lease || binding.projectId !== openedProjectId || choosingDirectory) {
    return projectError('CINEMA_UNAVAILABLE', 'Open a video site in Cinema first.');
  }
  const kind = input.action?.kind;
  let action, text, inspecting;
  if (kind === 'open') action = { kind };
  else if (kind === 'delete' || kind === 'setTime') {
    const { id, timeMs } = input.action;
    if (typeof id !== 'string' || !siteIdPattern.test(id) || kind === 'setTime' &&
        (!Number.isSafeInteger(timeMs) || timeMs < 0 || timeMs >= 3_600_000_000)) {
      return projectError('INVALID_INPUT', 'Enter a timecode in HH:MM:SS format.');
    }
    action = kind === 'delete' ? { kind, id } : { kind, id, timeMs };
  } else if (['note', 'capture', 'test'].includes(kind)) {
    text = kind === 'note' && typeof input.action.text === 'string' ? input.action.text.trim() : undefined;
    if (kind === 'note' && (!text || typeof text !== 'string' || Buffer.byteLength(text) > 16 * 1024 || text.includes('\0'))) {
      return projectError('INVALID_INPUT', 'Enter a note of up to 16 KiB.');
    }
    inspecting = browser.inspectCinema(kind === 'note' ? 'clock' : kind).catch(() => null);
  } else return projectError('INVALID_INPUT', 'Unknown Cinema action.');

  const saving = (binding.journalQueue ?? Promise.resolve()).then(async () => {
    let screenshot;
    if (inspecting) {
      const probe = await inspecting;
      if (!probe) return projectError('CINEMA_CHANGED', 'The video page changed. Try again.');
      if (kind === 'capture' && !probe.png) {
        return projectError('CINEMA_CAPTURE', probe.protected ? 'This player protects its video frames.' : 'A frame could not be captured.');
      }
      screenshot = probe.png;
      action = kind === 'test' ? { kind, clock: probe.clock, capture: probe.capture, protected: probe.protected }
        : { kind, timeMs: probe.timeMs, ...(kind === 'note' ? { text } : {}) };
    }
    let directory, file;
    try {
      if (screenshot) {
        directory = await mkdtemp(path.join(tmpdir(), 'forge-cinema-'));
        file = path.join(directory, 'frame.png');
        await writeFile(file, screenshot, { flag: 'wx' });
        action.file = file;
      }
      if (activeSite !== binding || browser.cinemaAddress !== address) return projectError('CINEMA_CHANGED', 'The video page changed. Try again.');
      return await coreRequestWhenAvailable(binding, { kind: 'updateCinema', id: binding.nodeId, url: address, action }, { interactive: true });
    } finally {
      if (file) await unlink(file).catch(() => {});
      if (directory) await rmdir(directory).catch(() => {});
    }
  });
  binding.journalQueue = saving.catch(() => {});
  if (kind !== 'capture') return saving;

  const result = await saving;
  void diagnostics.cinemaAction(binding, 'cinemaCapture', timing.started, result.ok ? undefined : result.error.code);
  return result;
}, { observe: false });

function closeSite() {
  if (!site) return;
  window?.contentView.removeChildView(site);
  site.webContents.close();
  site = undefined;
}

function useFixtureCertificate(profile) {
  profile.setCertificateVerifyProc((request, callback) => {
    try {
      const expected = process.env.FORGE_FIXTURE_CERTIFICATE_FINGERPRINT;
      const fingerprint = new X509Certificate(request.certificate.data).fingerprint256;
      if (expected && request.hostname === '127.0.0.1' && fingerprint === expected) {
        callback(0);
        return;
      }
    } catch {
      // Fall back to Chromium TLS verification.
    }
    callback(-3);
  });
}

async function openQualificationSite(url, siteId) {
  if (!fixtureMode || !window || !/^[a-z0-9-]{1,48}$/.test(siteId)) throw new Error('Invalid qualification input');
  const fixtureOrigin = process.env.FORGE_FIXTURE_ORIGIN;
  const target = allowedSiteUrl(url);
  if (!target || new URL(target).origin !== fixtureOrigin) throw new Error('Navigation denied');
  closeSite();
  lastSitePopup = undefined;
  lastSiteDownload = undefined;
  const partition = 'persist:qualification-' + siteId;
  const profile = session.fromPartition(partition);
  denySitePermissions(profile);
  useFixtureCertificate(profile);
  site = new WebContentsView(siteViewOptions(profile));
  const { webContents } = site;
  const constrainNavigation = (event, targetUrl) => {
    const destination = allowedSiteUrl(typeof targetUrl === 'string' ? targetUrl : targetUrl.url);
    if (!destination || new URL(destination).origin !== fixtureOrigin) event.preventDefault();
  };
  const captureDownload = (_event, item, originContents) => {
    if (originContents.id !== webContents.id) return;
    lastSiteDownload = item.getFilename();
    item.cancel();
  };
  webContents.on('will-navigate', constrainNavigation);
  webContents.on('will-redirect', constrainNavigation);
  webContents.setWindowOpenHandler(({ url: popup }) => {
    lastSitePopup = allowedSiteUrl(popup) ?? undefined;
    return { action: 'deny' };
  });
  profile.on('will-download', captureDownload);
  webContents.once('destroyed', () => profile.off('will-download', captureDownload));
  window.contentView.addChildView(site);
  const { width, height } = window.getContentBounds();
  site.setBounds({ x: 40, y: 90, width: width - 80, height: height - 130 });
  await webContents.loadURL(target);
  return webContents.id;
}

function showForge() {
  trayMenu?.hide();
  if (!window || window.isDestroyed() || quitting) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

async function requestTrayQuit() {
  if (quitting || trayQuitRequest || !window || window.isDestroyed()) return;
  const target = window;
  const id = randomUUID();
  let timeout;
  const acknowledged = new Promise(resolve => {
    trayQuitRequest = { id, acknowledge: () => resolve(true) };
    if (target.webContents.isCrashed()) {
      resolve(false);
      return;
    }
    timeout = setTimeout(() => resolve(false), 2000);
    try { target.webContents.send('forge:window:close-request', 'quit', id); }
    catch { resolve(false); }
  });
  try {
    if (await acknowledged) {
      showForge();
      return;
    }
    if (quitting || target.isDestroyed()) return;
    const options = {
      type: 'warning', title: 'Quit Forge', message: 'The Forge window did not respond.',
      detail: 'Quitting now may discard unsaved changes. Changes already saved to the project will be kept.',
      buttons: ['Keep Forge open', 'Quit Forge'], defaultId: 0, cancelId: 0, noLink: true,
    };
    const { response } = target.isVisible()
      ? await dialog.showMessageBox(target, options)
      : await dialog.showMessageBox(options);
    if (response !== 1 || quitting) return;
    unresponsiveQuitWindow = target;
    app.quit();
  } finally {
    clearTimeout(timeout);
    trayQuitRequest = undefined;
  }
}

app.on('second-instance', showForge);

if (fixtureMode) {
  globalThis.forgeQualification = {
    openSite: openQualificationSite,
    showForge,
    hasTray: () => Boolean(tray && !tray.isDestroyed()),
    openTrayMenu: (button = 'right') => tray?.emit(button === 'left' ? 'click' : 'right-click', {}, tray.getBounds()),
    closeSite,
    async clearSite(siteId) {
      if (!/^[a-z0-9-]{1,48}$/.test(siteId)) throw new Error('Invalid qualification input');
      const profile = session.fromPartition('persist:qualification-' + siteId);
      if (site?.webContents.session === profile) closeSite();
      await clearSiteSession(profile);
    },
    async videoResponseStatus(src) {
      const response = await assetOpen.videoResponse(new Request(src, { headers: { Range: 'bytes=0-0' } }));
      await response.body?.cancel();
      return response.status;
    },
    observations: () => ({ popup: lastSitePopup, download: lastSiteDownload }),
  };
}

async function openWindow() {
  window = new BrowserWindow({
    title: 'Forge',
    icon,
    width: 1440,
    height: 900,
    minWidth: 640,
    minHeight: 520,
    backgroundColor: '#fafaf8',
    ...(process.platform === 'win32' && { titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#151514', symbolColor: '#f5f5f1', height: 36 } }),
    show: !fixtureMode && !startupChallenge,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      backgroundThrottling: false,
      offscreen: offscreenBenchmark,
      preload: path.toNamespacedPath(path.join(root, 'apps', 'desktop', 'preload.cjs')),
      additionalArguments: [
        '--forge-build-version=' + app.getVersion(),
        '--forge-build-channel=' + (packaged ? 'Stable' : 'Development'),
        '--forge-build-managed=' + Boolean(installation),
        '--forge-build-user=' + (process.env.USERNAME || process.env.USER || userInfo().username),
      ],
    },
  });
  window.removeMenu();
  window.webContents.on('before-input-event', (_event, input) => trackLeftAlt(input));
  window.on('blur', () => { leftAltPressed = false; });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-frame-navigate', event => {
    if (event.frame?.url.startsWith(htmlScheme + ':')) event.preventDefault();
  });
  window.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) {
      agentReady = false;
      restoreGalleryWindow();
    }
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    restoreGalleryWindow();
    if (!quitting) diagnostics.processExit('renderer-exit', details.reason);
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (offscreenBenchmark) window.webContents.setFrameRate(60);
  window.on('close', event => {
    if (tray && !quitting && !tray.isDestroyed()) {
      event.preventDefault();
      if (window.webContents.isLoadingMainFrame()) window.hide();
      else window.webContents.send('forge:window:close-request', 'close');
      return;
    }
    closeProjectSites();
    closeSite();
  });
  window.on('closed', () => trayMenu?.destroy());
  const query = fixtureMode && process.env.FORGE_CANVAS_FIXTURE ? { fixture: process.env.FORGE_CANVAS_FIXTURE } : undefined;
  await window.loadURL(rendererPage('index.html', query));
}

app.whenReady().then(async () => {
  if (process.platform === 'win32') {
    void agents.start(async destination => {
      if (packaged) return copyFile(path.join(process.resourcesPath, 'bin', 'forge-mcp.mjs'), destination);
      const { buildForgeMcp } = await import('../../scripts/build-forge-mcp.mjs');
      await buildForgeMcp(destination);
    }).catch(() => console.warn('Local Forge MCP is unavailable.'));
  }
  process.env.FORGE_PRIVATE_WORK_ROOT = await privacyWork.start().catch(() => '');
  if (!startupChallenge) void installedMetadata?.ensure().catch(() => {});
  if (process.platform === 'win32') {
    tray = new Tray(nativeImage.createFromBuffer(readFileSync(new URL('./anvil-tray.png', import.meta.url))));
    tray.setToolTip('Forge');
    trayMenu = createTrayMenu({
      entryUrl: rendererPage('tray-menu.html'),
      openForge: showForge,
      restoreTrayFocus: () => tray.focus(),
      quitForge: () => { void requestTrayQuit().catch(() => {}); },
    });
    const showTrayMenu = (_event, bounds) => {
      if (!quitting && window && !window.isDestroyed()) void trayMenu.showAtTray(bounds);
    };
    tray.on('click', showTrayMenu);
    tray.on('right-click', showTrayMenu);
  }
  const profile = session.defaultSession;
  mountRendererAssets(profile, rendererDirectory);
  profile.webRequest.onBeforeRequest({ urls: [imageScheme, audioScheme, videoScheme, pixelsScheme, htmlScheme].map(scheme => scheme + '://*/*') }, (details, callback) => {
    if (details.url.startsWith(htmlScheme + ':')) {
      const renderer = details.frame?.parent ?? details.frame;
      return callback({ cancel: details.webContentsId !== window?.webContents?.id ||
        details.resourceType !== 'subFrame' || !primaryFrame(renderer) });
    }
    const modelResource = details.url.startsWith(videoScheme + '://model/');
    const documentImage = details.resourceType === 'image' && details.url.startsWith(videoScheme + '://document/')
      && assetOpen.mediaCopy(details.url)?.mime.startsWith('image/');
    const expected = details.url.startsWith(pixelsScheme + ':') || details.url.startsWith(videoScheme + '://document/') ? 'xhr'
      : details.url.startsWith(imageScheme + ':') ? 'image' : 'media';
    const allowed = modelResource ? ['xhr', 'image'].includes(details.resourceType) : documentImage || details.resourceType === expected;
    callback({ cancel: details.webContentsId !== window?.webContents?.id || !allowed || !primaryFrame(details.frame) });
  });
  profile.protocol.handle(imageScheme, request => assetOpen.response(request));
  profile.protocol.handle(htmlScheme, request => htmlPreviews.response(request, openedProjectId));
  profile.protocol.handle(pixelsScheme, request => assetOpen.response(request));
  profile.protocol.handle(audioScheme, request => assetOpen.audioResponse(request));
  profile.protocol.handle(videoScheme, request => new URL(request.url).hostname === 'model'
    ? modelPreview.response(request) : assetOpen.videoResponse(request));
  if (startupChallenge) {
    await openWindow();
    await completeStartup(startupChallenge, window, coreExecutable);
    stopStartupWatch();
    startupBarrier.resolve();
    window.webContents.send('forge:updates:restarted');
    window.show();
    void installedMetadata?.ensure().catch(() => {});
  }
  void assetOpen.sweep().catch(() => {});
  await draftProjects.sweep().catch(() => {});
  void sweepSiteDownloads(app.getPath('userData')).catch(() => {});
  await documentEdits.restore();
  if (!startupChallenge) await openWindow();
  void diagnostics.start();
  if (builtInPreparation) void diagnostics.builtInComponents(builtInPreparation);
}).catch(() => {
  console.error('Forge startup failed.');
  app.exit(1);
});
app.on('window-all-closed', () => { if (!quitting) app.quit(); });
app.on('before-quit', event => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  void closeWorkspace();
  aiConnections.close();
  aiMeters.close();
  void agents.close();
  stopDirectoryWatch();
  importedFiles.stop();
  projectResources.clear();
  trayMenu?.destroy();
  tray?.destroy();
  if (activeImport && !activeImport.committing) void core?.cancelImport(activeImport.operationId).catch(() => {});
  if (activeAnalysis) void core?.cancelAnalysis(activeAnalysis.operationId).catch(() => {});
  pipelinePreviewCore?.close();
  intelligent.clear();
    transcription.clear();
  closeProjectSites();
  const draftsSaved = liveEditors.flushDrafts().then(() => core?.close());
  metadataAutoScan.clear();
  const previewsClosed = draftsSaved.then(() => Promise.allSettled([assetOpen.clearPreviews(), htmlPreviews.clear(), clearAudioScopeCopies(), liveEditors.clear(), metadataIntelligence.clear()]))
    .then(() => draftProjects.close());
  void Promise.allSettled([previewsClosed, modelPreview.clear(), diagnostics.stop()]).then(() => {
    // A blocked renderer cannot run the normal close handlers.
    if (unresponsiveQuitWindow && !unresponsiveQuitWindow.isDestroyed()) unresponsiveQuitWindow.destroy();
    app.quit();
  });
});
