import { offsetGroup } from './space-groups';
import { checklistType } from './checklist';
import { junctionType } from './data-links';
import type { ChecklistData, DataLink, ProjectContent, ProjectGroup, ProjectNode, SchemeElement, SchemeGraph } from './project-api';
import { arrowType, readArrow } from './space-arrows';
import type { SpaceClipboard } from './space-clipboard';

export const schematicClipboardPrefix = 'FORGE-SCHEME/1\n';

export function decodeSchematicClipboard(text: string): (SchemeGraph & { sourceProjectId?: string }) | undefined {
  const candidate = text.trim().replace(/^\x60{3}[^\r\n]*\r?\n/, '').replace(/\r?\n\x60{3}$/, '');
  if (!candidate.startsWith('FORGE-SCHEME/')) return;
  const header = /^FORGE-SCHEME\/1\r?\n/.exec(candidate);
  if (!header) throw new Error('Unsupported Schematic clipboard format.');
  const graph = JSON.parse(candidate.slice(header[0].length));
  if (!graph || !Array.isArray(graph.elements) || !Array.isArray(graph.lines) || graph.elements.length > 500 ||
    graph.lines.length > 1000 || (graph.groups !== undefined && (!Array.isArray(graph.groups) || graph.groups.length > 500)) ||
    graph.elements.some((item: SchemeElement) => !item || typeof item.id !== 'string' || typeof item.text !== 'string' ||
      ![item.position?.x, item.position?.y, item.width, item.height].every(Number.isFinite)) ||
    graph.lines.some((line: SchemeGraph['lines'][number]) => !line || typeof line.id !== 'string') ||
    graph.groups?.some((group: ProjectGroup) => !group || !Array.isArray(group.members) ||
      ![group.frame?.position?.x, group.frame?.position?.y, group.frame?.size?.width, group.frame?.size?.height].every(Number.isFinite))) {
    throw new Error('Invalid Schematic clipboard content.');
  }
  return graph;
}

function copiedGroups(groups: ProjectGroup[], ids: ReadonlyMap<string, unknown>) {
  return groups.map(group => ({ ...group, members: group.members.filter(id => ids.has(id)) }));
}

function textOutput(element: SchemeElement) {
  if (element.kind === 'junction') return 'out';
  if (element.asset?.format === 'txt' || element.asset?.format === 'md') return 'file';
  if (element.kind === 'note' || element.kind === 'text' || element.kind === 'checklist') return 'text';
}

function textInput(element: SchemeElement) {
  if (element.kind === 'junction') return 'in';
  if (element.kind === 'note' || element.kind === 'text') return 'text';
}

function portal(typeId: string, data: unknown): ProjectContent {
  return { kind: 'portal', plainId: crypto.randomUUID(), schemaVersion: 1, typeId, payload: JSON.stringify(data) };
}

function toSchematicElement(node: ProjectNode, clipboard: SpaceClipboard, allowFiles: boolean): SchemeElement | undefined {
  const { id, label, position, color, content } = node;
  const size = node.size ?? clipboard.measuredSizes?.[id];
  const kind = content.kind === 'portal' ? content.typeId : content.kind;
  const width = Math.round(size?.width ?? (kind === junctionType ? 36 : 232));
  const measuredHeight = Math.min(2048, size?.height ?? (kind === junctionType ? 24 : 96));
  const height = Math.round(node.size?.height ?? measuredHeight);
  const base = { id, label, position, color, width, height, text: '' };
  if (![width, height].every(Number.isFinite) || width < 16 || height < 16 ||
    (kind !== arrowType && (width > 2048 || height > 2048))) return;
  if (content.kind === 'note') return { ...base, kind: 'note', text: content.text };
  if (content.kind === 'asset') return allowFiles ? { ...base, kind: 'asset', asset: content.asset } : undefined;
  if (content.schemaVersion !== 1) return;
  if (kind === checklistType) {
    const checklist: ChecklistData = JSON.parse(content.payload);
    if (Array.isArray(checklist?.items))
      return { ...base, kind: 'checklist', items: checklist.items, checklistGroups: checklist.groups };
  }
  if (kind === junctionType && JSON.parse(content.payload) === 'TextContent') return { ...base, kind: 'junction' };
  if (kind === arrowType && size) {
    const arrow = readArrow(content.payload);
    if (arrow) {
      // Retain world coordinates even when a Space arrow has a fractional size.
      const width = Math.ceil(size.width);
      const height = Math.ceil(size.height);
      return { ...base, kind: 'arrow', width, height, arrow: { ...arrow, points: arrow.points.map(point =>
        ({ x: point.x * size.width / width, y: point.y * size.height / height })) } };
    }
  }
}

