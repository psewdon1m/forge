import type { AgentRequest, AgentSurface } from './agent-graph';
import type { ProjectChange, ProjectView, Reply, PipelineComponentId } from './project-api';
import { arrowGeometry, arrowType, completeArrow } from './space-arrows';
import { typingDocument } from './typing-training';
import { translationDocument } from './translation-training';
import { reconcileGroupMembers } from './group-membership';
import { offsetGroup } from './space-groups';
import { cloneSchemeGraph, schematicToSpace, spaceToSchematic } from './canvas-clipboard';
import { hasInitialEditorView } from './editor-graph';

type Api = NonNullable<Window['forge']>['project'];
export function value<T>(reply: Reply<T>) {
  if (!reply.ok) throw new Error(reply.error.message);
  return reply.value;
}

export async function profileAction(api: Api, request: AgentRequest) {
  const { name, args } = request;
  if (name === 'get_settings') {
    const preferences = value(await api.readSettings());
    if (args.includeAI !== true) return preferences;
    const status = value(await api.ai({ op: 'connections' }));
    return { ...preferences, ai: { initialProfile: status.initialProfile, runtime: status.runtime, managed: status.managed,
      running: status.running, clients: status.clients.map((c: {id:string; enabled:boolean; models:unknown[]}) =>
        ({ id: c.id, enabled: c.enabled, models: c.models.length })) } };
  }
  if (name === 'set_settings') {
    if (!args.preferences || !Number.isSafeInteger(args.revision)) throw new Error('Read the current settings first.');
    return value(await api.saveSettings({ baseRevision: args.revision!, preferences: args.preferences }));
  }
  if (name === 'agent_logs') {
    const query = args.component === 'ai' ? 'component:ai workspace'
      : args.component === 'setup' ? 'component:project setup'
      : args.component === 'research' ? 'component:research' : 'component:agents';
    const page = value(await api.logsPage({ before: null, query, limit: 50 }));
    return { rows: page.rows, older: page.older };
  }
  if (name === 'components') {
    const status = value(await api.pipelineComponentsStatus());
    if (!args.operation || args.operation === 'status') return status;
    const id = args.component as PipelineComponentId;
    if (!status.some(item => item.id === id && !item.builtIn)) throw new Error('Choose a downloadable component.');
    if (args.operation === 'cancel') return value(await api.cancelPipelineComponent(id));
    if (args.operation === 'install' || args.operation === 'remove') {
      const approved = value(await api.agentComponent({ id: request.id, component: id, operation: args.operation }));
      return approved;
    }
    throw new Error('Choose status, install, cancel or remove.');
  }
  if (name === 'remove_template') {
    if (!args.nodeId || !['space', 'pipeline'].includes(args.canvasId ?? '')) throw new Error('Choose a template ID and library.');
    const item = value(await api.listTemplates()).find(item => item.id === args.nodeId && item.canvas === args.canvasId);
    if (!item) throw new Error('Unknown template.');
    value(await api.removeTemplate({ id: item.id, canvas: item.canvas }));
    return { removed: item.id };
  }
  if (name === 'check_link') {
    if (!request.projectId || !args.address) throw new Error('Open a project and supply the address.');
    const report = value(await api.checkLink({ projectId: request.projectId, address: args.address,
      expected: args.expectedHost, expectedObject: args.expectedObject, agentRequestId: request.id }));
    return { ...report, findings: report.detail?.findings ?? [] };
  }
}

