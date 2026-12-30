import { validateLayoutFrame, type LayoutFrame } from '../../apps/desktop/layout-artwork.mjs';
import { readLayoutGuides } from './layout-alignment';
import { readLayoutPanels } from './layout-panels';
import { readCanvasLayers } from './layout-model';
import { readLayoutPaint, saveLayoutPaint } from '../../apps/desktop/layout-paint.mjs';
import { readLayoutJobs } from '../../apps/desktop/layout-export-config.mjs';
import { dataPorts } from './data-links';
import { editorImageOutput, editorInputPort, editorInputPorts } from './editor-graph';
import { schemeLabels } from './scheme-canvas';
import type { ProjectChange, ProjectNode, ProjectPosition, ProjectView, SchemeConnection, SchemeDocument, SchemeElement, SchemeKind } from './project-api';

export type AgentRequest = {
  kind: 'request'; id: string; name: string; projectId: string; client: string; session: string;
  args: { projectId?: string; revision?: number; canvasId?: string; nodes?: NodeSpec[]; links?: LinkSpec[];
    replaceInputs?: boolean; planId?: string; nodeId?: string; parent?: string; title?: string;
    includeAI?: boolean;
    background?: boolean; setting?: string; value?: boolean | string;
    versionId?: string;
    fftSize?: number;
    sheet?: number;
    row?: number;
    column?: number;
    resultId?: string;
    objectQueries?: string[];
    transcribe?: boolean;
    language?: 'auto' | 'en' | 'ru';
    marks?: import('./live-editor-pdf').Mark[];
    find?: string;
    recipe?: import('./live-editor').MediaRecipe;
    edit?: import('./project-api').DatasetWorkbookEdit;
    index?: number;
    layoutExport?: import('../../apps/desktop/layout-export-config.mjs').LayoutExportRequest;
    operation?: string; address?: string; expectedHost?: string; expectedObject?: string; component?: string; preferences?: import('./project-api').PreferencesPatch;
    ids?: string[]; points?: ProjectPosition[]; frame?: import('./project-api').ProjectGroupFrame;
    route?: 'straight' | 'orthogonal'; document?: SchemeDocument; colors?: import('./project-api').PaletteColors;
    left?: import('./project-api').ComparisonSelection; right?: import('./project-api').ComparisonSelection;
    destination?: string; archive?: string; documentation?: boolean; gitAction?: import('./project-api').GitAction;
    directoryChange?: import('./project-api').DirectoryChange; gitRevision?: string; side?: import('./project-api').GitSide;
    entryId?: string; timeMs?: number; viewId?: string; paths?: string[]; x?: number; y?: number; directory?: string; text?: string; action?: ProjectChange };
};
export type AgentPermission = { kind: 'permission'; id: string; client: string; title: string };
export type AgentEvent = AgentRequest | { kind: 'permissions' } | AgentPermission | { kind: 'cancel'; id: string } | { kind: 'revoke'; client?: string };
export type AgentEnvelope = { projectId: string; baseRevision: number; operationId: string; change: ProjectChange };
export type AgentSurface = {
  id: string; kind: 'space' | 'schematic' | 'pipeline' | 'framework' | 'node'; view: ProjectView; document?: SchemeDocument;
  selected: string[]; origin: ProjectPosition;
  audioSources: Map<string, import('./audio-scope-media').AudioScopeSource>;
  scopeSources: Map<string, import('./scope-media').ScopeSource>;
  create: (kind: string, position: ProjectPosition) => ProjectNode;
  kinds: string[];
  cards: Map<string, { kind: string; width: number; height: number; format?: import('./project-api').AssetFormat }>;
};
type NodeSpec = { key?: string; kind?: string; id?: string; label?: string; text?: string; x?: number; y?: number; settings?: Record<string, unknown> };
type LinkSpec = { from: string; to: string; output?: string; input?: string; label?: string };
export type Box = { id: string; label: string; x: number; y: number; width: number; height: number };
export type AgentPlan = {
  envelope: AgentEnvelope; canvasId: string; session: string; client: string; planId: string; expires: number;
  nodes: Box[]; links: { from: Box; to: Box; label: string }[]; ids: Record<string, string>;
  displaced: string[]; selected: string[];
};

