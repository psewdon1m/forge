import { useId, useRef, useState, type PointerEvent } from 'react';
import { useStore } from '@xyflow/react';
import type { ProjectNodeSize, ProjectPosition } from './project-api';

export const arrowType = 'forge.space.arrow';
export type ArrowKind = 'straight' | 'bezier';
export type ArrowDrawing = { kind: ArrowKind; points: ProjectPosition[] };
export const maxArrowPoints = 193;

export function completeArrow(points: ProjectPosition[], kind: ArrowKind) {
  return kind === 'straight' ? points.length === 2
    : points.length >= 4 && points.length <= maxArrowPoints && (points.length - 1) % 3 === 0;
}

export function finishArrow(points: ProjectPosition[], kind: ArrowKind, extend: boolean) {
  return completeArrow(points, kind) && (kind === 'straight' || !extend || points.length === maxArrowPoints);
}

export function arrowInstruction({ kind, points }: ArrowDrawing) {
  if (kind === 'straight' || points.length % 3 === 0) return 'Place arrowhead';
  return points.length % 3 === 1 ? 'Place first control point' : 'Place second control point';
}

export function readArrow(payload: string): ArrowDrawing | undefined {
  const data = JSON.parse(payload) as Partial<ArrowDrawing> | null;
  if (!data || (data.kind !== 'straight' && data.kind !== 'bezier') || !Array.isArray(data.points) ||
    !completeArrow(data.points, data.kind) || data.points.some(point =>
      !point || ![point.x, point.y].every(value => Number.isFinite(value) && value >= 0 && value <= 1))) return;
  return { kind: data.kind, points: data.points };
}

export function arrowGeometry(draw: ArrowDrawing): { position: ProjectPosition; size: ProjectNodeSize; arrow: ArrowDrawing } {
  const xs = draw.points.map(point => point.x);
  const ys = draw.points.map(point => point.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const width = Math.max(40, Math.max(...xs) - left + 24);
  const height = Math.max(40, Math.max(...ys) - top + 24);
  const position = { x: left - 12, y: top - 12 };
  return {
    position, size: { width, height },
    arrow: { kind: draw.kind, points: draw.points.map(point => ({
      x: (point.x - position.x) / width, y: (point.y - position.y) / height,
    })) },
  };
}

export function arrowPathData(points: ProjectPosition[]) {
  if (points.length < 2) return undefined;
  const pair = (point: ProjectPosition) => point.x + ',' + point.y;
  let path = 'M ' + pair(points[0]);
  for (let index = 1; index < points.length; index += 3) {
    const segment = points.slice(index, index + 3);
    path += (segment.length === 3 ? ' C ' : segment.length === 2 ? ' Q ' : ' L ') + segment.map(pair).join(' ');
  }
  return path;
}

export function ArrowDraft({ points }: { points: ProjectPosition[] }) {
  const [x, y, zoom] = useStore(state => state.transform);
  return <svg className="arrow-draft" aria-hidden="true">
    <ArrowPath points={points.map(point => ({ x: x + point.x * zoom, y: y + point.y * zoom }))} ghost />
  </svg>;
}

export type ArrowPointEdit = (index: number, delta: ProjectPosition, screen?: ProjectPosition) => void;

export function EditableArrowPath({ points, onEdit }: { points: ProjectPosition[]; onEdit: ArrowPointEdit }) {
  const zoom = useStore(state => state.transform[2]);
  const [draft, setDraft] = useState<{ index: number; delta: ProjectPosition }>();
  const preview = points.map((point, index) => draft?.index === index
    ? { x: point.x + draft.delta.x, y: point.y + draft.delta.y } : point);
  return <>
    <ArrowPath points={preview} interactive />
    {preview.map((point, index) => {
      const control = index % 3;
      const anchor = control === 1 ? index - 1 : index + 1;
      const adjacent = preview.length > 2 && control !== 0 ? preview[anchor] : undefined;
      return <g key={index}>
        {adjacent && <line className="canvas-arrow-control-line" x1={point.x} y1={point.y}
          x2={adjacent.x} y2={adjacent.y} vectorEffect="non-scaling-stroke" />}
        <ArrowHandle point={point} index={index} count={preview.length} zoom={zoom}
          onDraft={delta => setDraft(delta && { index, delta })} onEdit={onEdit} />
      </g>;
    })}
  </>;
}

export function ArrowHandle({ point, index, count, zoom, onDraft, onEdit }: {
  point: ProjectPosition; index: number; count: number; zoom: number;
  onDraft: (delta?: ProjectPosition) => void; onEdit: ArrowPointEdit;
}) {
  const pointer = useRef<{ id: number; x: number; y: number; zoom: number }>(undefined);
  const last = index === count - 1;
  const control = index % 3 !== 0 && !last;
  const label = index === 0 ? 'Move arrow start' : last ? 'Move arrowhead'
    : (control ? 'Move Bézier control point ' : 'Move Bézier anchor ') + index;
  function move(event: PointerEvent<SVGCircleElement>, finished: boolean) {
    const start = pointer.current;
    if (start?.id !== event.pointerId) return;
    event.stopPropagation();
    const delta = { x: (event.clientX - start.x) / start.zoom, y: (event.clientY - start.y) / start.zoom };
    if (!finished) { onDraft(delta); return; }
    pointer.current = undefined;
    onDraft();
    if (delta.x || delta.y) onEdit(index, delta, { x: event.clientX, y: event.clientY });
  }
  return <circle cx={point.x} cy={point.y} r={(control ? 4 : 5) / zoom}
    className="canvas-arrow-handle nodrag nopan nokey" data-control={control || undefined}
    vectorEffect="non-scaling-stroke" role="button" tabIndex={0} aria-label={label}
    onPointerDown={event => {
      if (event.button !== 0 || pointer.current) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, zoom };
    }} onPointerMove={event => move(event, false)} onPointerUp={event => move(event, true)}
    onLostPointerCapture={() => { pointer.current = undefined; onDraft(); }}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onKeyDown={event => {
      if (event.key === 'Escape' && pointer.current) {
        event.stopPropagation();
        event.currentTarget.releasePointerCapture(pointer.current.id);
        return;
      }
      const key = event.key;
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key) || pointer.current) return;
      event.preventDefault();
      event.stopPropagation();
      const step = event.shiftKey ? 10 : 1;
      onEdit(index, { x: key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0,
        y: key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0 });
    }}><title>{label}</title></circle>;
}

export function ArrowPath({ points, ghost = false, interactive = false }: {
  points: ProjectPosition[]; ghost?: boolean; interactive?: boolean;
}) {
  const marker = useId();
  const d = arrowPathData(points);
  if (!d) return null;
  return <>
    {interactive && <path className="canvas-arrow-hit" d={d} />}
    <defs><marker id={marker} viewBox="0 0 8 8" markerWidth="7" markerHeight="7" refX="7" refY="4" orient="auto">
      <path d="M 0,0 L 8,4 L 0,8 Z" fill="currentColor" />
    </marker></defs>
    <path className={ghost ? 'arrow-draft-line' : 'arrow-line'} d={d}
      vectorEffect="non-scaling-stroke" fill="none" stroke="currentColor" markerEnd={'url(#' + marker + ')'} />
  </>;
}