export async function fileOperation(api: Api, surface: AgentSurface, request: AgentRequest) {
  const { args, projectId, name } = request;
  const nodeId = args.nodeId!;
  const node = surface.view.space.nodes.find(item => item.id === nodeId);
  const kind = surface.cards.get(nodeId)?.kind;
  const input = { projectId, nodeId, baseRevision: surface.view.revision, agentRequestId: request.id };
  if (name === 'git') {
    if (kind !== 'git') throw new Error('Choose a Git node.');
    if (args.operation === 'bind' && args.directory) return value(await api.gitBind({ ...input, directory: args.directory }));
    if (args.operation === 'unbind') {
      value(await api.gitUnbind(input));
      return { unbound: true };
    }
    if (args.operation === 'read') return value(await api.gitRead(input));
    if (args.operation === 'diff' && args.gitRevision && args.side && args.text) {
      return value(await api.gitDiff({ ...input, revision: args.gitRevision, path: args.text, side: args.side }));
    }
    if (args.operation === 'mutate' && args.gitAction && args.gitRevision) {
      return value(await api.gitMutate({ ...input, revision: args.gitRevision, action: args.gitAction }));
    }
    throw new Error('Choose a Git operation and supply its parameters.');
  }
  if (name === 'directory_action') {
    if (kind !== 'directory' || !args.directoryChange) throw new Error('Choose a Directory and a file operation.');
    return { changed: value(await api.changeDirectory({ ...input, change: args.directoryChange })) };
  }
  if (name === 'export_node') {
    const destination = args.destination;
    if (!destination || !node) throw new Error('Choose a node and a new filename.');
    if (kind === 'scheme' && node.content.kind === 'portal' && args.operation === 'pdf') {
      const { exportSchemePdf } = await import('./scheme-pdf');
      const error = await exportSchemePdf({ ...input, destination }, JSON.parse(node.content.payload));
      if (error) throw new Error(error);
    } else if (kind === 'scheme' && args.operation === 'json') {
      if (!value(await api.schemeExport({ ...input, destination }))) throw new Error('Export canceled.');
    } else if (kind === 'dataset' && ['csv', 'tsv', 'xlsx'].includes(args.operation ?? '')) {
      const workbook = value(await api.datasetWorkbook(input));
      if (!destination.toLowerCase().endsWith('.' + args.operation)) throw new Error('Choose a filename matching the export format.');
      if (!value(await api.exportWorkbook({ ...input, destination, sourceRevision: workbook.sourceRevision, sheet: 0, title: workbook.workbook.title }))) {
        throw new Error('Export canceled.');
      }
    } else throw new Error('Choose a Schematic PDF or JSON, or a Dataset CSV, TSV or XLSX.');
    return { destination };
  }
  if (name === 'site_action') {
    if (kind === 'sources' && args.operation === 'proxy_status') return value(await api.sourceGateStatus(input));
    if (kind === 'sources' && args.operation === 'disable-proxy') return value(await api.sourceGateSet({ ...input, link: null }));
    if (kind === 'sources' && args.operation === 'set-proxy' && args.address) return value(await api.sourceGateSet({ ...input, link: args.address }));
    if (kind !== 'site' && kind !== 'cinemaViewer') throw new Error('Choose an active Web or Cinema node.');
    const { lease, cinema, status } = value(await api.agentSite({ id: request.id, nodeId }));
    const action = args.operation;
    if (action === 'status' || action === 'proxy_status') return status;
    if (action === 'set-proxy' && args.address) return { accepted: value(await api.siteCommand({ lease, action, link: args.address, agentRequestId: request.id })) };
    if (action === 'go' && args.address) return { accepted: value(await api.siteCommand({ lease, action, address: args.address })) };
    if (action === 'reload' || action === 'hard-reload' || action === 'back' || action === 'forward' || action === 'mute' ||
        action === 'cinema-play' || action === 'cinema-pause' || action === 'cinema-expand' || action === 'cinema-restore' ||
        action === 'disable-proxy' || action === 'cancel-download' || action === 'dismiss-download') {
      return { accepted: value(await api.siteCommand({ lease, action, agentRequestId: request.id })) };
    }
    if (cinema) {
      const edit: import('./project-api').CinemaAction | undefined = action === 'note' && args.text ? { kind: 'note' as const, text: args.text }
        : action === 'capture' || action === 'test' || action === 'open' ? { kind: action }
        : action === 'delete' && args.entryId ? { kind: action, id: args.entryId }
        : action === 'setTime' && args.entryId && args.timeMs !== undefined ? { kind: action, id: args.entryId, timeMs: args.timeMs } : undefined;
      if (edit) {
        const result = value(await api.cinemaEdit({ lease, action: edit }));
        return { revision: result.revision, entries: result.journal.sessions.at(-1)?.entries };
      }
    }
    throw new Error('Choose an available Web or Cinema command.');
  }
}

