import { useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Pipette, RotateCcw, Trash2 } from 'lucide-react';
import { ProjectDialog } from './project-chrome';
import { resetEditorControl, resetEditorNumber } from './editor-reset';
import { EditorLivePreview } from './editor-live-preview';
import type { CurveColorSpace, CurvePoint, EditorCurves } from './project-api';

const channelNames: Record<CurveColorSpace, readonly string[]> = {
  rgb: ['Red', 'Green', 'Blue'], yuv: ['Y', 'U', 'V'], hls: ['Hue', 'Lightness', 'Saturation'],
  yiq: ['Y', 'I', 'Q'], cmy: ['Cyan', 'Magenta', 'Yellow'],
};
const spaces = ['rgb', 'yuv', 'hls', 'yiq', 'cmy'] as const;
const spaceColors: Record<CurveColorSpace, readonly string[]> = {
  rgb: ['#b83435', '#17734b', '#325cb8'], yuv: ['#474d52', '#276cb6', '#b8444a'],
  hls: ['#8254a5', '#474d52', '#aa4f22'], yiq: ['#474d52', '#aa4f22', '#8254a5'],
  cmy: ['#157d8a', '#a63d86', '#907000'],
};
const identity: CurvePoint[] = [[0, 0], [1, 1]];
export const defaultCurves: EditorCurves = {
  colorSpace: 'rgb', channels: spaces.map(() => [identity, identity, identity]), alpha: identity,
};
const allVisible = [true, true, true, true];
const gap = .001;
const maxPoints = 32;
const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));
const round = (value: number) => Number(value.toFixed(3));
const replace = <T,>(items: T[], index: number, value: T) => items.map((item, i) => index === i ? value : item);
const same = (a: CurvePoint[], b: CurvePoint[]) => a.length === b.length &&
  a.every(([x, y], i) => x === b[i][0] && y === b[i][1]);

function segments(points: CurvePoint[]) {
  const slopes = points.slice(1).map(([x, y], i) => (y - points[i][1]) / (x - points[i][0]));
  const tangents = points.map(([x], i) => {
    if (i === 0) return slopes[0];
    if (i === slopes.length) return slopes[i - 1];
    const left = slopes[i - 1], right = slopes[i];
    if (left * right <= 0) return 0;
    const w1 = 2 * (points[i + 1][0] - x) + x - points[i - 1][0];
    const w2 = points[i + 1][0] - x + 2 * (x - points[i - 1][0]);
    return (w1 + w2) / (w1 / left + w2 / right);
  });
  return points.slice(1).map(([x1, y1], i) => {
    const [x0, y0] = points[i];
    const width = x1 - x0;
    const evaluate = (x: number) => {
      const t = (x - x0) / width;
      const y = y0 + (y1 - y0) * t * t * (3 - 2 * t) +
        width * t * (1 - t) * ((1 - t) * tangents[i] - t * tangents[i + 1]);
      return clamp(y, Math.min(y0, y1), Math.max(y0, y1));
    };
    return { x0, x1, evaluate };
  });
}

function plot([x, y]: CurvePoint) {
  return [5 + 90 * x, 95 - 90 * y];
}

function trace(points: CurvePoint[]) {
  return [plot(points[0]), ...segments(points).flatMap(({ x0, x1, evaluate }) => {
    const count = Math.max(2, Math.ceil((x1 - x0) * 128));
    return Array.from({ length: count }, (_, i) => {
      const x = x0 + (x1 - x0) * (i + 1) / count;
      return plot([x, evaluate(x)]);
    });
  })].map(point => point.join(',')).join(' ');
}

function xLimits(points: CurvePoint[], index: number): [number, number] {
  if (index === 0) return [0, 0];
  if (index === points.length - 1) return [1, 1];
  return [round(points[index - 1][0] + gap), round(points[index + 1][0] - gap)];
}

function movePoint(points: CurvePoint[], index: number, [x, y]: CurvePoint): CurvePoint[] {
  return replace(points, index, [clamp(round(x), ...xLimits(points, index)), round(clamp(y))]);
}

