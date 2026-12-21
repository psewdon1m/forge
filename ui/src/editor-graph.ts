import type { AssetRef, DataLink, EditorDocument, EditorFrame, EditorInputPort, PipelineColorChannel, PipelineMediaPort, SchemeConnection, SchemeDocument, SchemeElement, SchemeGraph, SchemeKind } from './project-api';
import { editorSource, scopeKind } from './data-links';

const initialPositions = { import: { x: 144, y: 144 }, export: { x: 632, y: 144 } };
export const editorEndpointSize = { width: 232, height: 84 };
export const editorImportSize = { ...editorEndpointSize, height: 136 };
export const editorViewSize = { width: 360, height: 236 };
export const editorViewMinimum = { width: 152, height: 120 };
export const editorInspectorSize = { width: 320, height: 280 };
export const editorInspectorMinimum = { width: 240, height: 160 };
export const defaultFrame: EditorFrame = { width: 1920, height: 1080 };

function editorCanvas(connected: boolean): SchemeDocument {
  const importId = crypto.randomUUID();
  const exportId = crypto.randomUUID();
  return {
    elements: [
      { id: importId, kind: 'import', position: initialPositions.import, ...editorImportSize, text: '' },
      { id: exportId, kind: 'export', position: initialPositions.export, ...editorEndpointSize, text: '' },
    ],
    lines: connected ? [{ id: crypto.randomUUID(), from: importId, to: exportId,
      route: 'orthogonal', text: '', sourcePort: 'image' }] : [],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
}

export function newEditorCanvas() {
  return editorCanvas(true);
}

export const legacyEditorCanvas = editorCanvas(false);

export function hasInitialEditorView(document: SchemeDocument) {
  const { x, y, zoom } = document.viewport;
  if (x !== 0 || y !== 0 || zoom !== 1 || document.elements.length !== 2) return false;
  return document.elements.every(item => {
    if (item.kind !== 'import' && item.kind !== 'export') return false;
    const initial = initialPositions[item.kind];
    return item.position.x === initial.x && item.position.y === initial.y;
  });
}

export type EditorImageSource = { nodeId: string; asset: AssetRef };
export type EditorImages = { input?: EditorImageSource; output?: EditorImageSource; media?: Partial<Record<PipelineMediaPort, EditorImageSource>> };
type ImageNode = { id: string; data: { kind: string; asset?: AssetRef; editor?: EditorDocument; editorOutput?: AssetRef; pipelineInput?: [string, AssetRef] } };

export function editorInputPorts(kind?: SchemeKind): readonly EditorInputPort[] {
  switch (kind) {
    case 'merge': return ['background', 'foreground', 'mask'];
    case 'inverseMatrix': return ['luma', 'blueDifference', 'redDifference', 'alpha'];
    case 'corrector': return ['image', 'reference'];
    case 'statisticalAdjustment': return ['image', 'reference', 'controls'];
    case 'tonalAdjustment': case 'chromaticAdjustment': return ['image', 'controls'];
    case 'parallax': return ['image', 'depth'];
    case 'autoMask': case 'selectObject': case 'rawDevelop': case 'exrSlicer': return ['image'];
    case 'view': return ['image', 'reference'];
    case 'frequencySpectrum': case 'spectrogram': case 'audioWaveform': case 'oscilloscope': return ['audio'];
    case 'vectorscope': case 'histogram': case 'rgbParade': case 'waveform': case 'falseColor': case 'stopZone': case 'zebra': case 'wavelength':
    case 'crop': case 'export': case 'transform': case 'curves': case 'contrast': case 'blur': case 'lens': case 'channels': case 'invert': return ['image'];
    default: return [];
  }
}
export function editorInputPort(kind: SchemeKind | undefined, handle: string | null | undefined): handle is EditorInputPort {
  return editorInputPorts(kind).some(port => port === handle);
}

export function editorRenderRevisions(document: SchemeGraph, inputVersion?: string) {
  const elements = new Map(document.elements.map(element => [element.id, element]));
  const inputs = new Map<string, SchemeGraph['lines']>();
  for (const line of resolvedPipelineLinks(document)) {
    if (line.sourcePort === 'text') continue;
    const lines = inputs.get(line.to);
    if (lines) lines.push(line);
    else inputs.set(line.to, [line]);
  }
  const fallbackFrame = document.elements.find(element => element.frame)?.frame;
  const revisions = new Map<string, string>();
  for (const { id, kind, component } of document.elements) {
    const monitor = scopeKind(kind);
    if (kind !== 'view' && kind !== 'crop' && kind !== 'corrector' && !component && !monitor) continue;
    function revisionFor(measured?: SchemeGraph['lines'][number]) {
      const pending = [measured?.from ?? id];
      const reachable = new Set<string>();
      const edges: string[] = [];
      let version: string | undefined;
      let basis: EditorFrame | undefined;
      while (pending.length) {
        const current = pending.pop()!;
        if (reachable.has(current)) continue;
        reachable.add(current);
        const node = elements.get(current);
        if (node?.kind === 'import') version = inputVersion;
        if (node?.kind === 'background' || node?.kind === 'editorText' || node?.kind === 'shapeMask') {
          version = inputVersion;
          basis = inputVersion ? undefined : fallbackFrame;
        }
        for (const { from, sourcePort, targetPort } of inputs.get(current) ?? []) {
          pending.push(from);
          edges.push(JSON.stringify([from, current, sourcePort ?? 'image', targetPort ?? 'image']));
        }
      }
      const settings = [...reachable].sort().map(nodeId => {
        const node = elements.get(nodeId);
        return node && [node.id, node.kind, node.frame, node.background, node.transform, node.crop, node.merge, node.editorText,
          node.corrector, node.curves, node.contrast, node.blur, node.lens, node.shapeMask, node.channels, node.chroma, node.premultipliedAlpha,
          node.inverseMatrix, node.grade, node.controls, node.rawDevelop,
          node.id === id && node.component?.kind === 'parallax' ? node.component.kind : node.component];
      });
      return JSON.stringify([version, basis, settings, edges.sort(), measured?.sourcePort]);
    }
    const incoming = inputs.get(id) ?? [];
    if (!monitor || incoming[0]) revisions.set(id, revisionFor(monitor ? incoming[0] : undefined));
    for (const line of incoming) {
      const port = line.targetPort ?? 'image';
      revisions.set(id + ':' + port, revisionFor(line));
    }
  }
  return revisions;
}

function junctionInputs(graph: SchemeGraph) {
  const junctions = new Set(graph.elements.filter(node => node.kind === 'junction').map(node => node.id));
  const incoming = new Map(graph.lines.filter(line => junctions.has(line.to)).map(line => [line.to, line]));
  return { junctions, origin(id: string) {
    for (let step = 0; step < junctions.size; step++) {
      const line = incoming.get(id);
      if (!line || line.sourcePort !== 'routed') return { root: id, line };
      id = line.from;
    }
    return { root: id };
  } };
}

export const pipelineMediaPorts = ['mediaA', 'mediaB'] as const;
export const pipelineColorChannels = { r: 'R', g: 'G', b: 'B', cr: 'Cr', cb: 'Cb', v: 'V', u: 'U', y: 'Y′', a: 'Alpha' } satisfies Record<PipelineColorChannel, string>;
export const pipelineChannelHandles = (Object.keys(pipelineColorChannels) as PipelineColorChannel[]).map(channel => 'channel:' + channel);
export function pipelineColorChannel(handle: string | null | undefined): PipelineColorChannel | undefined {
  return handle && pipelineChannelHandles.includes(handle) ? handle.slice(8) as PipelineColorChannel : undefined;
}
export const pipelineMediaPort = (port: unknown): port is PipelineMediaPort =>
  port === 'mediaA' || port === 'mediaB';
const IMAGE = 1, MEDIA = 2, CONTROLS = 4;
export function pipelinePortTypes(kind: SchemeKind | undefined, port?: string | null) {
  if (port === 'controls') return CONTROLS;
  if (port === 'audio') return MEDIA;
  return kind === 'view' || kind && scopeKind(kind) ? IMAGE | MEDIA : IMAGE;
}
export function pipelineSourceType(port: SchemeConnection['sourcePort']) {
  return port === 'controls' ? CONTROLS : pipelineMediaPort(port) ? MEDIA : IMAGE;
}

export function compatibleJunctions(graph: SchemeGraph) {
  const { junctions, origin } = junctionInputs(graph);
  const kinds = new Map(graph.elements.map(item => [item.id, item.kind]));
  const dangling = new Map<string, number>();
  return graph.lines.every(link => {
    if (link.sourcePort !== 'routed' || junctions.has(link.to)) return true;
    const { root, line } = origin(link.from);
    const types = pipelinePortTypes(kinds.get(link.to), link.targetPort);
    if (line) return Boolean(pipelineSourceType(line.sourcePort) & types);
    const possible = (dangling.get(root) ?? types) & types;
    dangling.set(root, possible);
    return Boolean(possible);
  });
}

export function pipelineJunctionLabels(graph: SchemeGraph) {
  const { junctions, origin } = junctionInputs(graph);
  const downstream = new Map<string, string>();
  for (const line of graph.lines) {
    if (line.sourcePort === 'routed' && !junctions.has(line.to)) {
      downstream.set(origin(line.from).root, line.targetPort === 'controls' ? 'Controls' : line.targetPort === 'audio' ? 'Media' : 'Image');
    }
  }
  return new Map([...junctions].map(id => {
    const { root, line } = origin(id);
    const port = line?.sourcePort;
    const label = pipelineMediaPort(port) ? 'Media' : port === 'controls' ? 'Controls' :
      typeof port === 'object' ? 'channel' in port ? pipelineColorChannels[port.channel] : 'OpenEXR layer' :
      port === 'image' ? 'Image' : downstream.get(root) ?? 'Unconnected';
    return [id, label];
  }));
}

export function resolvedPipelineLinks(graph: SchemeGraph): SchemeGraph['lines'] {
  const { origin } = junctionInputs(graph);
  return graph.lines.flatMap(link => {
    if (link.sourcePort !== 'routed') return [link];
    const { line } = origin(link.from);
    return line ? [{ ...link, from: line.from, sourcePort: line.sourcePort }] : [];
  });
}

export const editorImageOutput = (kind?: SchemeKind) =>
  kind === 'import' || kind === 'view' || kind === 'frame' || kind === 'background' || kind === 'transform' || kind === 'merge' ||
  kind === 'editorText' || kind === 'crop' || kind === 'corrector' || kind === 'curves' || kind === 'contrast' || kind === 'blur' || kind === 'lens' || kind === 'shapeMask' || kind === 'channels' || kind === 'inverseMatrix' || kind === 'invert' || kind === 'rawDevelop' || kind === 'tonalAdjustment' ||
  kind === 'chromaticAdjustment' || kind === 'statisticalAdjustment' || kind === 'autoMask' || kind === 'selectObject' || kind === 'parallax';

export function downstreamImageNodes(graph: SchemeGraph, source: string) {
  const edges = new Map<string, string[]>();
  for (const { from, to, sourcePort } of graph.lines) {
    if (!sourcePort || sourcePort === 'text') continue;
    const targets = edges.get(from);
    if (targets) targets.push(to);
    else edges.set(from, [to]);
  }
  const visited = new Set<string>();
  const pending = [source];
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    pending.push(...(edges.get(id) ?? []));
  }
  return visited;
}