const schematicKinds = ['rectangle', 'ellipse', 'diamond', 'text', 'line', 'note', 'checklist', 'arrow'];
const pipelinePorts = (kind: SchemeKind) => ({
  inputs: editorInputPorts(kind),
  outputs: [
    ...(editorImageOutput(kind) ? ['image'] : []),
    ...(kind === 'import' ? ['mediaA', 'mediaB'] : []),
    ...(kind === 'processingControls' ? ['controls'] : []),
    ...(kind === 'autoMask' || kind === 'selectObject' ? ['mask'] : []),
    ...(kind === 'parallax' ? ['depth'] : []),
    ...(kind === 'shapeMask' ? ['mask'] : []),
  ],
});
const excluded = new Set(['referenceMonitor']);
const workflowFields: Record<string, Record<string, string>> = {
  layout: { workspace: 'Canvas colors, guides, panel positions, rulers, snapping and canvasLayers', frames: 'Array of frames with layers', jobs: 'Export Manager jobs. For PDF use kind: presentation, format: pdf, resolution: screen or original.' },
  documents: { revisionSources: '1: Assets, 3: Assets and .forge', folder: 'Project-relative export folder' },
  signalDelay: { seconds: 'Integer 1–86400' },
  saver: { folder: 'Project-relative or absolute local folder', subfolder: 'Relative subfolder', useSubfolder: 'boolean', prefix: 'string', suffix: 'string' },
  compressor: { compressionMode: 'files or archive', profile: 'quality, balanced or size', archiveFormat: 'zip' },
  converter: { target: 'Format supported for the input' },
};
const hidden = /password|secret|token|credential|proxy|key|path|url|folder|private|authorization/i;
const publicSettings = (settings: Record<string, unknown>) => Object.fromEntries(
  Object.entries(settings).filter(([name, value]) => !hidden.test(name) && ['string', 'number', 'boolean'].includes(typeof value)));
const nodeSettings = (node: ProjectNode) => node.content.kind === 'portal' ? JSON.parse(node.content.payload)?.config ?? {} : {};
const displayKind = (kind: string) => kind === 'notes' ? 'note' : kind;
const types = (surface: AgentSurface) => surface.kind === 'schematic' ? schematicKinds : surface.kinds.filter(kind => !excluded.has(kind));

function box(node: ProjectNode, surface: AgentSurface): Box {
  const size = surface.cards.get(node.id) ?? node.size ?? { width: 232, height: 155 };
  return { id: node.id, label: node.label, ...node.position, width: size.width, height: size.height };
}
function elementBox(node: SchemeElement): Box {
  return { id: node.id, label: node.text || node.label || schemeLabels[node.kind], ...node.position, width: node.width, height: node.height };
}

export const projectSetupActions = ['history', 'readme', 'agents'] as const;
const aiGuidance = new Map([
  ['development', 'Card only. Live updates automatically. Snapshot requires an incoming Signal. configure_ai accepts mode Live/Snapshot, depth Basic/Standard/Deep/Custom and paused (boolean).'],
  ['rag', 'Card only. Index Data and supply ResearchContext. configure_ai accepts semantic and paused (boolean).'],
  ['study', 'Research Plain. One ready RAG required. Local or Evidence Only. No agent tools.'],
  ['agent', 'Agent Plain. One optional RAG. Each chat controls its own tools. MCP access does not grant chat permissions.'],
  ['projectSettings', 'One card per project, no Plain. configure_ai accepts profile Eco/Balanced/Performance/Custom and paused (boolean).'],
]);
export function describe(surface: AgentSurface) {
  return { canvas: surface.kind, canvasId: surface.id, nodes: types(surface).map(kind => {
    if (surface.kind === 'space') {
      const node = surface.create(kind, { x: 0, y: 0 });
      const ports = dataPorts(kind === 'note' ? 'notes' : kind);
      const clean = (port: ReturnType<typeof dataPorts>['inputs'][number]) => ({ id: port.id, types: port.types, label: port.label });
      const analysis = kind === 'linkInspection' ? {
        operation: 'local', automatic: true, savedReport: 'inspect_node',
        consent: 'Visits, add-on checks and repository reads require approval in Forge.',
      } : undefined;
      return { kind, label: node.label, inputs: ports.inputs.map(clean), outputs: ports.outputs.map(clean), analysis,
        ...(kind === 'projectSetup' ? { actions: projectSetupActions, tool: 'project_setup' } : {}),
        ...(aiGuidance.has(kind) ? { workspace: aiGuidance.get(kind) } : {}),
        settings: workflowFields[kind] ?? {} };
    }
    const name = schemeLabels[kind as SchemeKind];
    return { kind, label: name, ...(surface.kind === 'pipeline' ? pipelinePorts(kind as SchemeKind) : {}),
      ...(kind === 'shapeMask' ? { settings: { shapeMask: 'geometry with kind rectangle, ellipse or polygon, feather, opacity, invert' } } : {}) };
  }) };
}