function pointAt(event: PointerEvent<SVGSVGElement>): CurvePoint {
  const rect = event.currentTarget.getBoundingClientRect();
  return [round(clamp(((event.clientX - rect.left) / rect.width - .05) / .9)),
    round(clamp((.95 - (event.clientY - rect.top) / rect.height) / .9))];
}

function nearPoint(points: CurvePoint[], x: number) {
  return points.findIndex(point => Math.abs(point[0] - x) <= gap + 1e-7);
}

function addPoint(points: CurvePoint[], point: CurvePoint) {
  const index = points.findIndex(entry => entry[0] > point[0]);
  if (index < 1 || points.length >= maxPoints) return undefined;
  return { index, points: [...points.slice(0, index), point, ...points.slice(index)] };
}

function Coordinate({ label, value, initial, min, max, onChange }: {
  label: string; value: number; initial: number; min: number; max: number; onChange: (next: number) => void;
}) {
  return <label>{label}
    <input aria-label={label} type="number" step={gap} min={min} max={max} disabled={min === max}
      key={value} defaultValue={round(value)} {...resetEditorNumber(value, initial, onChange, String(round(value)))}
      onBlur={event => {
        const field = event.currentTarget;
        const next = Number.isFinite(field.valueAsNumber) ? clamp(round(field.valueAsNumber), min, max) : value;
        field.value = String(round(next));
        if (Math.abs(next - value) > .0001) onChange(next);
      }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
  </label>;
}

type PickInput = { projectId: string; targetId: string; curvesId: string; colorSpace: CurveColorSpace };

function CurvePicker({ request, onClose, onPick }: { request: PickInput; onClose: () => void; onPick: (values: number[]) => void }) {
  const [src, setSrc] = useState<string>();
  const [error, setError] = useState<string>();
  const [sampling, setSampling] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    let current = true;
    void window.forge?.project.editorCurvesInput(request).then(reply => {
      if (!current) return;
      if (reply.ok && reply.value?.kind === 'image') setSrc(reply.value.src);
      else setError(reply.ok ? 'Connect Image in to sample a pixel.' : reply.error.message);
    }).catch(() => { if (current) setError('Could not open the Curves input.'); });
    return () => { current = false; active.current = false; };
  }, [request]);
  async function sample(at: CurvePoint) {
    const api = window.forge?.project;
    if (!api || sampling) return;
    setSampling(true);
    try {
      const reply = await api.editorCurvesInput({ ...request, at });
      if (!active.current) return;
      if (reply.ok && reply.value?.kind === 'sample') onPick(reply.value.values);
      else setError(reply.ok ? 'The input is unavailable.' : reply.error.message);
    } catch {
      if (active.current) setError('Could not sample the input pixel.');
    } finally {
      if (active.current) setSampling(false);
    }
  }
  return createPortal(<ProjectDialog title="Pick input color" onClose={onClose}>
    {!src && <p role="status">{error ?? 'Loading input…'}</p>}
    {src && <div className="curves-pick-image">
      <button type="button" className="alpha-checker" disabled={sampling} aria-label="Sample a pixel from the input"
        onClick={event => {
          const box = event.currentTarget.querySelector('img')?.getBoundingClientRect();
          if (!box || !box.width || !box.height) return;
          void sample(event.detail === 0 ? [.5, .5] :
            [clamp((event.clientX - box.left) / box.width), clamp((event.clientY - box.top) / box.height)]);
        }}><img src={src} alt="Curves input" draggable={false} /></button>
    </div>}
    {src && error && <p role="status">{error}</p>}
    <div className="dialog-actions"><button type="button" onClick={onClose}>Cancel</button></div>
  </ProjectDialog>, document.body);
}

type Gesture = { pointer: number; index: number; points: CurvePoint[]; moved: boolean };