export type EditorCanvasPath = { source: SchemeElement; merged?: boolean; filtered?: 'crop' | 'corrector' | 'curves' | 'contrast' | 'blur' | 'lens' | 'channels' | 'inverseMatrix' | 'invert' | 'tonalAdjustment' | 'chromaticAdjustment' | 'statisticalAdjustment' | 'rawDevelop' | 'exrSlicer' | 'autoMask' | 'selectObject' | 'parallax';
  transforms: Array<SchemeElement & { transform: NonNullable<SchemeElement['transform']> }> };

export function editorCanvasSources(canvas: SchemeGraph) {
  const elements = new Map(canvas.elements.map(item => [item.id, item]));
  const resolvedLinks = resolvedPipelineLinks(canvas);
  const primaryViewerInputs = new Set(resolvedLinks.filter(line => (line.targetPort ?? 'image') === 'image').map(line => line.to));
  const incoming = new Map(resolvedLinks.filter(line => {
    const kind = elements.get(line.to)?.kind;
    const primary = kind === 'merge' ? 'background' : kind === 'inverseMatrix' ? 'luma' : 'image';
    return (line.sourcePort === 'image' || line.sourcePort === 'mask' || line.sourcePort === 'depth' || typeof line.sourcePort === 'object') && (line.targetPort ?? 'image') === primary;
  }).map(line => [line.to, line.from]));
  for (const line of resolvedLinks) {
    if (line.targetPort === 'reference' && elements.get(line.to)?.kind === 'view' && !primaryViewerInputs.has(line.to) &&
      (line.sourcePort === 'image' || line.sourcePort === 'mask' || line.sourcePort === 'depth' || typeof line.sourcePort === 'object')) incoming.set(line.to, line.from);
  }
  const roots = new Map<string, EditorCanvasPath>();
  for (const item of canvas.elements) {
    const visited = new Set<string>();
    const chain: SchemeElement[] = [];
    let source: SchemeElement | undefined = item;
    while (source && !visited.has(source.id)) {
      let root = roots.get(source.id) ?? (!editorInputPorts(source.kind).length && editorImageOutput(source.kind)
        ? { source, transforms: [] } : undefined);
      if (root) {
        roots.set(source.id, root);
        for (const step of chain.reverse()) {
          if (step.kind === 'merge') root = { source: root.source, merged: true, transforms: [] };
          if (step.kind === 'crop' || step.kind === 'corrector' || step.kind === 'curves' || step.kind === 'contrast' || step.kind === 'blur' || step.kind === 'lens' || step.kind === 'channels' ||
            step.kind === 'inverseMatrix' || step.kind === 'invert' || step.kind === 'rawDevelop' || step.kind === 'exrSlicer' || step.kind === 'tonalAdjustment' || step.kind === 'chromaticAdjustment' || step.kind === 'statisticalAdjustment' ||
            step.kind === 'autoMask' || step.kind === 'selectObject' || step.kind === 'parallax')
            root = { ...root, filtered: step.kind };
          if (step.transform) root = { ...root, transforms: [...root.transforms, { ...step, transform: step.transform }] };
          roots.set(step.id, root);
        }
        break;
      }
      visited.add(source.id);
      chain.push(source);
      const next = incoming.get(source.id);
      source = next ? elements.get(next) : undefined;
    }
  }
  return roots;
}