export function readGraph(surface: AgentSurface) {
  const { space, revision } = surface.view;
  const document = surface.document;
  if (surface.kind === 'node') {
    const node = space.nodes.find(item => item.id === surface.id)!;
    return { projectId: space.projectId, title: space.title, revision, canvas: 'node', canvasId: surface.id,
      node: { id: node.id, label: node.label, kind: surface.cards.get(node.id)?.kind } };
  }
  if (surface.kind === 'framework') {
    const node = space.nodes.find(item => item.id === surface.id)!;
    const config = nodeSettings(node);
    return { projectId: space.projectId, title: space.title, revision, canvas: surface.kind, canvasId: surface.id,
      frames: JSON.parse(config.canvas ?? '[]'), jobs: readLayoutJobs(config.layoutJobs), workspace: frameworkWorkspace(config) };
  }
  const nodes = document ? document.elements.map(element => {
    const { id, kind, text, position, width, height, asset, ...settings } = element;
    return { id, kind, text, ...position, width, height, settings, file: asset?.name,
      ...(surface.kind === 'pipeline' ? pipelinePorts(kind) : {}) };
  }) : space.nodes.map(node => {
    const card = surface.cards.get(node.id);
    const kind = displayKind(card?.kind ?? node.content.kind);
    return { ...box(node, surface), kind, color: node.color, text: node.content.kind === 'note' ? node.content.text : undefined,
      file: node.content.kind === 'asset' ? node.content.asset.name : undefined,
      format: card?.format, settings: publicSettings(nodeSettings(node)), ...dataPorts(card?.kind ?? kind, card?.format) };
  });
  const links = document ? document.lines.map(line => ({ id: line.id, from: line.from, to: line.to,
    input: line.targetPort, output: line.sourcePort, label: line.text, route: line.route })) : space.links?.map(link => ({
    id: link.id, from: link.source.nodeId, output: link.source.portId, to: link.target.nodeId, input: link.target.portId, type: link.dataType,
  }));
  return { projectId: space.projectId, title: space.title, revision, canvas: surface.kind, canvasId: surface.id,
    canUndo: surface.view.canUndo, canRedo: surface.view.canRedo, selected: surface.selected, nodes, links, groups: document ? document.groups : space.groups,
    spaceNotes: document ? space.nodes.flatMap(node => node.content.kind === 'note'
      ? [{ id: node.id, label: node.label, text: node.content.text }] : []) : undefined };
}

function validateDestination(value: unknown) {
  if (typeof value !== 'string' || !value || /[\x00-\x1f]|(?:^|[\\/])\.\.(?:$|[\\/])/.test(value) ||
      /(^[\\/]|:)/.test(value.replace(/^[a-z]:[\\/]/i, ''))) throw new Error('Use a local folder without parent traversal.');
}

function frameworkWorkspace(config: Record<string, unknown>) {
  return {
    canvasColor: config.canvasColor ?? '#dadada', panelColor: config.panelColor ?? '#ff55a0',
    accentColor: config.accentColor ?? '#286355', panelBorderColor: config.panelBorderColor ?? '#bababa',
    showRulers: config.showRulers !== 0, snapping: config.snapping !== 0,
    guides: readLayoutGuides(config.guides), panels: readLayoutPanels(config.panels),
    canvasLayers: readCanvasLayers(config.canvasLayers).items,
  };
}

