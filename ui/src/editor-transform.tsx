import { useContext, useRef, useState, type CSSProperties } from 'react';
import { Crosshair, FlipHorizontal2, FlipVertical2, RotateCcw } from 'lucide-react';
import type { EditorFrame, EditorTransform } from './project-api';
import { resetEditorControl, resetEditorNumber } from './editor-reset';
import { EditorLivePreview } from './editor-live-preview';

type Point = [number, number];

export const defaultTransform: EditorTransform = { units: 'relative', center: [.5, .5], pivot: [.5, .5],
  sizeAspect: true, size: 1, aspect: 1, angle: 0, flipX: false, flipY: false };

function changeUnits(value: EditorTransform, units: EditorTransform['units'], frame: EditorFrame): EditorTransform {
  if (units === value.units) return value;
  const convert = ([x, y]: Point): Point => units === 'pixels'
    ? [x * frame.width, y * frame.height] : [x / frame.width, y / frame.height];
  return { ...value, units, center: convert(value.center), pivot: convert(value.pivot) };
}

function Coordinate({ label, value, initial, onChange, min, max, step }: {
  label: string; value: number; initial?: number; onChange: (value: number) => void; min: number; max: number; step: number;
}) {
  const formatted = String(Number(value.toFixed(8)));
  return <input type="number" key={value} defaultValue={formatted} aria-label={label} step={step} min={min} max={max}
    {...resetEditorNumber(value, initial, onChange, formatted)}
    onBlur={event => {
      const input = event.currentTarget;
      const number = input.valueAsNumber;
      if (input.value === formatted || !Number.isFinite(number)) { input.value = formatted; return; }
      const next = Math.max(min, Math.min(max, number));
      input.value = String(next);
      if (next !== value) onChange(next);
    }} onKeyDown={event => {
      if (event.key === 'Enter') event.currentTarget.blur();
      if (event.key === 'Escape') { event.currentTarget.value = formatted; event.currentTarget.blur(); }
    }} />;
}

export function TransformInspector({ value, frame, locked, onChange }: {
  value: EditorTransform; frame?: EditorFrame; locked: boolean; onChange: (value: EditorTransform) => void;
}) {
  const pixels = value.units === 'pixels';
  const initial = pixels ? frame && changeUnits(defaultTransform, 'pixels', frame) : defaultTransform;
  const limit = pixels ? 100_000_000 : 10_000;
  function pair(label: string, key: 'center' | 'pivot') {
    return <div className="editor-inspector-row"><span>{label}</span>
      <div className="editor-transform-pair">
        {(['X', 'Y'] as const).map((axis, index) => <label key={axis}>{axis}<Coordinate
          label={label + ' ' + axis} value={value[key][index]} initial={initial?.[key][index]} min={-limit} max={limit} step={pixels ? 1 : .01}
          onChange={number => {
            const point: Point = [...value[key]];
            point[index] = number;
            onChange({ ...value, [key]: point });
          }} /></label>)}
      </div>
    </div>;
  }
  function changeScaleMode() {
    const clamp = (n: number) => Math.min(1000, Math.max(.001, n));
    const root = Math.sqrt(value.aspect);
    onChange({ ...value, sizeAspect: !value.sizeAspect,
      size: clamp(value.sizeAspect ? value.size * root : Math.sqrt(value.size * value.aspect)),
      aspect: clamp(value.sizeAspect ? value.size / root : value.size / value.aspect) });
  }
  return <fieldset disabled={locked} className="editor-inspector nodrag nopan nokey nowheel">
    <label className="editor-inspector-row">Coordinates
      <select aria-label="Coordinates" value={value.units} disabled={!frame}
        {...resetEditorControl(() => { if (frame) onChange(changeUnits(value, defaultTransform.units, frame)); })}
        onChange={event => { if (frame) onChange(changeUnits(value, event.currentTarget.value as EditorTransform['units'], frame)); }}>
        <option value="relative">Relative</option><option value="pixels">Pixels</option>
      </select>
    </label>
    {pair('Center', 'center')}
    {pair('Pivot', 'pivot')}
    <label className="editor-transform-checkbox"><input type="checkbox" checked={value.sizeAspect} onChange={changeScaleMode}
      {...resetEditorControl(() => { if (value.sizeAspect !== defaultTransform.sizeAspect) changeScaleMode(); })} />
      Use Size and Aspect
    </label>
    {([
      [value.sizeAspect ? 'Size' : 'Scale X', 'size', .001, 1000, .01],
      [value.sizeAspect ? 'Aspect' : 'Scale Y', 'aspect', .001, 1000, .01],
      ['Angle (°)', 'angle', -36000, 36000, 1],
    ] as const).map(([label, key, min, max, step]) => <label className="editor-inspector-row" key={key}>{label}
      <Coordinate label={label} value={value[key]} initial={defaultTransform[key]} min={min} max={max} step={step}
        onChange={number => onChange({ ...value, [key]: number })} />
    </label>)}
    <div className="editor-inspector-row"><span>Flip</span><div className="editor-transform-buttons">
      <button type="button" aria-label="Flip horizontally" aria-pressed={value.flipX}
        {...resetEditorControl(() => onChange({ ...value, flipX: defaultTransform.flipX }))}
        onClick={() => onChange({ ...value, flipX: !value.flipX })}><FlipHorizontal2 size={14} /></button>
      <button type="button" aria-label="Flip vertically" aria-pressed={value.flipY}
        {...resetEditorControl(() => onChange({ ...value, flipY: defaultTransform.flipY }))}
        onClick={() => onChange({ ...value, flipY: !value.flipY })}><FlipVertical2 size={14} /></button>
      <button type="button" aria-label="Reset Transform" disabled={pixels && !frame}
        onClick={() => onChange(frame ? changeUnits(defaultTransform, value.units, frame) : defaultTransform)}>
        <RotateCcw size={14} />
      </button>
    </div></div>
  </fieldset>;
}

