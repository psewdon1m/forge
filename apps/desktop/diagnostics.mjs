
import { randomUUID } from 'node:crypto';
import { CoreClient } from './core-client.mjs';

const maxQueued = 64;
const maintenanceInterval = 6 * 60 * 60 * 1000;
const actions = new Set([
  'create', 'open', 'open-recent', 'close', 'archive', 'archive-restore', 'documentation-restore', 'documentation-relink', 'apply', 'templates', 'import-assets', 'register-drop', 'copy-asset-image', 'directory-change',
  'edit-text-asset', 'replace-asset', 'open-edit-copy', 'import-edit-copy', 'discard-edit-copy',
  'open-asset', 'download-asset', 'run-palette', 'run-metadata', 'run-comparison',
  'backup-export', 'backup-inspect', 'backup-restore', 'logs-export', 'remove-project',
  'dataset-read', 'dataset-export', 'scheme-read', 'scheme-export', 'scheme-export-pdf', 'pipeline-batch', 'pipeline-components-install', 'workflow-run',
  'settings-save', 'settings-backup-export', 'settings-backup-inspect', 'settings-backup-restore', 'workflow-step',
]);
const appActions = new Set([
  'backup-inspect', 'logs-export', 'settings-save', 'pipeline-components-install',
  'settings-backup-export', 'settings-backup-inspect', 'settings-backup-restore',
]);
const cancelWithNull = new Set([
  'create', 'open', 'archive', 'archive-restore', 'documentation-restore', 'documentation-relink', 'backup-export', 'backup-inspect', 'backup-restore',
  'dataset-read', 'scheme-read', 'replace-asset', 'open-edit-copy', 'import-edit-copy', 'logs-export',
  'settings-backup-export', 'settings-backup-inspect', 'settings-backup-restore',
]);
const cancelWithFalse = new Set(['directory-change', 'download-asset', 'discard-edit-copy', 'dataset-export', 'scheme-export', 'scheme-export-pdf']);
const metadataOperations = new Map([
  ['transcription-start', 'researchTranscription'],
  ['metadata-deep', 'metadataDeep'], ['metadata-forensic', 'metadataForensic'], ['metadata-origin', 'metadataOrigin'],
  ['metadata-export-deep', 'metadataRawExport'], ['metadata-export-forensic', 'metadataForensicExport'],
  ['metadata-export-intelligence', 'metadataIntelligenceExport'], ['metadata-export-video-timeline', 'metadataTimelineExport'],
  ['metadata-export-artifact', 'metadataEmbeddedExport'], ['metadata-export-recovered', 'metadataRecoveredExport'],

]);
const prerequisiteWarnings = new Set([
  'AUDIO_TRACK_MISSING', 'COMPONENT_OWL_VIT_REQUIRED', 'COMPONENT_WHISPER_REQUIRED', 'OPENUSD_COMPONENT_REQUIRED',
  'SEMANTIC_BUSY', 'TRANSCRIPTION_REVIEW_REQUIRED', 'TRANSCRIPTION_APPROVAL_REQUIRED', 'TRANSCRIPTION_BUSY',
  'TRANSCRIPTION_NO_SPEECH',
]);
const privacyOperations = new Map([
  ['redaction-find-masks', 'searchRedactionMasks'],
]);
const backgroundActions = new Map([
  ['editor-open-canvas-image', 'pipeline-preview'], ['pipeline-scope-pixels', 'pipeline-preview'],
  ['scope-pixels', 'image-analysis'],
  ['video-open', 'media-playback'], ['directory-video-open', 'media-playback'], ['viewer-asset', 'media-playback'],
  ['audio-scope', 'audio-analysis'], ['oscilloscope-segment', 'audio-analysis'],
  ['media-waveform', 'audio-analysis'], ['model-open', 'model-preview'], ['html-preview', 'html-preview'],
]);
const audioOperations = new Map([
  ['audio-scope', 'audioOverview'], ['oscilloscope-segment', 'oscilloscopeSamples'], ['media-waveform', 'playbackWaveform'],
]);
const componentOperations = new Map([
  ['sam3', 'Sam3'], ['owlVit', 'OwlVit'], ['whisper', 'Whisper'], ['openUsd', 'OpenUsd'],
]);
const imageScopeOperations = new Map([
  ['scope-pixels', { display: 'imageScopePixels', exposure: 'exposurePixels' }],
  ['pipeline-scope-pixels', { display: 'pipelineScopePixels', exposure: 'pipelineExposurePixels', fullDisplay: 'pipelineWavelengthFullFrame' }],
]);
const referenceAdds = new Set(['add', 'addConnected']);
const monitorOperations = new Map([
  ['gpu', 'exposureWebGpu'], ['small-frame', 'exposureCpuSmall'], ['source-precision', 'exposureCpuPrecision'],
  ['acceleration-disabled', 'exposureCpuDisabled'], ['webgpu-unavailable', 'exposureCpuUnavailable'],
  ['webgpu-buffer-limit', 'exposureCpuLimit'], ['webgpu-render-failed', 'exposureCpuFallback'],
  ['webgpu-statistics-failed', 'exposureStatisticsCpuFallback'], ['wavelength-gpu', 'wavelengthWebGpu'],
  ['wavelength-exact', 'wavelengthExactCpu'], ['wavelength-exact-failed', 'wavelengthExactFailed'],
  ['exposure-measurement-failed', 'exposureMeasurementFailed'], ['exposure-export-failed', 'exposureExportFailed'],
]);
const monitorKinds = new Set(['falseColor', 'stopZone', 'zebra', 'wavelength']);
const monitorErrors = new Map([
  ['webgpu-render-failed', 'EXPOSURE_GPU_RENDER'], ['webgpu-statistics-failed', 'EXPOSURE_GPU_STATISTICS'],
  ['exposure-measurement-failed', 'EXPOSURE_MEASUREMENT_FAILED'], ['exposure-export-failed', 'EXPOSURE_EXPORT_FAILED'],
  ['wavelength-exact-failed', 'WAVELENGTH_EXACT_FAILED'],
]);
const exposureSample = mode => mode === 'native' || mode === 'exposure';
const transientCodes = new Set(['CORE_BUSY', 'PROJECT_BUSY', 'PROJECT_CHANGED', 'SOURCE_CHANGED', 'PREVIEW_SUPERSEDED']);

