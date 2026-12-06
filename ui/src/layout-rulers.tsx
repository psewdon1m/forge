import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { Viewport } from '@xyflow/react';
import { limit } from './layout-model';
import type { LayoutAxis, LayoutGuide } from './layout-alignment';

const ruler = 19;

function rulerTicks(start: number, length: number, origin: number, zoom: number) {
  const unit = 75 / zoom;
  const scale = 10 ** Math.floor(Math.log10(unit));
  const step = ([1, 2, 5, 10].find(factor => scale * factor >= unit) ?? 10) * scale / 5;
  const first = Math.ceil((start - origin) / zoom / step);
  const last = Math.floor((start + length - origin) / zoom / step);
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => {
    const tick = first + index;
    return { position: origin + tick * zoom * step - start, value: Math.round(tick * step), major: tick % 5 === 0 };
  });
}

export function LayoutRulers({ camera, guides, blocked, onChange }: {
  camera: Viewport; guides: LayoutGuide[]; blocked: boolean; onChange: (guides: LayoutGuide[]) => void;
}) {
  const overlay = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ x: 0, w: 0, h: 0 });
  const [draft, setDraft] = useState<LayoutGuide>();
  const drag = useRef<{ pointer: number; guide: LayoutGuide; existing: boolean }>(undefined);
  useLayoutEffect(() => {
    const element = overlay.current;
    if (!element) return;
    const measure = () => setArea({ x: element.offsetLeft, w: element.clientWidth, h: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function position(event: PointerEvent, axis: LayoutAxis) {
    const bounds = overlay.current!.getBoundingClientRect();
    const pixel = axis === 'x' ? event.clientX - bounds.left + area.x : event.clientY - bounds.top;
    return limit(Math.round((pixel - camera[axis]) / camera.zoom), -100000, 100000);
  }
  function start(event: PointerEvent<HTMLButtonElement>, axis: LayoutAxis, guide?: LayoutGuide) {
    if (blocked || event.button !== 0 || (!guide && guides.length >= 100)) return;
    const next = guide ?? { id: crypto.randomUUID(), axis, position: position(event, axis) };
    drag.current = { pointer: event.pointerId, guide: next, existing: !!guide };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraft(next);
  }
  function move(event: PointerEvent<HTMLDivElement>, finished: boolean) {
    const action = drag.current;
    if (!action || event.pointerId !== action.pointer) return;
    const next = { ...action.guide, position: position(event, action.guide.axis) };
    if (!finished) { setDraft(next); return; }
    const bounds = event.currentTarget.getBoundingClientRect();
    const inCanvas = event.clientX > bounds.left + ruler && event.clientX < bounds.right &&
      event.clientY > bounds.top + ruler && event.clientY < bounds.bottom;
    if (inCanvas || action.existing) {
      const rest = guides.filter(guide => guide.id !== next.id);
      onChange(inCanvas ? [...rest, next] : rest);
    }
    drag.current = undefined;
    setDraft(undefined);
  }
  const top = rulerTicks(area.x, area.w, camera.x, camera.zoom);
  const left = rulerTicks(0, area.h, camera.y, camera.zoom);
  const visible = [...guides.filter(guide => guide.id !== draft?.id), ...(draft ? [draft] : [])];
  return <div className="layout-rulers" ref={overlay} onPointerMove={event => move(event, false)} onPointerUp={event => move(event, true)}
    onLostPointerCapture={() => { drag.current = undefined; setDraft(undefined); }}>
    <button type="button" className="layout-ruler layout-ruler-horizontal" aria-label="Horizontal ruler" data-layout-guide
      disabled={blocked} onPointerDown={event => start(event, 'y')}>
      <svg aria-hidden="true">{top.filter(tick => tick.position >= ruler).map(tick => <g key={tick.position} transform={`translate(-${ruler} 0)`}>
        <line x1={tick.position} x2={tick.position} y1={tick.major ? 12 : 15} y2={ruler}/>
        {tick.major && <text x={tick.position + 3} y={10}>{tick.value}</text>}
      </g>)}</svg>
    </button>
    <button type="button" className="layout-ruler layout-ruler-vertical" aria-label="Vertical ruler" data-layout-guide
      disabled={blocked} onPointerDown={event => start(event, 'x')}>
      <svg aria-hidden="true">{left.filter(tick => tick.position >= ruler).map(tick => <g key={tick.position} transform={`translate(0 -${ruler})`}>
        <line x1={tick.major ? 12 : 15} x2={ruler} y1={tick.position} y2={tick.position}/>
        {tick.major && <text transform={`translate(10 ${tick.position + 3}) rotate(90)`}>{tick.value}</text>}
      </g>)}</svg>
    </button>
    <span className="layout-ruler-corner"/>
    {visible.map(guide => {
      const pixel = camera[guide.axis] + guide.position * camera.zoom - (guide.axis === 'x' ? area.x : 0);
      // Keep the captured button mounted if an existing guide is pulled off the canvas.
      return <button key={guide.id} type="button" className="layout-guide" data-axis={guide.axis} data-layout-guide
        aria-label={`${guide.axis === 'x' ? 'Vertical' : 'Horizontal'} guide ${guide.position}`}
        style={{ [guide.axis === 'x' ? 'left' : 'top']: pixel }}
        tabIndex={guide.id === draft?.id && !drag.current?.existing ? -1 : 0}
        disabled={blocked} onPointerDown={event => start(event, guide.axis, guide)}
        onKeyDown={event => {
          if (event.key !== 'Delete') return;
          event.preventDefault();
          event.stopPropagation();
          onChange(guides.filter(value => value.id !== guide.id));
        }}/>;
    })}
  </div>;
}
