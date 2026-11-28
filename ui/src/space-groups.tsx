
import React, { useRef, useState } from 'react';
import type { Node } from '@xyflow/react';
import type { ProjectGroup, ProjectGroupFrame, ProjectPosition } from './project-api';
import { spaceNodeSize } from './space-navigation';

type GroupableNode = Node<{ kind: string; groupId?: string; provisional?: boolean }>;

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

export function groupMembersIn(frame: ProjectGroupFrame, nodes: GroupableNode[], groupId?: string) {
  const { position: { x, y }, size: { width, height } } = frame;
  return nodes.filter(node => {
    if (node.data.kind === 'group' || node.data.provisional || (node.data.groupId && node.data.groupId !== groupId)) return false;
    const size = spaceNodeSize(node);
    return node.position.x >= x && node.position.y >= y &&
      node.position.x + size.width <= x + width && node.position.y + size.height <= y + height;
  }).map(node => node.id);
}

export function offsetGroup(group: ProjectGroup, offset: ProjectPosition): ProjectGroup {
  if (!group.frame) return group;
  const { x, y } = group.frame.position;
  return { ...group, frame: { ...group.frame, position: { x: x + offset.x, y: y + offset.y } } };
}

export function SpaceGroupDraw({ screenToPosition, onCreate, onCancel }: {
  screenToPosition: (screen: ProjectPosition) => ProjectPosition;
  onCreate: (frame: ProjectGroupFrame) => void;
  onCancel: () => void;
}) {
  const drag = useRef<{ start: ProjectPosition; pointer: number }>(undefined);
  const [draft, setDraft] = useState<ProjectGroupFrame>();
  const point = (event: React.PointerEvent) => ({ x: event.clientX, y: event.clientY });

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
    const box = frameBetween(drag.current.start, point(event));
    const bounds = event.currentTarget.getBoundingClientRect();
    setDraft({ ...box, position: { x: box.position.x - bounds.left, y: box.position.y - bounds.top } });
  }} onPointerUp={event => {
    if (drag.current?.pointer !== event.pointerId) return;
    const end = point(event);
    const { start } = drag.current;
    drag.current = undefined;
    setDraft(undefined);
    if (Math.abs(start.x - end.x) < 5 || Math.abs(start.y - end.y) < 5) return;
    const frame = frameBetween(screenToPosition(start), screenToPosition(end));
    if (frame.size.width > 0 && frame.size.height > 0) onCreate(frame);
  }} onLostPointerCapture={() => {
    drag.current = undefined;
    setDraft(undefined);
  }}>
    {draft && <div className="space-group-draft" style={{ left: draft.position.x, top: draft.position.y, ...draft.size }} />}
  </div>;
}