function frameworkSettings(node: ProjectNode, settings: Record<string, unknown>) {
  const config = nodeSettings(node);
  const frames = settings.frames ?? JSON.parse(config.canvas ?? '[]');
  if (!Array.isArray(frames) || frames.length > 20 || Object.keys(settings).some(key => !['frames', 'jobs', 'workspace'].includes(key))) {
    throw new Error('Supply at most 20 Framework frames and their export jobs.');
  }
  const ids = new Set<string>();
  function checkIds(items: LayoutFrame['items'] | LayoutFrame[]) {
    for (const item of items) {
      if (typeof item.id !== 'string' || !/^[\w-]{1,100}$/.test(item.id) || ids.has(item.id)) throw new Error('Use unique frame and layer IDs.');
      ids.add(item.id);
      if ('children' in item && item.children) checkIds(item.children);
    }
  }
  checkIds(frames);
  for (const frame of frames) {
    if (![frame.x, frame.y].every(Number.isFinite)) throw new Error('Provide frame positions.');
    validateLayoutFrame(frame);
    checkIds(frame.items);
  }
  const jobs = readLayoutJobs(settings.jobs === undefined ? config.layoutJobs : JSON.stringify(settings.jobs));
  for (const job of jobs) {
    validateDestination(job.folder);
    if (!job.frameIds.length || !job.frameIds.every(id => frames.some(frame => frame.id === id))) throw new Error('Select existing frames for each job.');
  }
  const updated: import('./workflow-controls').WorkflowConfig = { ...config, canvas: JSON.stringify(frames), layoutJobs: JSON.stringify(jobs) };
  if (settings.workspace !== undefined) {
    const workspace = settings.workspace as Record<string, unknown>;
    if (!workspace || typeof workspace !== 'object' || Array.isArray(workspace)) throw new Error('Supply a workspace settings object.');
    for (const [key, value] of Object.entries(workspace)) {
      if (key === 'snapping' || key === 'showRulers') {
        if (typeof value !== 'boolean') throw new Error('Use a boolean for ' + key + '.');
        updated[key] = Number(value);
      } else if (key === 'guides' || key === 'canvasLayers') {
        if (!Array.isArray(value)) throw new Error('Supply a list for ' + key + '.');
        const serialized = JSON.stringify(value);
        if (key === 'guides' && readLayoutGuides(serialized).length !== value.length) throw new Error('Invalid guides.');
        if (key === 'canvasLayers') {
          const layers = readCanvasLayers(serialized).items;
          if (layers.length !== value.length) throw new Error('Invalid canvas layers.');
          checkIds(layers);
        }
        updated[key] = serialized;
      } else if (key === 'panels') {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Supply panel settings.');
        const panels = readLayoutPanels(config.panels);
        updated.panels = JSON.stringify(readLayoutPanels(JSON.stringify({ ...panels, ...value })));
      } else if (['canvasColor', 'accentColor', 'panelColor', 'panelBorderColor'].includes(key)) {
        const paint = readLayoutPaint(value, undefined);
        if (!paint && !(value === '' && ['panelColor', 'panelBorderColor'].includes(key))) throw new Error('Invalid color.');
        updated[key] = paint ? saveLayoutPaint(paint) : '';
      } else throw new Error('Unknown Framework setting: ' + key);
    }
  }
  return updated;
}

function spaceSettings(node: ProjectNode, kind: string, settings: Record<string, unknown>) {
  if (kind === 'layout' && node.content.kind === 'portal' && node.content.typeId === 'forge.layout') return frameworkSettings(node, settings);
  if (node.content.kind !== 'portal' || Object.entries(settings).some(([key, value]) =>
    !Object.hasOwn(workflowFields[kind] ?? {}, key) || !['string', 'number', 'boolean'].includes(typeof value))) throw new Error('Unsupported workflow settings.');
  if (kind === 'saver' && settings.folder !== undefined) validateDestination(settings.folder);
  if ([kind === 'saver' ? undefined : settings.folder, settings.subfolder].some(value => typeof value === 'string' && /(^[\\/]|:|(?:^|[\\/])\.\.(?:$|[\\/]))/.test(value))) {
    throw new Error('Use a project-relative folder for this field.');
  }
  return { ...nodeSettings(node), ...settings } as import('./workflow-controls').WorkflowConfig;
}