export function editorImages(nodes: ImageNode[], links: DataLink[]) {
  const editors = nodes.filter(node => node.data.editor);
  const result = new Map<string, EditorImages>();
  if (!editors.length) return result;
  const byId = new Map(nodes.map(node => [node.id, node]));
  const incoming = new Map(links.filter(link => link.target.portId === 'images').map(link => [link.target.nodeId, link.source]));
  const outputs = new Map<string, EditorImageSource | undefined>();
  const passThrough = new Set<string>();
  for (const { id, data } of editors) {
    const canvas = data.editor?.canvas;
    const endpoint = canvas?.elements.find(item => item.kind === 'export');
    const path = canvas && endpoint ? editorCanvasSources(canvas).get(endpoint.id) : undefined;
    if (data.pipelineInput) outputs.set(id, data.editorOutput && { nodeId: id, asset: data.editorOutput });
    else if (canvas?.elements.some(item => ['background', 'frame', 'transform', 'crop', 'merge', 'editorText', 'corrector', 'curves', 'contrast', 'blur', 'lens', 'shapeMask', 'channels', 'inverseMatrix', 'invert', 'rawDevelop', 'exrSlicer', 'autoMask', 'selectObject', 'parallax', 'tonalAdjustment', 'chromaticAdjustment', 'statisticalAdjustment'].includes(item.kind)))
      outputs.set(id, data.editorOutput && { nodeId: id, asset: data.editorOutput });
    else if (path?.source.kind === 'import') passThrough.add(id);
    else outputs.set(id, undefined);
  }

  function linkedSource(id: string) {
    const link = incoming.get(id);
    const source = link && byId.get(link.nodeId);
    return source && editorSource(source.data.kind, source.data.asset?.format, link.portId) ? source : undefined;
  }
  function findOutput(id: string) {
    const visited = new Set<string>();
    let current = id;
    let output: EditorImageSource | undefined;
    while (!visited.has(current)) {
      if (outputs.has(current)) { output = outputs.get(current); break; }
      if (!passThrough.has(current)) break;
      visited.add(current);
      const source = linkedSource(current);
      if (!source) break;
      if (source.data.asset) {
        output = { nodeId: source.id, asset: source.data.asset };
        break;
      }
      current = source.id;
    }
    for (const node of visited) outputs.set(node, output);
    return output;
  }
  const mediaByEditor = new Map<string, NonNullable<EditorImages['media']>>();
  for (const link of links) {
    const port = link.target.portId;
    if (!pipelineMediaPort(port)) continue;
    const asset = byId.get(link.source.nodeId)?.data.asset;
    if (!asset) continue;
    const media = mediaByEditor.get(link.target.nodeId) ?? {};
    media[port] = { nodeId: link.source.nodeId, asset };
    mediaByEditor.set(link.target.nodeId, media);
  }
  for (const editor of editors) {
    const source = linkedSource(editor.id);
    const selected = editor.data.pipelineInput;
    const input = selected ? { nodeId: selected[0], asset: selected[1] } : source?.data.asset ? { nodeId: source.id, asset: source.data.asset } : source && findOutput(source.id);
    result.set(editor.id, { input, output: findOutput(editor.id), media: mediaByEditor.get(editor.id) });
  }
  return result;
}
