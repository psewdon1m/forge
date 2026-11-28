import { useId } from 'react';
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

export function ArrowPath({ points, ghost = false }: { points: ProjectPosition[]; ghost?: boolean }) {
  const marker = useId();
  const d = arrowPathData(points);
  if (!d) return null;
  return <>
    <defs><marker id={marker} viewBox="0 0 8 8" markerWidth="7" markerHeight="7" refX="7" refY="4" orient="auto">
      <path d="M 0,0 L 8,4 L 0,8 Z" fill="currentColor" />
    </marker></defs>
    <path className={ghost ? 'arrow-draft-line' : 'arrow-line'} d={d}
      vectorEffect="non-scaling-stroke" fill="none" stroke="currentColor" markerEnd={'url(#' + marker + ')'} />
  </>;
}
