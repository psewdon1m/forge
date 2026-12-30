// Keep dormant nodes in project snapshots, but omit them from interactive views.
export const hiddenSpaceKinds = new Set(['git', 'translationTrainer']);
const hiddenTypes = new Set(['forge.git', 'forge.translation-trainer', 'forge.semantic-deidentification']);

export const visibleSpaceNode = node => !hiddenTypes.has(node.content.typeId);

export function visibleSpace(space) {
  const nodes = space.nodes.filter(visibleSpaceNode);
  if (nodes.length === space.nodes.length) return space;
  const ids = new Set(nodes.map(node => node.id));
  const groups = space.groups?.map(group => ({ ...group, members: group.members.filter(id => ids.has(id)) }))
    .filter(group => group.members.length);
  const links = space.links?.filter(link => ids.has(link.source.nodeId) && ids.has(link.target.nodeId));
  return { ...space, nodes, groups, links };
}
