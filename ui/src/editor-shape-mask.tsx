import { useContext, useId, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { Circle, Pentagon, Square } from 'lucide-react';
import { EditorAmount, EditorNumberField } from './editor-amount';
import { resetEditorControl } from './editor-reset';
import { EditorLivePreview } from './editor-live-preview';
import type { EditorFrame, EditorMaskGeometry, EditorMaskKind, EditorMaskPoint, EditorShapeMask } from './project-api';

export const maskKinds = ['rectangle', 'ellipse', 'polygon'] as const;
export const maskNames = { rectangle: 'Rectangle', ellipse: 'Ellipse', polygon: 'Polygon' };
export const maskIcons = { rectangle: Square, ellipse: Circle, polygon: Pentagon };
const maxVertices = 64;
const round = (value: number) => Number(value.toFixed(3));
const clamp = (value: number, min = -2, max = 3) => Math.min(max, Math.max(min, value));
const coordinate = (value: number) => round(clamp(value));
const length = (value: number) => round(clamp(value, .001, 2));
const origin: EditorMaskPoint = [.5, .5];
const size: EditorMaskPoint = [.6, .5];

export function defaultShapeMask(kind: EditorMaskKind): EditorShapeMask {
  const geometry: EditorMaskGeometry = kind === 'polygon'
    ? { kind, points: [[.2, .26], [.8, .26], [.68, .76], [.3, .76]] }
    : { kind, center: origin, size, rotation: 0 };
  return { geometry, feather: 0, opacity: 1, invert: false };
}

type Box = { width: number; height: number };
type Primitive = Exclude<EditorMaskGeometry, { kind: 'polygon' }>;
type Drag = { pointer: number; handle: string; start: EditorMaskPoint; geometry: EditorMaskGeometry; next?: EditorMaskGeometry };
const px = ([x, y]: EditorMaskPoint, box: Box): EditorMaskPoint => [x * box.width, y * box.height];
const normalize = ([x, y]: EditorMaskPoint, box: Box): EditorMaskPoint => [x / box.width, y / box.height];
const delta = ([x, y]: EditorMaskPoint, [a, b]: EditorMaskPoint): EditorMaskPoint => [x - a, y - b];
const withPoint = (points: EditorMaskPoint[], index: number, point: EditorMaskPoint) =>
  points.map((entry, i) => i === index ? point : entry);

function rotate([x, y]: EditorMaskPoint, angle: number): EditorMaskPoint {
  const theta = angle * Math.PI / 180;
  const c = Math.cos(theta), s = Math.sin(theta);
  return [x * c - y * s, x * s + y * c];
}

function absolute([x, y]: EditorMaskPoint, geometry: Primitive, box: Box): EditorMaskPoint {
  const [cx, cy] = px(geometry.center, box);
  const [sx, sy] = px(geometry.size, box);
  const [ox, oy] = rotate([x * sx, y * sy], geometry.rotation);
  return [cx + ox, cy + oy];
}

function shapeElement(geometry: EditorMaskGeometry, box: Box) {
  if (geometry.kind === 'polygon') return <polygon points={geometry.points.map(point => px(point, box).join(',')).join(' ')} fillRule="evenodd" />;
  const [x, y] = px(geometry.center, box);
  const [w, h] = px(geometry.size, box);
  const transform = `rotate(${geometry.rotation} ${x} ${y})`;
  return geometry.kind === 'rectangle'
    ? <rect x={x - w / 2} y={y - h / 2} width={w} height={h} transform={transform} />
    : <ellipse cx={x} cy={y} rx={w / 2} ry={h / 2} transform={transform} />;
}

function translatePolygon(points: EditorMaskPoint[], movement: EditorMaskPoint): EditorMaskPoint[] {
  const x = points.map(point => point[0]), y = points.map(point => point[1]);
  const dx = clamp(movement[0], -2 - Math.min(...x), 3 - Math.max(...x));
  const dy = clamp(movement[1], -2 - Math.min(...y), 3 - Math.max(...y));
  return points.map(([x, y]) => [coordinate(x + dx), coordinate(y + dy)]);
}

function dragGeometry(gesture: Drag, point: EditorMaskPoint, box: Box): EditorMaskGeometry {
  const { geometry, handle, start } = gesture;
  const movement = delta(point, start);
  if (geometry.kind === 'polygon') {
    const index = Number(handle);
    if (Number.isInteger(index)) {
      const [x, y] = geometry.points[index];
      return { ...geometry, points: withPoint(geometry.points, index, [coordinate(x + movement[0]), coordinate(y + movement[1])]) };
    }
    return { ...geometry, points: translatePolygon(geometry.points, movement) };
  }
  if (handle === 'size') {
    const local = normalize(rotate(px(movement, box), -geometry.rotation), box);
    return { ...geometry, size: [length(geometry.size[0] + 2 * local[0]), length(geometry.size[1] + 2 * local[1])] };
  }
  return { ...geometry, center: [coordinate(geometry.center[0] + movement[0]), coordinate(geometry.center[1] + movement[1])] };
}

export function ShapeMaskInspector({ value, frame, image, locked, onChange }: {
  value: EditorShapeMask; frame?: EditorFrame; image?: string; locked: boolean; onChange: (value: EditorShapeMask) => void;
}) {
  const live = useContext(EditorLivePreview);
  const [draft, setDraft] = useState<EditorMaskGeometry>();
  const [vertices, setVertices] = useState<EditorMaskPoint[]>();
  const [selected, setSelected] = useState<number>();
  const gesture = useRef<Drag>(undefined);
  const maskId = useId();
  const geometry = value.geometry;
  const shown = draft ?? geometry;
  const defaults = defaultShapeMask(geometry.kind).geometry;
  const aspect = frame ? frame.width / frame.height : 16 / 9;
  const box = { width: 320 * Math.min(1, aspect), height: 320 * Math.min(1, 1 / aspect) };
  const selectedPoint = geometry.kind === 'polygon' && selected !== undefined ? geometry.points[selected] : undefined;
  const save = (next: EditorMaskGeometry) => {
    if (JSON.stringify(next) !== JSON.stringify(geometry)) onChange({ ...value, geometry: next });
  };
  function resetGeometry() {
    setVertices(undefined);
    setSelected(undefined);
    save(defaults);
  }
  function completePolygon() {
    if (!vertices || vertices.length < 3) return;
    save({ kind: 'polygon', points: vertices });
    setVertices(undefined);
    setSelected(undefined);
  }
  function deletePoint() {
    if (geometry.kind !== 'polygon' || !selectedPoint || geometry.points.length <= 3) return;
    save({ ...geometry, points: geometry.points.filter((_, i) => i !== selected) });
    setSelected(undefined);
  }
  function at(event: PointerEvent<SVGSVGElement>): EditorMaskPoint {
    const rect = event.currentTarget.getBoundingClientRect();
    return [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height];
  }
  function pointerDown(event: PointerEvent<SVGSVGElement>) {
    if (locked || event.button !== 0) return;
    const handle = (event.target as SVGElement).closest('[data-mask-handle]')?.getAttribute('data-mask-handle');
    if (event.ctrlKey) {
      event.preventDefault();
      if (vertices) { setVertices(undefined); return; }
      if (geometry.kind !== 'polygon' && defaults.kind !== 'polygon' && handle) {
        save(handle === 'size' ? { ...geometry, size: defaults.size } : { ...geometry, center: defaults.center });
      } else if (geometry.kind === 'polygon' && defaults.kind === 'polygon' && handle && defaults.points[Number(handle)]) {
        const index = Number(handle);
        save({ ...geometry, points: withPoint(geometry.points, index, defaults.points[index]) });
      } else resetGeometry();
      return;
    }
    event.currentTarget.focus({ preventScroll: true });
    const point = at(event);
    if (vertices) {
      if (handle === 'close') completePolygon();
      else if (vertices.length < maxVertices) {
        const next: EditorMaskPoint = [round(clamp(point[0], 0, 1)), round(clamp(point[1], 0, 1))];
        if (!vertices.some(([x, y]) => x === next[0] && y === next[1])) setVertices([...vertices, next]);
      }
      return;
    }
    if (!handle) { setSelected(undefined); return; }
    const index = Number(handle);
    setSelected(geometry.kind === 'polygon' && Number.isInteger(index) ? index : undefined);
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { pointer: event.pointerId, handle, start: point, geometry };
  }
  function pointerMove(event: PointerEvent<SVGSVGElement>) {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) return;
    const next = dragGeometry(current, at(event), box);
    current.next = next;
    setDraft(next);
    live(() => save(next));
  }
  function finish(event: PointerEvent<SVGSVGElement>, commit: boolean) {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) return;
    gesture.current = undefined;
    setDraft(undefined);
    live();
    if (commit && current.next) save(current.next);
  }
  const fields = (name: string, pair: EditorMaskPoint, original: EditorMaskPoint, labels: string[], min: number, max: number,
    change: (next: EditorMaskPoint) => void) => <div className="editor-inspector-row"><span>{name}</span>
    <div className="editor-mask-coordinates">{pair.map((entry, i) => <EditorNumberField key={i} label={labels[i]}
      value={entry} initial={original[i]} min={min} max={max} step={.001}
      onChange={next => change(i === 0 ? [next, pair[1]] : [pair[0], next])} />)}</div>
  </div>;
  return <fieldset disabled={locked} className="editor-inspector editor-mask-inspector nodrag nopan nokey nowheel">
    <div className="editor-mask-stage" style={{ '--mask-aspect': aspect } as CSSProperties}>
      {image && <img src={image} alt="" draggable={false} />}
      <svg viewBox={`0 0 ${box.width} ${box.height}`} tabIndex={locked ? -1 : 0} aria-label="Mask shape"
        data-drawing={Boolean(vertices)} onPointerDown={pointerDown} onPointerMove={pointerMove}
        onPointerUp={event => finish(event, true)} onPointerCancel={event => finish(event, false)}
        onLostPointerCapture={event => finish(event, false)}
        onKeyDown={event => {
          if (vertices && (event.key === 'Enter' || event.key === 'Escape')) {
            event.preventDefault(); event.stopPropagation();
            if (event.key === 'Enter') completePolygon(); else setVertices(undefined);
          } else if (geometry.kind === 'polygon' && selectedPoint && event.key === 'Delete') {
            event.preventDefault(); event.stopPropagation(); deletePoint();
          }
        }}>
        {!vertices && <>
          <defs><mask id={maskId} style={{ maskType: 'luminance' }} maskUnits="userSpaceOnUse" x={0} y={0}
            width={box.width} height={box.height}>
            {value.invert && <rect width={box.width} height={box.height} fill="white" />}
            <g fill={value.invert ? 'black' : 'white'}>{shapeElement(shown, box)}</g>
          </mask></defs>
          <rect width={box.width} height={box.height} fill="white" opacity={.65 * value.opacity} mask={`url(#${maskId})`} />
          <g className="editor-mask-outline" data-mask-handle="move">{shapeElement(shown, box)}</g>
        </>}
        {vertices && <polyline className="editor-mask-draft" points={vertices.map(p => px(p, box).join(',')).join(' ')} />}
        {(vertices ?? (shown.kind === 'polygon' ? shown.points : [])).map((p, i) => {
          const [x, y] = px(p, box);
          return <circle key={i} className="editor-mask-point" r={4.5} cx={x} cy={y} data-selected={selected === i}
            aria-label={vertices && i === 0 ? 'Close polygon' : 'Vertex ' + (i + 1)}
            data-mask-handle={vertices ? i === 0 ? 'close' : undefined : i} />;
        })}
        {!vertices && shown.kind !== 'polygon' && ([['move', absolute([0, 0], shown, box)], ['size', absolute([.5, .5], shown, box)]] as const)
          .map(([name, [x, y]]) => <rect key={name} x={x - 4} y={y - 4} width={8} height={8} className="editor-mask-point"
            data-mask-handle={name} aria-label={name === 'move' ? 'Move mask' : 'Resize mask'} />)}
      </svg>
    </div>
    {geometry.kind !== 'polygon' && <>
      {fields('Center X/Y', geometry.center, origin, ['Center X', 'Center Y'], -2, 3, center => save({ ...geometry, center }))}
      {fields('Width / Height', geometry.size, size, ['Width', 'Height'], .001, 2, size => save({ ...geometry, size }))}
      <EditorAmount label="Rotation" value={geometry.rotation} initial={0} min={-180} max={180} step={1}
        onChange={rotation => save({ ...geometry, rotation })} />
    </>}
    {geometry.kind === 'polygon' && <div className="editor-mask-actions">
      {vertices ? <>
        <button type="button" onClick={completePolygon} disabled={vertices.length < 3}>Finish polygon</button>
        <button type="button" onClick={() => setVertices(undefined)}>Cancel</button>
      </> : <>
        <button type="button" {...resetEditorControl(() => resetGeometry())} onClick={() => { setSelected(undefined); setVertices([]); }}>Draw polygon</button>
        <button type="button" onClick={deletePoint} disabled={!selectedPoint || geometry.points.length <= 3}>Delete point</button>
        <button type="button" onClick={resetGeometry}>Reset shape</button>
      </>}
    </div>}
    {!vertices && geometry.kind === 'polygon' && defaults.kind === 'polygon' && selected !== undefined && selectedPoint &&
      fields('Vertex X/Y', selectedPoint, defaults.points[selected] ?? selectedPoint, ['Vertex X', 'Vertex Y'], -2, 3,
        point => save({ ...geometry, points: withPoint(geometry.points, selected, point) }))}
    <EditorAmount label="Feather (px)" value={value.feather} initial={0} min={0} max={256}
      onChange={feather => onChange({ ...value, feather })} />
    <EditorAmount label="Opacity" value={value.opacity} initial={1} min={0} max={1}
      onChange={opacity => onChange({ ...value, opacity })} />
    <label className="editor-inspector-row">Invert
      <input className="editor-mask-invert" type="checkbox" aria-label="Invert" checked={value.invert}
        {...resetEditorControl(() => onChange({ ...value, invert: false }))}
        onChange={event => onChange({ ...value, invert: event.currentTarget.checked })} />
    </label>
  </fieldset>;
}