const levels = new Set(['debug', 'info', 'warning', 'error']);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const operationName = /^[a-zA-Z0-9.-]{1,48}$/;
const internalCode = /^[A-Z0-9_]{1,64}$/;
const validId = value => typeof value === 'string' && uuid.test(value) ? value : undefined;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const codeName = value => typeof value === 'string' && internalCode.test(value) ? value : undefined;
const name = value => typeof value === 'string' && operationName.test(value) ? value : undefined;
const invalid = message => ({ ok: false, error: { code: 'INVALID_INPUT', message } });
export const logsUnavailable = { ok: false, error: { code: 'LOGS_UNAVAILABLE', message: 'Forge diagnostics are unavailable.' } };

function detailsFor(action, input, reply, started) {
  const result = reply.value;
  const change = action === 'apply' ? input?.change : undefined;
  const nodeId = change?.target?.nodeId ?? change?.node?.id ?? change?.id ?? input?.scopeId ?? input?.targetId ?? input?.nodeId ?? input?.layoutId;
  const imported = (action === 'import-assets' || action === 'layout-auto-mask') && Array.isArray(result?.items)
    ? result.items.filter(item => item?.asset).length : undefined;
  const groupsChanged = reply.ok && change
    ? new Set([change.groupMembership, change.previousGroupMembership].flatMap(groups =>
      Array.isArray(groups) ? groups.map(group => validId(group?.id)).filter(Boolean) : [])).size : 0;
  return {
    operation: name(change?.kind), nodeId: validId(nodeId),
    revision: count(result?.revision ?? result?.view?.revision ?? input?.baseRevision),
    durationMs: count(Math.round(performance.now() - started)),
    completed: action === 'workflow-run' ? count(result?.success) : action === 'documentation-relink' ? count(result?.count) : imported,
    failed: action === 'documentation-restore' ? count(result?.missingAssets?.length ?? 0)
      : action === 'workflow-run' ? count(result?.failed) : imported === undefined ? undefined : result.items.length - imported,
    groupsChanged: groupsChanged || undefined,
  };
}

export class DesktopDiagnostics {
  #executable;
  #profile;
  #onHealth;
  #onStored;
  #core;
  #opening;
  #pending = 0;
  #queue = Promise.resolve();
  #fault = false;
  #spaceLow = false;
  #closing = false;
  #timer;
  #recentFailures = new Map();

