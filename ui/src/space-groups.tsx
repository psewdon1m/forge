
import React, { useRef, useState } from 'react';
import type { Node } from '@xyflow/react';
import type { ProjectGroup, ProjectGroupFrame, ProjectPosition } from './project-api';
import { spaceNodeSize } from './space-navigation';
import type { GroupObject } from './group-membership';

type GroupableNode = Node<{ kind: string; provisional?: boolean }>;

function frameBetween(first: ProjectPosition, second: ProjectPosition): ProjectGroupFrame {
  return {
    position: { x: Math.min(first.x, second.x), y: Math.min(first.y, second.y) },
    size: { width: Math.abs(second.x - first.x), height: Math.abs(second.y - first.y) },
  };
}

export function enclosingGroupFrame(nodes: GroupableNode[], grid?: number): ProjectGroupFrame {
  const padding = grid ?? 16;
  const low = (value: number) => grid ? Math.floor(value / grid) * grid : value;
  const high = (value: number) => grid ? Math.ceil(value / grid) * grid : value;
  return frameBetween({
    x: low(Math.min(...nodes.map(node => node.position.x)) - padding),
    y: low(Math.min(...nodes.map(node => node.position.y)) - padding),
  }, {
    x: high(Math.max(...nodes.map(node => node.position.x + spaceNodeSize(node).width)) + padding),
    y: high(Math.max(...nodes.map(node => node.position.y + spaceNodeSize(node).height)) + padding),
  });
}

export function groupObjects(nodes: GroupableNode[]): GroupObject[] {
  return nodes.filter(node => node.data.kind !== 'group' && !node.data.provisional)
    .map(node => ({ id: node.id, position: node.position, size: spaceNodeSize(node) }));
}

export function offsetGroup(group: ProjectGroup, offset: ProjectPosition): ProjectGroup {
  if (!group.frame) return group;
  const { x, y } = group.frame.position;
  return { ...group, frame: { ...group.frame, position: { x: x + offset.x, y: y + offset.y } } };
}

export function SpaceGroupDraw({ screenToPosition, positionToScreen, grid, onCreate, onCancel }: {
  screenToPosition: (screen: ProjectPosition) => ProjectPosition;
  positionToScreen: (point: ProjectPosition) => ProjectPosition;
  grid?: number;
  onCreate: (frame: ProjectGroupFrame) => void;
  onCancel: () => void;
}) {
  const drag = useRef<{ start: ProjectPosition; pointer: number }>(undefined);
  const [draft, setDraft] = useState<ProjectGroupFrame>();
  const point = (event: React.PointerEvent) => ({ x: event.clientX, y: event.clientY });
  function getFrame(start: ProjectPosition, end: ProjectPosition) {
    const frame = frameBetween(screenToPosition(start), screenToPosition(end));
    if (!grid) return frame;
    const { x, y } = frame.position;
    return frameBetween({ x: Math.floor(x / grid) * grid, y: Math.floor(y / grid) * grid }, {
      x: Math.ceil((x + frame.size.width) / grid) * grid, y: Math.ceil((y + frame.size.height) / grid) * grid,
    });
  }

  return <div className="space-group-draw" aria-label="Draw a group" onContextMenu={event => {
    event.preventDefault();
    onCancel();
  }} onPointerDown={event => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { start: point(event), pointer: event.pointerId };
  }} onPointerMove={event => {
    if (drag.current?.pointer !== event.pointerId) return;
    const frame = getFrame(drag.current.start, point(event));
    const start = positionToScreen(frame.position);
    const end = positionToScreen({ x: frame.position.x + frame.size.width, y: frame.position.y + frame.size.height });
    const bounds = event.currentTarget.getBoundingClientRect();
    setDraft({ position: { x: start.x - bounds.left, y: start.y - bounds.top },
      size: { width: end.x - start.x, height: end.y - start.y } });
  }} onPointerUp={event => {
    if (drag.current?.pointer !== event.pointerId) return;
    const end = point(event);
    const { start } = drag.current;
    drag.current = undefined;
    setDraft(undefined);
    if (Math.abs(start.x - end.x) < 5 || Math.abs(start.y - end.y) < 5) return;
    const frame = getFrame(start, end);
    if (frame.size.width > 0 && frame.size.height > 0) onCreate(frame);
  }} onLostPointerCapture={() => {
    drag.current = undefined;
    setDraft(undefined);
  }}>
    {draft && <div className="space-group-draft" style={{ left: draft.position.x, top: draft.position.y, ...draft.size }} />}
  </div>;
}