export function spaceToSchematic(clipboard: SpaceClipboard, projectId: string) {
  const allowFiles = !clipboard.sourceProjectId || clipboard.sourceProjectId === projectId;
  const elements = clipboard.nodes.flatMap(node => toSchematicElement(node, clipboard, allowFiles) ?? []);
  const byId = new Map(elements.map(item => [item.id, item]));
  const lines: SchemeGraph['lines'] = [];
  for (const link of clipboard.links) {
    if (link.dataType !== 'TextContent') continue;
    const from = byId.get(link.source.nodeId);
    const to = byId.get(link.target.nodeId);
    if (!from || !to || textOutput(from) !== link.source.portId || textInput(to) !== link.target.portId) continue;
    lines.push({ id: link.id, from: from.id, to: to.id, route: 'orthogonal', text: '',
      sourcePort: from.kind === 'junction' ? 'routed' : 'text' });
  }
  return { graph: { elements, lines, groups: copiedGroups(clipboard.groups, byId) },
    skipped: clipboard.nodes.length - elements.length + clipboard.links.length - lines.length };
}

function toSpaceNode(item: SchemeElement, allowFiles: boolean): ProjectNode | undefined {
  const { id, position, width, height, color, kind } = item;
  const base = { id, position, color, size: { width, height } };
  if (item.angle) return;
  if (kind === 'note' || kind === 'text')
    return { ...base, label: item.label ?? 'Untitled note', content: { kind: 'note', text: item.text } };
  if (kind === 'checklist') return { ...base, label: item.label ?? (item.text || 'Checklist'),
    content: portal(checklistType, { items: item.items ?? [], groups: item.checklistGroups }) };
  if (kind === 'asset' && item.asset && allowFiles)
    return { ...base, label: item.label ?? item.asset.name, content: { kind: 'asset', asset: item.asset } };
  if (kind === 'junction') return { ...base, label: item.label ?? 'Junction', content: portal(junctionType, 'TextContent') };
  if (kind === 'arrow' && item.arrow && !item.arrow.from && !item.arrow.to) {
    const { kind: arrowKind, points } = item.arrow;
    const arrow = readArrow(JSON.stringify({ kind: arrowKind, points }));
    if (arrow) return { ...base, label: item.label ?? (arrowKind === 'straight' ? 'Straight arrow' : 'Bézier arrow'),
      content: portal(arrowType, arrow) };
  }
}

export function schematicToSpace(graph: SchemeGraph & { sourceProjectId?: string }, projectId: string) {
  const allowFiles = !graph.sourceProjectId || graph.sourceProjectId === projectId;
  const nodes = graph.elements.flatMap(item => toSpaceNode(item, allowFiles) ?? []);
  const byId = new Map(nodes.map(item => [item.id, item]));
  const elements = new Map(graph.elements.map(item => [item.id, item]));
  const links: DataLink[] = [];
  for (const line of graph.lines) {
    if ((line.sourcePort !== 'text' && line.sourcePort !== 'routed') || line.targetPort || line.text ||
      !byId.has(line.from) || !byId.has(line.to)) continue;
    const sourcePort = textOutput(elements.get(line.from)!);
    const targetPort = textInput(elements.get(line.to)!);
    if (sourcePort && targetPort) links.push({ id: line.id, dataType: 'TextContent', contractVersion: 1, access: 'readOnly',
      source: { nodeId: line.from, portId: sourcePort }, target: { nodeId: line.to, portId: targetPort } });
  }
  const clipboard: SpaceClipboard = { nodes, links, groups: copiedGroups(graph.groups ?? [], byId) };
  return { clipboard,
    skipped: graph.elements.length - nodes.length + graph.lines.length - links.length };
}

export function cloneSchemeGraph(incoming: SchemeGraph, delta: { x: number; y: number }) {
  const ids = new Map(incoming.elements.map(item => [item.id, crypto.randomUUID()]));
  const elements = incoming.elements.map(item => {
    const checklistGroups = new Map(item.checklistGroups?.map(group => [group.id, crypto.randomUUID()]));
    return { ...item, id: ids.get(item.id)!,
      position: { x: item.position.x + delta.x, y: item.position.y + delta.y },
      items: item.items?.map(task => ({ ...task, id: crypto.randomUUID(), groupId: checklistGroups.get(task.groupId ?? '') })),
      checklistGroups: item.checklistGroups?.map(group => ({ ...group, id: checklistGroups.get(group.id)! })),
      arrow: item.arrow && { ...item.arrow, from: ids.get(item.arrow.from ?? ''), to: ids.get(item.arrow.to ?? '') },
    };
  });
  const lines = incoming.lines.flatMap(link => {
    const from = ids.get(link.from);
    const to = ids.get(link.to);
    return from && to ? [{ ...link, id: crypto.randomUUID(), from, to }] : [];
  });
  const groups = (incoming.groups ?? []).map(group => ({ ...offsetGroup(group, delta), id: crypto.randomUUID(),
    members: group.members.flatMap(id => ids.get(id) ?? []) }));
  return { elements, lines, groups };
}