  constructor(executable, profile, onHealth, onStored = () => {}) {
    this.#executable = executable;
    this.#profile = profile;
    this.#onHealth = onHealth;
    this.#onStored = onStored;
  }

  async start() {
    this.#timer ??= setInterval(() => {
      void this.#enqueue(() => this.#request({ kind: 'diagnosticsMaintain' })).then(result => {
        if (!result.ok && !this.#closing) this.#noticeLoss();
        else if (result.ok) this.#onStored();
      });
    }, maintenanceInterval);
    this.#timer.unref();
    await this.#record('start', 'success', {});
  }

  async stop() {
    this.#closing = true;
    clearInterval(this.#timer);
    await this.#queue;
    if (!this.#core) return;
    try {
      await this.#write('exit', 'success', { occurredAt: Date.now() });
    } catch {
      // The shutdown continues when the diagnostics store is unavailable.
    } finally {
      this.#core?.close();
    }
  }

  aiActivity({ projectId, nodeId, operation, outcome, duration, revision, completed, failed, correlationId, trigger }) {
    const errorCode = outcome === 'denied' ? 'FORBIDDEN' : outcome === 'error'
      ? (operation === 'aiHistory' ? 'AI_HISTORY' : 'AI_WORKSPACE') : undefined;
    return this.#record('ai-workspace', outcome, {
      projectId, correlationId, errorCode, details: {
        nodeId: validId(nodeId), operation: name(operation), trigger, durationMs: count(duration),
        revision: count(revision), completed: count(completed), failed: count(failed),
      },
    });
  }

  agentPermission(client, operation, outcome) {
    if (!['Codex', 'Antigravity', 'Local'].includes(client)) return;
    return this.#record('workflow-step', outcome, {
      errorCode: outcome === 'denied' ? 'FORBIDDEN' : undefined,
      details: { operation: 'agent' + client + operation, trigger: 'agent' },
    });
  }

  deny() {
    return this.#record('access-denied', 'denied', { errorCode: 'FORBIDDEN' });
  }

  observe(command, previousProjectId, reply, input, started) {
    const location = command === 'project-location-change';
    const hardware = command === 'hardware-acceleration-save';
    const intelligence = command === 'metadata-intelligence';
    const metadata = intelligence || metadataOperations.has(command);
    const privacyOperation = privacyOperations.get(command);
    const componentAction = command === 'agent-component' ? input?.operation : command === 'pipeline-components-install' ? 'install'
      : command === 'pipeline-components-remove' ? 'remove' : command === 'pipeline-components-cancel' ? 'cancel' : undefined;
    const layoutMask = command === 'layout-auto-mask';
    const templateAction = command === 'template-save' ? 'save' : command === 'template-remove' ? 'delete' : undefined;
    const templateCanvas = input?.canvas === 'space' ? 'Space' : input?.canvas === 'pipeline' ? 'Pipeline' : undefined;
    const templateOperation = templateAction && templateCanvas ? templateAction + templateCanvas + 'Template'
      : command === 'apply' && input?.change?.kind === 'insertTemplate' ? 'insertSpaceTemplate'
      : command === 'apply' && input?.change?.kind === 'editEditorCanvas' && input.change.templateId ? 'insertPipelineTemplate'
      : undefined;
    const setup = command === 'project-setup' ? new Map([
      ['history', 'setupHistory'], ['readme', 'setupReadme'], ['agents', 'setupAgents'], ['ssh', 'setupSsh'],
    ]).get(input?.action) : undefined;
    let action = setup ? 'workflow-step' : templateAction ? 'templates' : componentAction ? 'pipeline-components-install'
      : metadata || privacyOperation ? 'run-metadata' : layoutMask ? 'workflow-step'
      : location || hardware || command === 'save-blocked-hosts' ? 'settings-save' : command === 'remove-recent' ? 'remove-project' : command;
    const autoRefresh = command === 'settings-save' ? input?.preferences?.desktop?.refreshImportedFiles : undefined;
    const layoutSave = command === 'apply' && input?.change?.kind === 'editWorkflow' && typeof input.change.config?.canvas === 'string';
    const addedType = command === 'apply' && referenceAdds.has(input?.change?.kind)
      ? input.change.node?.content?.typeId : undefined;
    const addedOperation = addedType === 'forge.reference-monitor' ? 'addReferenceMonitor'
      : addedType === 'forge.wavelength' ? 'addWavelengthMonitor'
      : addedType === 'forge.typing-trainer' ? 'addTypingTrainer'
      : addedType === 'forge.translation-trainer' ? 'addTranslationTrainer' : undefined;
    if (addedOperation === 'addTranslationTrainer' || input?.change?.kind === 'editTranslationTrainer') return reply;
    const transferOperation = command === 'apply' && input?.change?.kind === 'paste' && input.change.pastedFromSchematic === true
      ? 'pasteFromSchematic'
      : command === 'apply' && input?.change?.kind === 'editScheme' && input.change.pastedFromSpace === true
        ? 'pasteFromSpace' : undefined;
    if (command === 'register-drop') {
      if (!reply.ok && validId(previousProjectId)) void this.#record('import-assets', 'warning', {
        projectId: previousProjectId, errorCode: codeName(reply.error.code),
        details: { operation: 'importDrop' },
      });
      return reply;
    }
    const scopeOperations = imageScopeOperations.get(command);
    const operation = setup ?? templateOperation ?? transferOperation ?? addedOperation ?? privacyOperation ?? (intelligence ? (input?.fullVideo === true ? 'metadataFullVideo' : 'metadataIntelligence')
      : metadata ? metadataOperations.get(command)
      : command === 'save-blocked-hosts' ? 'saveBlockedHosts'
      : command === 'apply' && input?.change?.kind === 'editWorkflow' && [1, 2, 3, 4, 5, 6, 7].includes(input.change.config?.revisionSources)
        ? (input.change.config.revisionSources & 2 ? 'documentationSnapshot' : 'documentationAssets')
      : location ? (input === true ? 'resetProjectFolder' : 'chooseProjectFolder')
      : hardware && typeof input === 'boolean' ? (input ? 'enableHardwareAcceleration' : 'disableHardwareAcceleration')
      : typeof autoRefresh === 'boolean' ? (autoRefresh ? 'enableImportedFileRefresh' : 'disableImportedFileRefresh')
      : command === 'apply' && input?.change?.kind === 'setMetadataData' && typeof input.change.detailed === 'boolean'
        ? (input.change.detailed ? 'metadataPrivateData' : 'metadataPublicData')
      : layoutSave ? 'layoutSave'
      : command === 'import-assets'
        ? (validId(input?.layoutId) ? (input?.dropToken !== undefined ? 'layoutImportDrop' : 'layoutImportPicker')
          : input?.dropToken !== undefined ? 'importDrop' : input?.clipboardImageToken !== undefined ? 'importClipboard' : 'importPicker')
      : componentAction && componentOperations.has(input?.component ?? input) ? componentAction + componentOperations.get(input?.component ?? input)
      : layoutMask ? 'layoutAutoMask'
      : scopeOperations ? (exposureSample(input?.sampleMode) ? scopeOperations.exposure
        : input?.sampleMode === 'fullDisplay' ? scopeOperations.fullDisplay ?? scopeOperations.display : scopeOperations.display)
      : audioOperations.get(command));
    if (componentAction && !operation) return reply;
    if (privacyOperation && !reply.ok && transientCodes.has(reply.error.code)) return reply;
    if (command === 'run-metadata' && !reply.ok && transientCodes.has(reply.error.code)) return reply;
    if (!actions.has(action)) {
      action = command === 'live-editor-update' && reply.error?.code === 'EDITOR_DRAFT_SAVE'
        ? 'editor-draft-save' : backgroundActions.get(command);
      if (!action || reply.ok || transientCodes.has(reply.error.code) ||
          (action === 'pipeline-preview' && reply.error.code === 'PIPELINE_COMPONENT_REQUIRED')) return reply;
      const key = JSON.stringify([command, operation, validId(input?.projectId ?? previousProjectId),
        validId(input?.scopeId ?? input?.nodeId ?? input?.targetId), codeName(reply.error.code)]);
      const previous = this.#recentFailures.get(key);
      const now = Date.now();
      if (previous !== undefined && now - previous < 15_000) return reply;
      this.#recentFailures.delete(key);
      this.#recentFailures.set(key, now);
      if (this.#recentFailures.size > 64) this.#recentFailures.delete(this.#recentFailures.keys().next().value);
    }
    const details = detailsFor(layoutMask ? command : action, input, reply, started);
    if (operation) details.operation = operation;
    if (input?.agentRequestId || input?.agentImport || command === 'agent-component') details.trigger = 'agent';
    if (command === 'apply' && input?.agentRequestId) {
      details.operation = input.change.kind === 'editScheme' ? 'agentSchematic'
        : input.change.kind === 'editEditorCanvas' ? 'agentPipeline' : 'agentSpace';
    }
    if (addedOperation) details.nodeId = validId(input.change.node.id);
    const code = reply.ok ? (details.failed ? (action === 'workflow-run' ? 'WORKFLOW_FAILED' : action === 'documentation-restore' ? 'DOCUMENTATION_ASSETS_MISSING' : 'IMPORT_PARTIAL') :
      reply.warning ? 'PROJECT_CATALOG' : null) : reply.error.code;
    const canceled = reply.ok
      ? (reply.value === null && (location || cancelWithNull.has(action))) || (reply.value === false && (metadata || cancelWithFalse.has(action)))
      : code === 'CANCELLED' || code === 'IMPORT_CANCELED' || code === 'SEMANTIC_CANCELED' || code === 'PIPELINE_COMPONENT_CANCELED' || code === 'TRANSCRIPTION_CANCELED';
    const outcome = canceled ? 'canceled' : code === 'FORBIDDEN' ? 'denied' :
      code === 'SETUP_EXISTS' || prerequisiteWarnings.has(code) || (metadata && code === 'SOURCE_CHANGED')
        ? 'warning' : reply.ok ? (code ? 'warning' : 'success') : 'error';
    const projectId = appActions.has(action) || command === 'template-remove' ? null :
      reply.value?.space?.projectId ?? reply.value?.projectId ?? input?.projectId ?? previousProjectId;
    const correlationId = validId(reply.correlationId) ?? validId(reply.value?.pulse) ?? validId(input?.operationId) ?? randomUUID();
    void this.#record(action, outcome, { projectId, errorCode: code, correlationId, details });
    return reply.ok ? reply : { ...reply, error: { ...reply.error, correlationId } };
  }

  importRefresh({ projectId, revision, completed, failed, duration }) {
    return this.#record('refresh-imported-files', failed ? 'warning' : 'success', {
      projectId, errorCode: failed ? 'IMPORTED_REFRESH_REJECTED' : undefined,
      details: { revision: count(revision), completed: count(completed), failed: count(failed),
        durationMs: count(Math.round(duration)) },
    });
  }

  builtInComponents({ duration, errorCode }) {
    return this.#record('pipeline-components-install', errorCode ? 'error' : 'success', {
      errorCode, details: { operation: 'prepareBuiltInComponents', durationMs: count(Math.round(duration)) },
    });
  }

  metadataRuntime({ duration, errorCode }) {
    return this.#record('run-metadata', errorCode ? 'error' : 'success', {
      errorCode, details: { operation: 'metadataRuntime', durationMs: count(Math.round(duration)) },
    });
  }

  workflowStep({ projectId, nodeId, type, pulse, trigger, duration, errorCode, revision, cleaning, layoutRun }) {
    const partial = (errorCode === 'CLEAN_PARTIAL' && cleaning?.cleaned > 0) || errorCode === 'LAYOUT_EXPORT_PARTIAL';
    const canceled = errorCode === 'TERMINAL_STOPPED' || errorCode === 'TERMINAL_DECLINED';
    const outcome = canceled ? 'canceled' : partial ? 'warning' : errorCode ? 'error' : 'success';
    const mode = cleaning?.mode;
    const operation = mode === 'safe' ? 'metadataCleanerSafe' : mode === 'uncompromising' ? 'metadataCleanerUncompromising' : layoutRun?.operation ?? type;
    return this.#record('workflow-step', outcome, {
      projectId, correlationId: pulse, errorCode,
      details: { nodeId: validId(nodeId), operation: name(operation), trigger, revision: count(revision),
        completed: count(cleaning?.cleaned ?? layoutRun?.completed), failed: count(cleaning?.failed ?? layoutRun?.failed),
        cleaningMode: mode === 'balance' || mode === 'full' ? mode : undefined,
        durationMs: duration === undefined ? undefined : count(Math.round(duration)) },
    });
  }

  editorRender({ projectId, nodeId, pulse, trigger, requestedBy, duration, backend, fallback, errorCode }) {
    const operation = requestedBy === 'saver' ? 'editorRenderSaver'
      : requestedBy === 'signal' ? 'editorRenderSignal' : 'editorRenderManual';
    const canceled = errorCode === 'SOURCE_CHANGED' || errorCode === 'CANCELLED';
    return this.#record('workflow-step', canceled ? 'canceled' : errorCode ? 'error' : 'success', {
      projectId, correlationId: pulse ?? randomUUID(), errorCode: errorCode === 'EDITOR_RENDER' ? 'EDITOR_VIDEO_RENDER' : errorCode,
      details: { nodeId: validId(nodeId), operation, trigger, renderBackend: backend, renderFallback: fallback,
        durationMs: count(Math.round(duration)) },
    });
  }

  processExit(action, reason) {
    if (this.#closing || reason === 'clean-exit') return;
    void this.#record(action, 'error', {
      errorCode: action === 'renderer-exit' ? 'RENDERER_EXIT' : 'GPU_EXIT',
      details: { operation: name(reason) },
    });
  }

  async page(selection) {
    const request = selection && Object.hasOwn(selection, 'before') ? selection : { before: selection ?? null };
    const { before, level, query, limit } = request;
    if (before !== null && (!Number.isSafeInteger(before?.occurredAt) || before.occurredAt < 0 ||
        !Number.isSafeInteger(before?.sequence) || before.sequence < 1)) return invalid('Invalid log cursor.');
    if ((level !== undefined && !levels.has(level)) ||
        (query !== undefined && (typeof query !== 'string' || query.length > 96)) ||
        (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200))) return invalid('Invalid log filter.');
    const cursor = before === null ? null : { occurredAt: before.occurredAt, sequence: before.sequence };
    const result = await this.#enqueue(() => this.#request({ kind: 'diagnosticsPage', before: cursor, filter: { level, query, limit } }));
    if (result.ok) this.#updateSpace(result.value?.spaceLow === true);
    return result.ok ? { ...result, value: { ...result.value, recordingIssue: this.#fault } } : result;
  }

  async clean(maintenance) {
    const result = await this.#enqueue(() => this.#request({ kind: 'diagnosticsClean', maintenance }));
    if (result.ok) this.#onStored();
    return result;
  }

  webHardReload({ projectId, nodeId, cinema }) {
    return this.#record('workflow-step', 'success', {
      projectId, details: { nodeId: validId(nodeId), operation: cinema ? 'cinemaHardReload' : 'webHardReload' },
    });
  }

  cinemaAction({ projectId, nodeId }, operation, started, errorCode) {
    return this.#record('workflow-step', errorCode ? 'error' : 'success', {
      projectId, errorCode,
      details: { nodeId: validId(nodeId), operation, durationMs: count(Math.round(performance.now() - started)) },
    });
  }

  linkInspection(projectId, nodeId, level, deep = false, started = performance.now()) {
    const operation = deep ? 'inspectLinkPage' : 'checkLink';
    return this.#record('workflow-step', level === 'green' ? 'success' : 'warning', {
      projectId, errorCode: level === 'red' ? 'LINK_BLOCKED' : level === 'yellow' ? 'LINK_WARNING' : undefined,
      details: { nodeId: validId(nodeId), operation, durationMs: count(Math.round(performance.now() - started)) },
    });
  }

  linkActivity({ projectId, nodeId, operation, outcome, errorCode, runId, started, agent, count: links }) {
    return this.#record('workflow-step', outcome, {
      projectId, errorCode, correlationId: runId,
      details: { nodeId: validId(nodeId), operation, completed: count(links),
        trigger: agent ? 'agent' : undefined, durationMs: count(Math.round(performance.now() - started)) },
    });
  }

  linkDecision(projectId, nodeId, operation) {
    return this.#record('workflow-step', operation === 'approveLink' ? 'success' : 'canceled', {
      projectId, details: { nodeId: validId(nodeId), operation },
    });
  }

  webProxy({ projectId, nodeId, sourceKey }, enabled, applied, started) {
    const operation = sourceKey ? (enabled ? 'sourcesProxyConnect' : 'sourcesProxyDisconnect')
      : enabled ? 'webProxyConnect' : 'webProxyDisconnect';
    return this.#record('workflow-step', applied ? 'success' : 'warning', {
      projectId, errorCode: applied ? undefined : 'WEB_PROXY_NOT_APPLIED',
      details: { nodeId: validId(nodeId), operation, durationMs: count(Math.round(performance.now() - started)) },
    });
  }

  monitorBackend({ projectId, nodeId, pipeline, backend, kind }) {
    const operation = monitorOperations.get(backend);
    if (!validId(projectId) || !validId(nodeId) || !operation) return;
    const key = JSON.stringify([projectId, nodeId, operation, pipeline === true]);
    const now = Date.now();
    if (now - (this.#recentFailures.get(key) ?? 0) < 30_000) return;
    this.#recentFailures.delete(key);
    this.#recentFailures.set(key, now);
    if (this.#recentFailures.size > 64) this.#recentFailures.delete(this.#recentFailures.keys().next().value);
    const errorCode = monitorErrors.get(backend);
    void this.#record(pipeline === true ? 'pipeline-preview' : 'image-analysis', errorCode ? 'warning' : 'success', {
      projectId, errorCode, details: { nodeId, operation, monitorKind: monitorKinds.has(kind) ? kind : undefined },
    });
  }

  async updaterUnavailable() {
    const correlationId = randomUUID();
    await this.#record('update-check', 'warning', { errorCode: 'UPDATER_UNAVAILABLE', correlationId });
    return correlationId;
  }

  recordUpdate(job) {
    const staged = job.phase === 'staged';
    const failure = job.downloadHttpError && { stage: 'download', code: 'packageHttp', http: job.downloadHttpError };
    return this.#record('update-stage', staged ? 'success' : 'error', {
      errorCode: staged ? null : 'UPDATE_PREPARATION_FAILED', correlationId: job.id, updateFailure: failure,
    });
  }

  async recordUpdateMetadata(action, { code, http, state, retryAfterSeconds }) {
    const correlationId = randomUUID();
    const limited = action === 'update-check' && retryAfterSeconds !== undefined;
    await this.#record(action, limited ? 'warning' : 'error', {
      errorCode: limited ? 'UPDATE_CHECK_RATE_LIMITED' : 'UPDATE_CHANNEL_FAILED', correlationId,
      updateFailure: { stage: 'metadata', code, http, retryAfterSeconds: limited ? retryAfterSeconds : undefined,
        installedVersionVerified: limited ? state === 'latestMatchesInstalled' : undefined },
    });
    return correlationId;
  }

  export(destination, update) {
    return this.#enqueue(() => this.#request({ kind: 'diagnosticsExport', destination, update }));
  }

  #record(action, outcome, fields) {
    const observed = { occurredAt: Date.now(), ...fields };
    return this.#enqueue(() => this.#write(action, outcome, observed)).then(result => {
      if (!result.ok) this.#noticeLoss();
      return result;
    });
  }

  #enqueue(job) {
    if (this.#closing || this.#pending >= maxQueued) return Promise.resolve(logsUnavailable);
    this.#pending++;
    const run = this.#queue.then(job).catch(() => logsUnavailable);
    this.#queue = run.then(() => { this.#pending--; });
    return run;
  }

  async #request(command) {
    if (!this.#opening) {
      this.#core = new CoreClient(this.#executable);
      this.#opening = this.#core.request({ kind: 'diagnosticsOpen', profile: this.#profile });
    }
    try {
      const opened = await this.#opening;
      if (!opened.ok) throw new Error('Could not open diagnostics.');
      return await this.#core.request(command);
    } catch {
      this.#core.close();
      this.#opening = undefined;
      return logsUnavailable;
    }
  }

  async #write(action, outcome, fields) {
    const { projectId, errorCode, correlationId, updateFailure, details, occurredAt } = fields;
    const result = await this.#request({
      kind: 'diagnosticsRecord',
      observation: {
        action, outcome, correlationId: validId(correlationId) ?? randomUUID(), projectId: validId(projectId),
        errorCode: codeName(errorCode), updateFailure, details, occurredAt,
      },
    });
    if (result.ok) {
      this.#updateSpace(result.value?.spaceLow === true);
      this.#onStored();
    }
    return result;
  }

  #noticeLoss() {
    if (this.#fault) return;
    this.#fault = true;
    this.#onHealth({ recordingIssue: this.#fault, spaceLow: this.#spaceLow });
  }

  #updateSpace(value) {
    if (this.#spaceLow === value) return;
    this.#spaceLow = value;
    this.#onHealth({ recordingIssue: this.#fault, spaceLow: this.#spaceLow });
  }
}
