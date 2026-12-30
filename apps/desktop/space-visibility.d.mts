import type { ProjectNode, ProjectView } from '../../ui/src/project-api';

export const hiddenSpaceKinds: ReadonlySet<string>;
export function visibleSpaceNode(node: ProjectNode): boolean;
export function visibleSpace(space: ProjectView['space']): ProjectView['space'];
