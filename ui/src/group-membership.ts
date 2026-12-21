import type { GroupMembership, ProjectGroup, ProjectGroupFrame } from './project-api';

export type GroupObject = ProjectGroupFrame & { id: string };

export function reconcileGroupMembers(groups: ProjectGroup[], objects: GroupObject[]): ProjectGroup[] {
  if (!groups.length) return groups;
  const currentOwner = new Map(groups.flatMap(group => group.members.map(id => [id, group] as const)));
  const framedGroups = groups.filter(group => group.frame).reverse();
  const members = new Map(groups.map(group => [group.id, [] as string[]]));
  for (const object of objects) {
    const current = currentOwner.get(object.id);
    const owner = current && (!current.frame || contains(current.frame, object))
      ? current : framedGroups.find(group => contains(group.frame!, object));
    if (owner) members.get(owner.id)!.push(object.id);
  }
  return groups.map(group => {
    const next = members.get(group.id)!;
    return next.length === group.members.length && next.every((id, index) => group.members[index] === id)
      ? group : { ...group, members: next };
  });
}

function contains(frame: ProjectGroupFrame, object: GroupObject) {
  const tolerance = .25;
  const { x, y } = frame.position;
  return object.position.x >= x - tolerance && object.position.y >= y - tolerance &&
    object.position.x + object.size.width <= x + frame.size.width + tolerance &&
    object.position.y + object.size.height <= y + frame.size.height + tolerance;
}

export function changedGroupMembers(before: ProjectGroup[], after: ProjectGroup[]): GroupMembership[] {
  const previous = new Map(before.map(group => [group.id, new Set(group.members)]));
  return after.flatMap(({ id, members }) => {
    const known = previous.get(id);
    return known && (known.size !== members.length || members.some(member => !known.has(member))) ? [{ id, members }] : [];
  });
}