function editElement(element: SchemeElement, spec: NodeSpec) {
  if (spec.text !== undefined) element.text = spec.text;
  for (const [key, value] of Object.entries(spec.settings ?? {})) {
    if (['angle', 'width', 'height'].includes(key) && typeof value === 'number' && Number.isFinite(value)) {
      Object.assign(element, { [key]: value });
      continue;
    }
    if (key === 'color' && ['red', 'amber', 'green', 'teal', 'blue', 'violet'].includes(String(value))) {
      Object.assign(element, { color: value });
      continue;
    }
    if (key === 'arrow' && element.kind === 'arrow' && value && typeof value === 'object') {
      Object.assign(element, { arrow: value });
      continue;
    }
    if (key === 'items' && element.kind === 'checklist' && Array.isArray(value)) {
      Object.assign(element, { items: value });
      continue;
    }
    if (element.kind === 'export' && key === 'delivery' && (value === 'sdrPng' || value === 'linearExr' || value === 'auto')) {
      element.delivery = value;
      continue;
    }
    if (['chroma', 'inverseMatrix', 'premultipliedAlpha', 'exposure', 'channels'].includes(key) && Object.hasOwn(element, key)) {
      Object.assign(element, { [key]: value });
      continue;
    }
    if (!Object.hasOwn(element, key) || ['id', 'position', 'kind', 'asset', 'text', 'width', 'height', 'label', 'items', 'arrow'].includes(key)) {
      throw new Error('The node does not support ' + key + '.');
    }
    const previous = element[key as keyof SchemeElement];
    if (!previous || typeof previous !== 'object' || !value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Provide a settings object for ' + key + '.');
    }
    Object.assign(element, { [key]: { ...previous, ...value } });
  }
}