export function CurvesInspector({ value, projectId, targetId, curvesId, locked, onChange }: {
  value: EditorCurves; projectId: string; targetId?: string; curvesId: string; locked: boolean; onChange: (value: EditorCurves) => void;
}) {
  const live = useContext(EditorLivePreview);
  const [channel, setChannel] = useState(0);
  const [visible, setVisible] = useState(allVisible);
  const [index, setIndex] = useState<number>();
  const [draft, setDraft] = useState<CurvePoint[]>();
  const [picker, setPicker] = useState<PickInput>();
  const gesturing = useRef<Gesture>(undefined);
  const spaceIndex = spaces.indexOf(value.colorSpace);
  const bank = value.channels[spaceIndex];
  const curves = useMemo(() => [...bank, value.alpha], [bank, value.alpha]);
  const active = visible[channel];
  const points = curves[channel];
  const selected = index === undefined ? undefined : points[index];
  const labels = [...channelNames[value.colorSpace], 'Alpha'];
  const colors = [...spaceColors[value.colorSpace], '#66636a'];
  const paths = useMemo(() => curves.map(trace), [curves]);
  const editable = !locked && active;
  const reset = () => { setIndex(undefined); save(identity); };
  function save(next: CurvePoint[]) {
    if (same(next, points)) return;
    if (channel === 3) onChange({ ...value, alpha: next });
    else onChange({ ...value, channels: replace(value.channels, spaceIndex, replace(bank, channel, next)) });
  }
  function selectSpace(colorSpace: CurveColorSpace) {
    setIndex(undefined);
    onChange({ ...value, colorSpace });
  }
  function setVisibility(i: number, shown: boolean) {
    const next = replace(visible, i, shown);
    setVisible(next);
    if (!shown && i === channel) {
      setIndex(undefined);
      const first = next.indexOf(true);
      if (first >= 0) setChannel(first);
    } else if (shown && !active) setChannel(i);
  }
  function remove() {
    if (!editable || index === undefined || index <= 0 || index >= points.length - 1) return;
    save(points.filter((_, i) => i !== index));
    setIndex(undefined);
  }
  function begin(event: PointerEvent<SVGSVGElement>) {
    if (!editable || event.button !== 0) return;
    const handle = (event.target as SVGElement).closest('[data-point]');
    const [x, y] = pointAt(event);
    let to = handle ? Number(handle.getAttribute('data-point')) : nearPoint(points, x);
    if (event.ctrlKey) {
      event.preventDefault();
      if (handle && points[to]) {
        setIndex(to);
        save(movePoint(points, to, [points[to][0], points[to][0]]));
      } else reset();
      return;
    }
    let next = points;
    if (to < 0) {
      const added = addPoint(points, [x, y]);
      if (!added) return;
      to = added.index;
      next = added.points;
    }
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    gesturing.current = { pointer: event.pointerId, index: to, points: next, moved: next !== points };
    setIndex(to);
    setDraft(next);
    if (next !== points) live(() => save(next));
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    const gesture = gesturing.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    gesture.points = movePoint(gesture.points, gesture.index, pointAt(event));
    gesture.moved = true;
    setDraft(gesture.points);
    live(() => save(gesture.points));
  }
  function finish(event: PointerEvent<SVGSVGElement>, commit: boolean) {
    const gesture = gesturing.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    gesturing.current = undefined;
    setDraft(undefined);
    live();
    if (commit && gesture.moved) save(gesture.points);
  }
  function onSample(values: number[]) {
    setPicker(undefined);
    const x = round(clamp(values[channel]));
    const existing = nearPoint(points, x);
    if (existing >= 0) { setIndex(existing); return; }
    const segment = segments(points).find(segment => x >= segment.x0 && x <= segment.x1);
    const added = segment && addPoint(points, [x, round(segment.evaluate(x))]);
    if (added) { setIndex(added.index); save(added.points); }
  }
  const [min, max] = index === undefined || !selected ? [0, 0] : xLimits(points, index);
  return <fieldset disabled={locked} className="editor-inspector editor-curves-inspector nodrag nopan nokey nowheel">
    <label className="editor-inspector-row">Color space
      <select value={value.colorSpace} aria-label="Color space" {...resetEditorControl(() => selectSpace('rgb'))}
        onChange={event => selectSpace(event.currentTarget.value as CurveColorSpace)}>
        {spaces.map(space => <option key={space} value={space}>{space.toUpperCase()}</option>)}
      </select>
    </label>
    <div className="curves-channels" role="group" aria-label="Curve channels">
      {labels.map((name, i) => <div key={i} style={{ '--curve-color': colors[i] } as CSSProperties}>
        <input type="checkbox" aria-label={'Show ' + name + ' curve'} checked={visible[i]}
          {...resetEditorControl(() => setVisibility(i, true))}
          onChange={event => setVisibility(i, event.currentTarget.checked)} />
        <button type="button" aria-pressed={active && i === channel}
          {...resetEditorControl(() => { setChannel(0); setVisibility(0, true); setIndex(undefined); })}
          onClick={() => { setChannel(i); setVisibility(i, true); setIndex(undefined); }}>{name}</button>
      </div>)}
    </div>
    <svg className="curves-graph" viewBox="0 0 100 100" preserveAspectRatio="none" tabIndex={locked ? -1 : 0}
      aria-label={labels[channel] + ' curve graph'} data-editable={editable}
      data-help={editable ? 'Click to add a point. Drag a point to remap the input level to a different output level.' : 'Shows the current mapping from input levels to output levels.'}
      onPointerDown={begin} onPointerMove={move}
      onPointerUp={event => finish(event, true)} onPointerCancel={event => finish(event, false)}
      onLostPointerCapture={event => finish(event, false)}
      onKeyDown={event => {
        if (!editable || index === undefined || !selected) return;
        if (event.key === 'Delete' || event.key === 'Backspace') {
          event.preventDefault(); event.stopPropagation(); remove(); return;
        }
        const delta = event.shiftKey ? .05 : .01;
        const dx = event.key === 'ArrowLeft' ? -delta : event.key === 'ArrowRight' ? delta : 0;
        const dy = event.key === 'ArrowDown' ? -delta : event.key === 'ArrowUp' ? delta : 0;
        if (!dx && !dy) return;
        event.preventDefault(); event.stopPropagation();
        save(movePoint(points, index, [selected[0] + dx, selected[1] + dy]));
      }}>
      <rect className="curves-plot" x={5} y={5} width={90} height={90} />
      {[27.5, 50, 72.5].map(p => <g key={p}><path d={`M ${p} 5 V 95 M 5 ${p} H 95`} /></g>)}
      <path className="curves-diagonal" d="M 5 95 L 95 5" />
      {curves.map((_, i) => i !== channel && visible[i] &&
        <polyline key={i} points={paths[i]} style={{ stroke: colors[i] }} />)}
      {active && <g style={{ '--curve-color': colors[channel] } as CSSProperties}>
        <polyline className="curves-active" points={draft ? trace(draft) : paths[channel]} />
        {(draft ?? points).map((point, i) => {
          const [x, y] = plot(point);
          return <rect key={i} className="curves-point" x={x - 1.5} y={y - 2} width={3} height={4}
            data-point={i} data-selected={i === index} aria-label={'Point ' + (i + 1)} />;
        })}
      </g>}
    </svg>
    <div className="curves-point-control">
      <button type="button" disabled={!editable || !targetId} aria-label="Pick input color" title="Pick input color"
        {...resetEditorControl(() => setPicker(undefined))}
        onClick={() => { if (targetId) setPicker({ projectId, targetId, curvesId, colorSpace: value.colorSpace }); }}><Pipette size={15} /></button>
      <Coordinate label="In" value={selected?.[0] ?? 0} initial={clamp(selected?.[1] ?? 0, min, max)} min={min} max={max}
        onChange={x => { if (selected && index !== undefined) save(movePoint(points, index, [x, selected[1]])); }} />
      <Coordinate label="Out" value={selected?.[1] ?? 0} initial={selected?.[0] ?? 0} min={0} max={editable && selected ? 1 : 0}
        onChange={y => { if (selected && index !== undefined) save(movePoint(points, index, [selected[0], y])); }} />
      <button type="button" aria-label="Delete curve point" title="Delete curve point" onClick={remove}
        disabled={!editable || index === undefined || index === 0 || index >= points.length - 1}><Trash2 size={14} /></button>
      <button type="button" aria-label="Reset curve" title="Reset curve" disabled={!editable} onClick={reset}><RotateCcw size={14} /></button>
    </div>
    {picker && <CurvePicker request={picker} onClose={() => setPicker(undefined)} onPick={onSample} />}
  </fieldset>;
}