export function TransformHandle({ value, frame, onChange }: {
  value: EditorTransform; frame: EditorFrame; onChange: (value: EditorTransform) => void;
}) {
  const live = useContext(EditorLivePreview);
  const [draft, setDraft] = useState<Point>();
  const origin = useRef<{ x: number; y: number; pointer: number; box: DOMRect }>(undefined);
  const [x, y] = draft ?? changeUnits(value, 'relative', frame).center;
  return <div className="editor-transform-overlay"
    style={{ '--editor-image-aspect': frame.width / frame.height } as CSSProperties}>
    <button type="button" className="editor-transform-handle nodrag nopan nokey" aria-label="Move Transform center"
      style={{ left: Math.min(1, Math.max(0, x)) * 100 + '%', top: Math.min(1, Math.max(0, y)) * 100 + '%' }}
      {...resetEditorControl(() => {
        setDraft(undefined);
        origin.current = undefined;
        onChange({ ...value, center: changeUnits(defaultTransform, value.units, frame).center });
      })}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        origin.current = { x: event.clientX, y: event.clientY, pointer: event.pointerId,
          box: event.currentTarget.parentElement!.getBoundingClientRect() };
      }}
      onPointerMove={event => {
        const start = origin.current;
        if (start?.pointer !== event.pointerId) return;
        const original = changeUnits(value, 'relative', frame);
        const center: Point = [original.center[0] + (event.clientX - start.x) / start.box.width,
          original.center[1] + (event.clientY - start.y) / start.box.height];
        setDraft(center);
        live(() => onChange(changeUnits({ ...original, center }, value.units, frame)));
      }}
      onPointerUp={event => {
        const start = origin.current;
        if (start?.pointer !== event.pointerId) return;
        origin.current = undefined;
        live();
        const original = changeUnits(value, 'relative', frame);
        const dx = (event.clientX - start.x) / start.box.width;
        const dy = (event.clientY - start.y) / start.box.height;
        if (dx || dy) onChange(changeUnits({ ...original, center: [original.center[0] + dx, original.center[1] + dy] }, value.units, frame));
        setDraft(undefined);
      }}
      onLostPointerCapture={() => {
        if (origin.current) live();
        origin.current = undefined;
        setDraft(undefined);
      }}
      onKeyDown={event => {
        const movement: Record<string, Point> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        const direction = movement[event.key];
        if (!direction) return;
        event.preventDefault();
        const pixelValue = changeUnits(value, 'pixels', frame);
        const step = event.shiftKey ? 10 : 1;
        const center: Point = [pixelValue.center[0] + direction[0] * step, pixelValue.center[1] + direction[1] * step];
        onChange(changeUnits({ ...pixelValue, center }, value.units, frame));
      }}><Crosshair size={17} /></button>
  </div>;
}