export async function inspectData(api: Api, view: ProjectView, nodeId: string, kind: string, agentRequestId: string) {
  const projectId = view.space.projectId;
  const target = { projectId, targetId: nodeId };
  const node = view.space.nodes.find(item => item.id === nodeId)!;
  if (kind === 'dataset') return value(await api.datasetWorkbook({ projectId, nodeId }));
  if (kind === 'gallery') return value(await api.galleryPage({ projectId, nodeId, offset: 0, limit: 100 }));
  if (kind === 'pool') return value(await api.poolContents({ projectId, nodeId }));
  if (kind === 'git') return value(await api.gitRead({ projectId, nodeId }));
  if (kind === 'directory') return value(await api.directoryList({ projectId, nodeId, folder: [] }));
  if (kind === 'research') return value(await api.researchStatus(target));
  if (kind === 'palette') return value(await api.paletteStatus(target));
  if (kind === 'metadata') return value(await api.metadataStatus(target));
  if (kind === 'comparison') {
    const sources = [];
    for (const link of view.resolvedLinks ?? view.space.links ?? []) {
      if (link.target.nodeId !== nodeId || link.target.portId !== 'sources') continue;
      const linkId = link.id;
      const choices = value(await api.comparisonChoices({ ...target, linkId, offset: 0, limit: 100 }));
      sources.push({ linkId, sourceRevision: choices.sourceRevision, total: choices.total,
        items: choices.items.map(({ name, asset }) => ({ name, versionId: asset?.versionId ?? null })) });
    }
    return { ...value(await api.comparisonStatus(target)), sources };
  }
  if (kind === 'converter') return value(await api.converterFormats(target));
  if (kind === 'metadataCleaner') return value(await api.metadataCleanerStatus(target));
  if (kind === 'contentRedaction') return value(await api.redactionInputs(target));
  if (kind === 'linkInspection' && node.content.kind === 'portal') {
    const input = value(await api.linkInspection({ ...target, agentRequestId }));
    const saved = JSON.parse(node.content.payload) as import('./project-api').LinkInspectionReport;
    if (saved.sourceRevision === input.sourceRevision && saved.rows?.length) return saved.rows;
    return input.report;
  }
  if (node.content.kind === 'portal') {
    const data = JSON.parse(node.content.payload);
    if (kind === 'typingTrainer') return typingDocument(node.content.payload);
    if (kind === 'translationTrainer') return translationDocument(node.content.payload);
    if (kind === 'sources') return (data.links ?? []).map((link: { url: string; title?: string }) => ({
      title: link.title, host: new URL(link.url).hostname,
    }));
    if (kind === 'cinemaViewer') return { sessions: data.sessions?.map((session: { url: string; entries: unknown[] }) =>
      ({ host: new URL(session.url).hostname, entries: session.entries })), palette: value(await api.cinemaPalette({ projectId, nodeId })) };
    if (kind === 'site') return { host: data.url ? new URL(data.url).hostname : undefined, anonymous: data.anonymous };
  }
}

