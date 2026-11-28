import { useRef, useState, type PointerEvent } from 'react';
import { useStore, type NodeChange } from '@xyflow/react';
import type { ProjectNodeSize, ProjectPosition } from './project-api';
import { ArrowPath } from './space-arrows';

type CopyItem = ProjectNodeSize & {
  id: string;
  position: ProjectPosition;
  points?: ProjectPosition[];
  hidden?: boolean;
  outline?: boolean;
};
type CopyDrag = { start: ProjectPosition; items: CopyItem[]; ids: Set<string> };
type CopyPreview = { items: CopyItem[]; offset: ProjectPosition };

export function useCanvasCopyDrag(toCanvas: (point: ProjectPosition) => ProjectPosition, grid?: number) {
  const press = useRef<ProjectPosition>(undefined);
  const drag = useRef<CopyDrag>(undefined);
  const [preview, setPreview] = useState<CopyPreview>();

  function capture(event: PointerEvent, enabled: boolean) {
    if (event.button !== 0 || !event.isPrimary) return;
    if (drag.current) {
      drag.current = undefined;
      setPreview(undefined);
    }
    press.current = enabled && event.ctrlKey ? toCanvas({ x: event.clientX, y: event.clientY }) : undefined;
  }

  function placement(event: MouseEvent | TouchEvent, start: ProjectPosition) {
    if (!('clientX' in event)) return { x: 0, y: 0 };
    const position = toCanvas({ x: event.clientX, y: event.clientY });
    const snap = (delta: number) => grid ? Math.round(delta / grid) * grid : delta;
    return { x: snap(position.x - start.x), y: snap(position.y - start.y) };
  }

  function move(event: MouseEvent | TouchEvent) {
    if (!drag.current) return;
    const { start, items } = drag.current;
    const offset = placement(event, start);
    const visible = items.filter(item => !item.hidden);
    setPreview(visible.length && (offset.x || offset.y) ? { offset, items: visible } : undefined);
  }

  function start(event: MouseEvent | TouchEvent, selection: () => CopyItem[]) {
    if (!press.current) return false;
    const items = selection();
    if (!items.length) return false;
    drag.current = { start: press.current, items, ids: new Set(items.map(item => item.id)) };
    move(event);
    return true;
  }

  function finish(event: MouseEvent | TouchEvent) {
    const current = drag.current;
    press.current = undefined;
    drag.current = undefined;
    if (!current) return;
    setPreview(undefined);
    const offset = placement(event, current.start);
    return { ids: current.ids, offset };
  }

  function keep(change: NodeChange) {
    return change.type !== 'position' || !drag.current?.ids.has(change.id);
  }

  return { capture, start, move, finish, keep, preview };
}

export function CanvasCopyPreview({ preview }: { preview: CopyPreview }) {
  const [x, y, zoom] = useStore(state => state.transform);
  return <svg className="canvas-copy-preview" aria-hidden="true">
    <g transform={`translate(${x} ${y}) scale(${zoom}) translate(${preview.offset.x} ${preview.offset.y})`}>
      {preview.items.map(item => <g key={item.id} transform={`translate(${item.position.x} ${item.position.y})`}>
        {item.points ? <ArrowPath points={item.points} /> :
          <rect width={item.width} height={item.height} vectorEffect="non-scaling-stroke" data-outline={item.outline || undefined} />}
      </g>)}
    </g>
  </svg>;
}
