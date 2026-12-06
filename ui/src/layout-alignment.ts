import type { LayoutBounds, LayoutPoint } from '../../apps/desktop/layout-artwork.mjs';

export type LayoutAxis = 'x' | 'y';
export type LayoutGuide = { id: string; axis: LayoutAxis; position: number };
export type LayoutSnap = { axis: LayoutAxis; position: number; start: number; end: number;
  gaps?: { start: number; end: number; cross: number }[] };

export function readLayoutGuides(value: unknown): LayoutGuide[] {
  try {
    const guides: unknown = JSON.parse(String(value ?? '[]'));
    if (!Array.isArray(guides)) return [];
    return guides.filter((guide): guide is LayoutGuide => !!guide && typeof guide.id === 'string' &&
      (guide.axis === 'x' || guide.axis === 'y') && Number.isFinite(guide.position) && Math.abs(guide.position) <= 100000).slice(0, 100);
  } catch { return []; }
}

function span(bounds: LayoutBounds, axis: LayoutAxis) {
  const start = bounds[axis];
  const length = axis === 'x' ? bounds.width : bounds.height;
  return { start, end: start + length, middle: start + length / 2, length };
}

export function snapLayoutMove(bounds: LayoutBounds, delta: LayoutPoint, targets: LayoutBounds[], guides: LayoutGuide[], zoom: number) {
  const moving = { ...bounds, x: bounds.x + delta.x, y: bounds.y + delta.y };
  const adjusted = { ...delta };
  const marks: LayoutSnap[] = [];
  for (const axis of ['x', 'y'] as const) {
    const cross = axis === 'x' ? 'y' : 'x';
    const movingSpan = span(moving, axis);
    const movingCross = span(moving, cross);
    let distance = 6 / zoom;
    let change = 0;
    let mark: LayoutSnap | undefined;
    function offer(amount: number, next: LayoutSnap) {
      if (Math.abs(amount) >= distance) return;
      distance = Math.abs(amount);
      change = amount;
      mark = next;
    }
    const anchors = [movingSpan.start, movingSpan.middle, movingSpan.end];
    for (const guide of guides.filter(guide => guide.axis === axis)) {
      for (const anchor of anchors) offer(guide.position - anchor, { axis, position: guide.position,
        start: movingCross.start, end: movingCross.end });
    }
    for (const target of targets) {
      const line = span(target, axis);
      const length = span(target, cross);
      for (const position of [line.start, line.middle, line.end]) {
        for (const anchor of anchors) offer(position - anchor, { axis, position,
          start: Math.min(movingCross.start, length.start), end: Math.max(movingCross.end, length.end) });
      }
    }
    const neighbors = targets.filter(target => {
      const region = span(target, cross);
      return region.end > movingCross.start && region.start < movingCross.end;
    }).map(target => span(target, axis));
    const left = neighbors.filter(target => target.end <= movingSpan.start + 6 / zoom).sort((a, b) => b.end - a.end);
    const right = neighbors.filter(target => target.start >= movingSpan.end - 6 / zoom).sort((a, b) => a.start - b.start);
    function equalGaps(start: number, pairs: [number, number][]) {
      const gaps = pairs.map(([from, to]) => ({ start: from, end: to, cross: movingCross.middle }));
      if (gaps.some(gap => gap.end <= gap.start)) return;
      offer(start - movingSpan.start, { axis, position: start, start: movingCross.start, end: movingCross.end, gaps });
    }
    if (left[0] && right[0]) {
      const gap = (right[0].start - left[0].end - movingSpan.length) / 2;
      const start = left[0].end + gap;
      equalGaps(start, [[left[0].end, start], [start + movingSpan.length, right[0].start]]);
    }
    if (left[0] && left[1]) {
      const gap = left[0].start - left[1].end;
      equalGaps(left[0].end + gap, [[left[1].end, left[0].start], [left[0].end, left[0].end + gap]]);
    }
    if (right[0] && right[1]) {
      const gap = right[1].start - right[0].end;
      const end = right[0].start - gap;
      equalGaps(end - movingSpan.length, [[end, right[0].start], [right[0].end, right[1].start]]);
    }
    adjusted[axis] += change;
    if (mark) marks.push(mark);
  }
  return { delta: adjusted, marks };
}