export async function analyzeAudio(api: Api, source: import('./audio-scope-media').AudioScopeSource,
  kind: import('./space-audio-scopes').AudioScopeKind, args: AgentRequest['args']) {
  const { decodeAudioMeasurement, base64Buffer } = await import('./audio-scope-media');
  const { traceWindow, spectrumSlice, envelopeAt, spectrumColumn } = await import('./audio-scope-data');
  const { projectId, nodeId, versionId } = source;
  const selection = { projectId, nodeId, versionId };
  const time = (args.timeMs ?? 0) / 1000;
  if (!Number.isFinite(time) || time < 0) throw new Error('Choose a nonnegative time.');
  if (kind === 'oscilloscope') {
    const segment = value(await api.oscilloscopeSegment({ ...selection, second: Math.floor(time) }));
    const trace = traceWindow({ ...segment, samples: new Float32Array(base64Buffer(segment.samples)) }, time,
      { channel: 'overlay', ms: 20, scale: 1, trigger: 'off', level: 0, points: false });
    if (!trace) throw new Error('No samples at this time.');
    const { at, ...info } = trace;
    return { kind, ...info, channels: info.labels.map((_, channel) => Array.from({ length: info.length }, (_, i) => at(i, channel))) };
  }
  const data = decodeAudioMeasurement(value(await api.audioScope({ ...selection, fftSize: args.fftSize ?? 4096 })));
  const info = { kind, duration: data.duration, sampleRate: data.sampleRate, channels: data.channels, peaks: data.peaks };
  if (kind === 'audioWaveform') {
    const step = Math.max(1, Math.ceil(data.envelopeColumns / 512));
    return { ...info, bucketSeconds: data.envelopeStep * step / data.sampleRate,
      envelope: Array.from({ length: Math.ceil(data.envelopeColumns / step) }, (_, i) => envelopeAt(data, i * step, 'envelope')) };
  }
  const slice = (at: number) => spectrumSlice(data, at, { channel: 'power', smoothing: false, peakHold: false })[0];
  const bands = { ...info, bands: data.bands, fftSize: data.fftSize, column: spectrumColumn(data, time), levelsDb: slice(time) };
  if (kind === 'frequencySpectrum') return bands;
  const columns = Math.min(data.columns, 32);
  return { ...bands, spectrogram: Array.from({ length: columns }, (_, i) => slice(i * data.duration / columns)) };
}

export async function analyzeMonitor(api: Api, source: import('./scope-media').ScopeSource,
  kind: import('./data-links').ScopeKind, node: import('./project-api').ProjectNode) {
  const { getScopeMedia, loadScopePixels, scopeMediaKey } = await import('./scope-media');
  const { videoFormat, loadVideoScopeFrame } = await import('./video-player');
  const { exposureKind, exposureSettings, measureExposure } = await import('./exposure-analysis');
  const settings = exposureSettings(node.content.kind === 'portal' ? JSON.parse(node.content.payload).config : undefined);
  const frame: import('./scope-media').ScopeFrame = videoFormat(source.asset.format)
    ? getScopeMedia(scopeMediaKey(source))?.frame ?? await loadVideoScopeFrame(source)
    : await loadScopePixels(api.scopePixels({ projectId: source.projectId, nodeId: source.nodeId, versionId: source.versionId,
      sampleMode: exposureKind(kind) ? settings.source === 'native' ? 'native' : 'exposure' : undefined }));
  const { pixels, time } = frame;
  const info = { kind, width: pixels.width, height: pixels.height, time };
  if (exposureKind(kind)) {
    const { exposurePixels } = await import('./exposure-monitor');
    const input = exposurePixels(frame);
    const result = measureExposure(kind, input, settings);
    return { ...info, width: input.width, height: input.height, summary: result.summary, profile: result.profile };
  }
  if (kind === 'wavelength') {
    const { wavelengthDistribution, firstWavelength, wavelengthStep } = await import('./wavelength-analysis');
    const result = wavelengthDistribution(pixels);
    return { ...info, ...result, counts: Array.from(result.counts), firstWavelength, wavelengthStep };
  }
  const { accumulateScopes, unpackScopes, pixelRegion } = await import('./scope-analysis');
  const requested = new Set([kind]);
  const data = unpackScopes(accumulateScopes(pixels, requested, pixelRegion(pixels)), pixels.width, requested).get(kind)!;
  if ('histogram' in data) return { ...info, ...data.histogram, counts: data.histogram.counts.map(channel => Array.from(channel)) };
  // Keep large plots compact for MCP by reporting each channel's peak.
  const density = data.density.map(({ counts, columns, rows, channel }) => {
    let total = 0;
    let peak = 0;
    let index = 0;
    counts.forEach((count, i) => {
      total += count;
      if (count > peak) { peak = count; index = i; }
    });
    return { columns, rows, channel, total, peak, x: index % columns, y: Math.floor(index / columns) };
  });
  return { ...info, density };
}

