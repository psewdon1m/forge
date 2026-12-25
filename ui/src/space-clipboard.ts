import type { ClipboardFile, DataLink, ProjectGroup, ProjectNode, ProjectNodeSize } from './project-api';

export type SpaceClipboard = { nodes: ProjectNode[]; groups: ProjectGroup[]; links: DataLink[]; files?: ClipboardFile[];
  sourceProjectId?: string; measuredSizes?: Record<string, ProjectNodeSize> };
const header = /^FORGE-SPACE\/1\r?\n/;

export function encodeSpaceClipboard(selection: SpaceClipboard) {
  return 'FORGE-SPACE/1\n' + JSON.stringify(selection);
}

export function decodeSpaceClipboard(text: string): SpaceClipboard | undefined {
  const candidate = text.trim();
  const fence = /^\x60{3}[^\r\n]*\r?\n([\s\S]+)\r?\n\x60{3}$/.exec(candidate);
  const payload = fence?.[1].trimStart() ?? candidate;
  if (!payload.startsWith('FORGE-SPACE/')) return undefined;
  if (!header.test(payload)) throw new Error('Unsupported Forge clipboard format.');
  let decoded: Partial<SpaceClipboard> | null;
  try {
    decoded = JSON.parse(payload.replace(header, ''));
  } catch {
    throw new Error('The copied Forge text is incomplete or damaged.');
  }
  if (!decoded || !Array.isArray(decoded.nodes) || decoded.nodes.length > 25_000 ||
    !Array.isArray(decoded.groups) || decoded.nodes.length + decoded.groups.length > 25_000 ||
    (!decoded.nodes.length && !decoded.groups.length) || !Array.isArray(decoded.links) ||
    (decoded.files !== undefined && (!Array.isArray(decoded.files) || decoded.files.length > 50)) || decoded.nodes.some(node =>
      !node || !Number.isFinite(node.position?.x) || !Number.isFinite(node.position?.y)) || decoded.groups.some(group =>
      !group || !Array.isArray(group.members) || (group.frame && ![
        group.frame.position?.x, group.frame.position?.y, group.frame.size?.width, group.frame.size?.height,
      ].every(Number.isFinite)))) {
    throw new Error('Invalid Forge clipboard content.');
  }
  return { nodes: decoded.nodes, groups: decoded.groups, links: decoded.links, files: decoded.files,
    sourceProjectId: decoded.sourceProjectId, measuredSizes: decoded.measuredSizes };
}