export async function buildPlan(surface: AgentSurface, request: AgentRequest): Promise<AgentPlan> {
  const { view, document, kind, origin } = surface;
  if (kind === 'node') throw new Error('Use Space for graph changes.');
  if (kind === 'framework') throw new Error('Use Space to edit the Framework node with settings.frames and settings.jobs.');
  const { args } = request;
  if (args.revision !== view.revision || args.canvasId !== surface.id) throw new Error('The revision or canvas changed. Call get_project again.');
  const specs = args.nodes ?? [];
  const connections = args.links ?? [];
  if (!Array.isArray(specs) || !Array.isArray(connections) || specs.length > 100 || connections.length > 150 ||
      !specs.length && !connections.length) throw new Error('Provide up to 100 nodes and 150 links.');
  const graph = document && structuredClone(document);
  const changes: ProjectChange[] = [];
  const objects = new Map(view.space.nodes.map(node => [node.id, node]));
  const boxes = new Map((graph ? graph.elements.map(elementBox) : view.space.nodes.map(node => box(node, surface)))
    .map(item => [item.id, item]));
  const ids = new Map<string, string>();
  const nodes: Box[] = [];
  const links: AgentPlan['links'] = [];
  const displaced: string[] = [];
  const selected: string[] = [];
  const pipeline = kind === 'pipeline' ? await import('../../packages/scheme-editor/editor') : undefined;
  const kinds = types(surface);
  const automatic = specs.filter(item => !item.id && item.x === undefined);
  const columns = Math.min(3, Math.ceil(Math.sqrt(automatic.length)));
  const gap = kind === 'pipeline' ? { x: 590, y: 780 } : { x: 330, y: 300 };
  const top = Math.max(origin.y, ...Array.from(boxes.values(), item => item.y + item.height + 70));
  let index = 0;
  for (const spec of specs) {
    if (!spec || typeof spec !== 'object' || (spec.text !== undefined && typeof spec.text !== 'string') ||
        (spec.label !== undefined && typeof spec.label !== 'string') || (spec.settings !== undefined && (!spec.settings || typeof spec.settings !== 'object' || Array.isArray(spec.settings)))) {
      throw new Error('Invalid node description.');
    }
    if ((spec.x === undefined) !== (spec.y === undefined) || (spec.x !== undefined && (!Number.isFinite(spec.x) || !Number.isFinite(spec.y)))) {
      throw new Error('Supply both x and y or omit both.');
    }
    const existing = spec.id && boxes.get(spec.id);
    if (spec.id && !existing) throw new Error('Unknown node: ' + spec.id);
    if (!existing && (!spec.key || !spec.kind || !kinds.includes(spec.kind))) throw new Error('Give every new node a key and a supported kind.');
    if (spec.key && (typeof spec.key !== 'string' || ids.has(spec.key) || boxes.has(spec.key))) throw new Error('Use unique local keys.');
    const position = spec.x !== undefined ? { x: spec.x, y: spec.y! } : existing ? { x: existing.x, y: existing.y }
      : { x: origin.x + index % columns * gap.x, y: top + Math.floor(index++ / columns) * gap.y };
    let item: Box;
    if (graph) {
      let element = graph.elements.find(entry => entry.id === spec.id);
      if (!element) {
        const shape = spec.kind as SchemeKind;
        element = pipeline && shape !== 'note'
          ? pipeline.createPipelineNode(shape as Parameters<typeof pipeline.createPipelineNode>[0], position)
          : { id: crypto.randomUUID(), kind: shape, text: '', position, width: 232, height: shape === 'note' ? 32 : 96 };
        graph.elements.push(element);
      }
      element.position = position;
      if (spec.label && spec.text === undefined && !pipeline) element.text = spec.label;
      if (pipeline && element.kind !== 'note' && (spec.label || spec.text)) throw new Error('Use a Note for Pipeline annotations.');
      editElement(element, spec);
      item = elementBox(element);
    } else {
      const node = existing ? objects.get(existing.id)! : surface.create(spec.kind!, position);
      if (!existing) {
        if (spec.label) node.label = spec.label;
        if (spec.text !== undefined && node.content.kind === 'note') node.content.text = spec.text;
        changes.push({ kind: 'add', node });
      } else if (spec.x !== undefined) changes.push({ kind: 'move', id: node.id, position });
      if (spec.text !== undefined && node.content.kind !== 'note') throw new Error('Only a Note accepts text on Space.');
      if (existing && spec.text !== undefined) changes.push({ kind: 'editNote', id: node.id, text: spec.text });
      if (existing && spec.label !== undefined) throw new Error('Use label only when creating nodes.');
      if (spec.settings) changes.push({ kind: 'editWorkflow', id: node.id, config: spaceSettings(node, surface.cards.get(node.id)?.kind ?? spec.kind!, spec.settings) });
      item = { ...box(node, surface), ...position };
      if (spec.text) item.label = spec.text;
    }
    if (spec.key) ids.set(spec.key, item.id);
    boxes.set(item.id, item);
    nodes.push(item);
    selected.push(item.id);
  }
  for (const link of connections) {
    const from = boxes.get(ids.get(link.from) ?? link.from);
    const to = boxes.get(ids.get(link.to) ?? link.to);
    if (!from || !to || from === to) throw new Error('Choose two different existing IDs or node keys.');
    const id = crypto.randomUUID();
    const label = link.label ?? '';
    if (graph) {
      const line: SchemeConnection = { id, from: from.id, to: to.id, text: label, route: 'orthogonal' };
      if (pipeline) {
        const target = graph.elements.find(item => item.id === to.id)!;
        const source = graph.elements.find(item => item.id === from.id)!;
        const input = link.input ?? 'image';
        const output = link.output ?? 'image';
        if (!editorInputPort(target.kind, input) || !pipelinePorts(source.kind).outputs.includes(output)) throw new Error('Choose compatible Pipeline ports.');
        line.sourcePort = output as SchemeConnection['sourcePort'];
        if (input !== 'image') line.targetPort = input;
        const old = graph.lines.find(item => item.to === to.id && (item.targetPort ?? 'image') === input);
        if (old) {
          displaced.push(old.id);
          graph.lines = graph.lines.filter(item => item !== old);
        }
      } else if (link.output === 'text' && link.input === 'text') line.sourcePort = 'text';
      graph.lines.push(line);
    } else {
      if (!link.output || !link.input) throw new Error('Space connections need output and input port IDs.');
      changes.push({ kind: 'connect', id, source: { nodeId: from.id, portId: link.output }, target: { nodeId: to.id, portId: link.input } });
    }
    links.push({ from, to, label });
  }
  const change: ProjectChange = graph ? { kind: pipeline ? 'editEditorCanvas' : 'editScheme', id: surface.id, document: graph }
    : { kind: 'buildGraph', changes };
  return { envelope: { projectId: view.space.projectId, baseRevision: view.revision, operationId: crypto.randomUUID(), change },
    canvasId: surface.id, session: request.session, client: request.client, planId: crypto.randomUUID(), expires: Date.now() + 180000,
    nodes, links, ids: Object.fromEntries(ids), displaced, selected };
}