export async function analyze(api: Api, request: AgentRequest, kind: string) {
  const { args, projectId } = request;
  const target = { projectId, targetId: args.nodeId! };
  const run = { ...target, operationId: crypto.randomUUID(), baseRevision: args.revision!, agentRequestId: request.id };
  if (kind === 'metadata' && args.operation && args.operation !== 'local') {
    const resultId = args.resultId ?? value(await api.metadataStatus(target)).latest?.id;
    if (!resultId) throw new Error('Run a basic analysis first.');
    const files = value(await api.metadataFiles({ ...target, resultId, offset: 0, limit: 100 }));
    if (args.operation === 'files') return { resultId, total: files.total, files: files.files.map(({ asset, issue }) => ({
      name: asset.name, format: asset.format, versionId: asset.versionId, bytes: asset.bytes, issue,
    })) };
    const versionId = args.versionId ?? (files.total === 1 ? files.files[0]?.asset.versionId : undefined);
    if (!versionId) throw new Error('Choose a versionId from the file list.');
    const selection = { ...target, resultId, versionId };
    if (args.operation === 'deep') {
      const report = value(await api.metadataDeep(selection));
      return { resultId, versionId, report };
    }
    if (args.operation === 'forensic') {
      const report = value(await api.metadataForensic(selection));
      return { resultId, versionId, report };
    }
    if (args.operation === 'intelligence') {
      const report = value(await api.metadataIntelligence({ ...selection, language: args.language ?? 'auto',
        transcribe: args.transcribe === true, objectQueries: args.objectQueries ?? [], defaultProfile: false }));
      return { resultId, versionId, report };
    }
    throw new Error('Choose files, deep, forensic or intelligence.');
  }
  // Live previews can already be using Core's analysis slot. Retry only a rejected start.
  if (kind === 'palette' || kind === 'metadata' || kind === 'comparison') {
    const { left, right } = args;
    if (kind === 'comparison' && (!left || !right)) throw new Error('Select both inputs.');
    const deadline = Date.now() + 10000;
    for (;;) {
      const reply = kind === 'palette' ? await api.runPalette({ ...run, colors: args.colors! })
        : kind === 'metadata' ? await api.runMetadata(run)
        : await api.runComparison({ ...run, left: left!, right: right! });
      if (reply.ok) return reply.value;
      if (reply.error.code !== 'PROJECT_BUSY' || Date.now() >= deadline) throw new Error(reply.error.message);
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  if (kind === 'linkInspection') {
    if (args.operation && !['local', 'deep'].includes(args.operation)) throw new Error('Choose local for Link Inspection.');
    const input = value(await api.linkInspection({ ...target, address: args.address, agentRequestId: request.id,
      expected: args.expectedHost, expectedObject: args.expectedObject, deep: args.operation === 'deep' }));
    if (args.operation === 'deep') {
      const reply = await api.inspectPage({ ...target, context: input.context, operation: 'visit', agentRequestId: request.id,
        address: input.urls[0] ?? '', index: 0, sourceRevision: input.sourceRevision, runId: run.operationId });
      if (!reply.ok) throw new Error(reply.error.code + ' · ' + reply.error.message);
      throw new Error('The agent request cannot authorize a page visit.');
    }
    return { sourceRevision: input.sourceRevision, rows: input.report, historyWarning: input.historyWarning };
  }
  throw new Error('Choose Palette, Metadata Inspection, Comparison or Link Inspection.');
}

export function arrowChange(request: AgentRequest, view: ProjectView): ProjectChange {
  const { points, nodeId, operation } = request.args;
  if (!points || !['straight', 'bezier'].includes(operation ?? '') ||
      !completeArrow(points, operation as 'straight' | 'bezier') ||
      !points.every(point => [point.x, point.y].every(Number.isFinite)) ||
      points.every(point => point.x === points[0].x && point.y === points[0].y)) throw new Error('Provide valid arrow points.');
  const { position, size, arrow } = arrowGeometry({ kind: operation as 'straight' | 'bezier', points });
  const payload = JSON.stringify(arrow);
  if (nodeId) {
    if (!view.space.nodes.some(item => item.id === nodeId && item.content.kind === 'portal' && item.content.typeId === arrowType)) {
      throw new Error('Choose an existing Space arrow.');
    }
    return { kind: 'editArrow', id: nodeId, position, size, payload };
  }
  return { kind: 'add', node: { id: crypto.randomUUID(), label: operation === 'straight' ? 'Straight arrow' : 'Bézier arrow',
    position, size, content: { kind: 'portal', typeId: arrowType, plainId: crypto.randomUUID(), schemaVersion: 1, payload } } };
}

export function copySelection(surface: AgentSurface, request: AgentRequest) {
  const { args, projectId } = request;
  const { document, view, kind } = surface;
  const selected = new Set(args.ids);
  const dx = args.x ?? 40;
  const dy = args.y ?? 40;
  if (!selected.size || selected.size > 100 || ![dx, dy].every(Number.isFinite)) throw new Error('Select up to 100 objects and supply a translation.');
  const fromSpace = kind === 'space' || args.operation === 'from_space';
  const toSpace = kind === 'space' || args.operation === 'to_space';
  if (kind !== 'schematic' && args.operation !== 'duplicate') throw new Error('Open Schematic to transfer objects.');
  if (kind !== 'space' && !document) throw new Error('Open a canvas.');
  const groups = ((fromSpace ? view.space.groups : document?.groups) ?? []).filter(group => selected.has(group.id));
  for (const group of groups) group.members.forEach(id => selected.add(id));
  const objects = fromSpace ? view.space.nodes : document!.elements;
  const included = new Set(objects.filter(item => selected.has(item.id)).map(item => item.id));
  if (!included.size || included.size + groups.length !== selected.size) throw new Error('Choose existing objects or groups.');
  let clipboard = {
    groups, nodes: view.space.nodes.filter(item => included.has(item.id)),
    links: (view.space.links ?? []).filter(item => included.has(item.source.nodeId) && included.has(item.target.nodeId)),
  };
  let graph = {
    groups, elements: document?.elements.filter(item => included.has(item.id)) ?? [],
    lines: document?.lines.filter(item => included.has(item.from) && included.has(item.to)) ?? [],
  };
  if (fromSpace !== toSpace) {
    if (fromSpace) {
      const transfer = spaceToSchematic(clipboard, projectId);
      if (transfer.skipped) throw new Error('Select only objects and connections supported by Schematic.');
      graph = { ...transfer.graph, groups: transfer.graph.groups ?? [] };
    } else {
      const transfer = schematicToSpace(graph, projectId);
      if (transfer.skipped) throw new Error('Select only objects and connections supported by Space.');
      clipboard = transfer.clipboard;
    }
  }
  const offset = { x: dx, y: dy };
  if (toSpace) {
    return { kind: 'paste', ...clipboard, captureEditorPresets: true, pastedFromSchematic: !fromSpace || undefined,
      groups: clipboard.groups.map(group => offsetGroup(group, offset)),
      nodes: clipboard.nodes.map(node => ({ ...node, position: { x: node.position.x + dx, y: node.position.y + dy } })) } satisfies ProjectChange;
  }
  const copy = cloneSchemeGraph(graph, offset);
  const updated = { ...document!, elements: [...document!.elements, ...copy.elements], lines: [...document!.lines, ...copy.lines],
    groups: [...(document!.groups ?? []), ...copy.groups] };
  return kind === 'pipeline' ? { kind: 'editEditorCanvas', id: surface.id, document: updated } satisfies ProjectChange
    : { kind: 'editScheme', id: surface.id, document: updated, pastedFromSpace: fromSpace || undefined } satisfies ProjectChange;
}

export async function canvasAction(api: Api, surface: AgentSurface, request: AgentRequest) {
  const { args, projectId } = request;
  const document = structuredClone(surface.document);
  if (!document || !['pipeline', 'schematic'].includes(surface.kind)) throw new Error('Open a Pipeline or Schematic.');
  const id = args.nodeId;
  const selected = new Set(args.ids ?? []);
  const operation = args.operation;
  if (operation === 'save_template') {
    const group = document.groups?.find(item => item.id === id);
    if (!group || !args.title || surface.kind !== 'pipeline') throw new Error('Select a Pipeline group and provide a name.');
    const members = new Set(group.members);
    const graph = { groups: [group], elements: document.elements.filter(item => members.has(item.id)),
      lines: document.lines.filter(line => members.has(line.from) && members.has(line.to)) };
    const inputs = document.lines.filter(line => members.has(line.from) !== members.has(line.to)).map(line =>
      members.has(line.from) ? 'Output' : 'Input · ' + (line.targetPort ?? 'image'));
    if (graph.elements.some(item => item.kind === 'import')) inputs.push('Import · Connect media in Space');
    const item = value(await api.saveTemplate({ projectId, baseRevision: surface.view.revision, name: args.title,
      canvas: 'pipeline', nodeId: surface.id, graph, inputs }));
    return { id: item.id, name: item.name, files: item.files, components: item.components };
  }
  if (operation === 'insert_template') {
    if (!id || surface.kind !== 'pipeline') throw new Error('Choose a Pipeline template.');
    const template = value(await api.loadTemplate({ id, canvas: 'pipeline' }));
    if (!template.graph) throw new Error('The template has no graph.');
    const incoming = template.graph;
    if (hasInitialEditorView(document) && incoming.elements.some(item => item.kind === 'import') &&
        incoming.elements.some(item => item.kind === 'export')) {
      document.elements = [];
      document.lines = [];
    }
    const start = incoming.groups?.[0]?.frame?.position ?? { x: Math.min(...incoming.elements.map(item => item.position.x)),
      y: Math.min(...incoming.elements.map(item => item.position.y)) };
    const offset = { x: (args.x ?? 0) - start.x, y: (args.y ?? 0) - start.y };
    const copy = cloneSchemeGraph(incoming, offset);
    document.elements.push(...copy.elements);
    document.lines.push(...copy.lines);
    document.groups = [...(document.groups ?? []), ...copy.groups];
  } else if (operation === 'delete') {
    for (const group of document.groups ?? []) if (selected.has(group.id)) group.members.forEach(member => selected.add(member));
    document.elements = document.elements.filter(item => !selected.has(item.id));
    document.lines = document.lines.filter(line => !selected.has(line.id) && !selected.has(line.from) && !selected.has(line.to));
    document.groups = document.groups?.filter(group => !selected.has(group.id)).map(group =>
      ({ ...group, members: group.members.filter(member => !selected.has(member)) }));
  } else if (operation === 'group' || operation === 'resize_group') {
    const items = document.elements.filter(item => selected.has(item.id));
    if (!items.length && !args.frame) throw new Error('Select elements or provide a frame.');
    const left = Math.min(...items.map(item => item.position.x)) - 20;
    const top = Math.min(...items.map(item => item.position.y)) - 20;
    const frame = args.frame ?? { position: { x: left, y: top }, size: {
      width: Math.max(...items.map(item => item.position.x + item.width)) - left + 20,
      height: Math.max(...items.map(item => item.position.y + item.height)) - top + 20,
    } };
    const previous = document.groups ?? [];
    const original = previous.find(item => item.id === id);
    const group = { ...(operation === 'resize_group' ? original : undefined),
      id: operation === 'group' ? crypto.randomUUID() : id!, label: args.title ?? original?.label, frame, members: [] };
    if (operation === 'resize_group' && !original) throw new Error('Choose a group.');
    document.groups = reconcileGroupMembers([...previous.filter(item => item.id !== id), group],
      document.elements.map(item => ({ id: item.id, position: item.position, size: { width: item.width, height: item.height } })));
  } else if (operation === 'ungroup') {
    document.groups = document.groups?.filter(group => group.id !== id);
  } else if (operation === 'edit_link') {
    const line = document.lines.find(item => item.id === id);
    if (!line || !['straight', 'orthogonal'].includes(args.route ?? '')) throw new Error('Choose a connection and route.');
    line.route = args.route!;
    if (args.text !== undefined) line.text = args.text;
  } else if (operation === 'replace') {
    if (!args.document || args.document.elements.length > 500 || args.document.lines.length > 1000) throw new Error('Provide a canvas document.');
    Object.assign(document, args.document);
  } else throw new Error('Choose a supported canvas operation.');
  const change: ProjectChange = surface.kind === 'pipeline'
    ? { kind: 'editEditorCanvas', id: surface.id, document, templateId: operation === 'insert_template' ? id : undefined }
    : { kind: 'editScheme', id: surface.id, document };
  return change;
}
