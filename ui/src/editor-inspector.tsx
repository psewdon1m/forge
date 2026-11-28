import { useContext, useId, useState } from 'react';
import { EditorLivePreview, useEditorRangeDraft } from './editor-live-preview';
import { Minus, Plus } from 'lucide-react';
import { EditorColorDialog, colorCss } from './editor-color';
import { defaultFrame } from './editor-graph';
import { resetEditorControl, resetEditorHint, resetEditorNumber, resetEditorRange } from './editor-reset';
import type { EditorBackground, EditorFrame, Rgba } from './project-api';

const black: Rgba = [0, 0, 0, 255];
const white: Rgba = [255, 255, 255, 255];
const gray: Rgba = [128, 128, 128, 255];
export const defaultBackground: EditorBackground = { mode: 'solid', color: black };
const modes = [
  ['solid', 'Solid Color'], ['horizontal', 'Horizontal'], ['vertical', 'Vertical'],
  ['fourCorner', 'Four Corner'], ['gradient', 'Gradient'],
] as const;
const corners = [['topLeft', 'Top left'], ['topRight', 'Top right'],
  ['bottomLeft', 'Bottom left'], ['bottomRight', 'Bottom right']] as const;

function NumberField({ name, value, initial, min = 0, max, onChange }: {
  name: string; value: number; initial: number; min?: number; max: number; onChange: (value: number) => void;
}) {
  const live = useContext(EditorLivePreview);
  return <input type="number" aria-label={name} min={min} max={max} defaultValue={value} key={value}
    {...resetEditorNumber(value, initial, onChange)}
    onChange={event => {
      const next = Math.round(event.currentTarget.valueAsNumber);
      if (next >= min && next <= max) live(() => onChange(next));
    }}
    onBlur={event => {
      const input = event.currentTarget;
      const next = Number.isNaN(input.valueAsNumber) ? value : Math.max(min, Math.min(max, Math.round(input.valueAsNumber)));
      input.value = String(next);
      live();
      if (next !== value) onChange(next);
    }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />;
}

function Channel({ name, value, initial, onChange }: {
  name: string; value: number; initial: number; onChange: (value: number) => void;
}) {
  const range = useEditorRangeDraft(value, onChange);
  return <div className="editor-inspector-row"><span>{name}</span><span className="editor-channel">
    <input type="range" min={0} max={255} value={range.value} aria-label={name + ' slider'}
      {...resetEditorRange(value, initial, onChange, range.clear)}
      onChange={event => range.update(event.currentTarget.valueAsNumber)} onPointerUp={range.commit}
      onPointerCancel={range.clear} onKeyUp={range.commit} onBlur={range.commit} />
    <NumberField name={name} value={value} initial={initial} max={255} onChange={onChange} />
  </span></div>;
}

export function BackgroundInspector({ value, locked, onChange }: {
  value: EditorBackground; locked: boolean; onChange: (value: EditorBackground) => void;
}) {
  const [picker, setPicker] = useState<{ color: Rgba; initial: Rgba; update: (color: Rgba) => void }>();
  const swatch = (label: string, color: Rgba, initial: Rgba, update: (color: Rgba) => void) =>
    <button type="button" className="editor-color-swatch alpha-checker" aria-label={label}
      {...resetEditorControl(() => update(initial))} title={label + ' · ' + resetEditorHint}
      onClick={() => setPicker({ color, initial, update })}><span style={{ background: colorCss(color) }} /></button>;
  const row = (label: string, color: Rgba, initial: Rgba, update: (color: Rgba) => void) =>
    <div className="editor-inspector-row" key={label}><span>{label}</span>{swatch(label, color, initial, update)}</div>;
  function changeMode(mode: EditorBackground['mode']) {
    const start = value.mode === 'solid' ? value.color : value.mode === 'fourCorner' ? value.topLeft :
      value.mode === 'gradient' ? value.stops[0].color : value.start;
    const end = value.mode === 'solid' ? white : value.mode === 'fourCorner' ? value.bottomRight :
      value.mode === 'gradient' ? value.stops.at(-1)!.color : value.end;
    if (mode === 'solid') onChange({ mode, color: start });
    else if (mode === 'fourCorner') onChange({ mode, topLeft: start, topRight: gray, bottomLeft: gray, bottomRight: end });
    else if (mode === 'gradient') onChange({ mode, angle: 0, stops: [{ position: 0, color: start }, { position: 100, color: end }] });
    else onChange({ mode, start, end });
  }
  function updateStop(index: number, changes: { position?: number; color?: Rgba }) {
    if (value.mode !== 'gradient') return;
    const stops = value.stops.map((stop, at) => at === index ? { ...stop, ...changes } : stop);
    onChange({ ...value, stops: stops.sort((a, b) => a.position - b.position) });
  }
  function addStop() {
    if (value.mode !== 'gradient' || value.stops.length === 12) return;
    let left = value.stops[0], right = value.stops[1];
    for (let i = 2; i < value.stops.length; i++) {
      if (value.stops[i].position - value.stops[i - 1].position > right.position - left.position) {
        left = value.stops[i - 1];
        right = value.stops[i];
      }
    }
    const midpoint = Math.round((left.position + right.position) / 2);
    const color = left.color.map((channel, index) => Math.round((channel + right.color[index]) / 2)) as Rgba;
    onChange({ ...value, stops: [...value.stops, { position: midpoint, color }].sort((a, b) => a.position - b.position) });
  }
  return <fieldset disabled={locked} className="editor-inspector nodrag nopan nokey nowheel">
    <label className="editor-inspector-row">Type<select aria-label="Type" value={value.mode}
      {...resetEditorControl(() => { if (value.mode !== defaultBackground.mode) changeMode(defaultBackground.mode); })} onChange={event =>
      changeMode(event.currentTarget.value as EditorBackground['mode'])}>
      {modes.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    {value.mode === 'solid' && <>
      {row('Color', value.color, black, color => onChange({ ...value, color }))}
      {['Red', 'Green', 'Blue', 'Alpha'].map((name, index) => <Channel key={name}
        name={name} value={value.color[index]} initial={black[index]} onChange={channel => {
          const color = [...value.color] as Rgba;
          color[index] = channel;
          onChange({ ...value, color });
        }} />)}
    </>}
    {(value.mode === 'horizontal' || value.mode === 'vertical') && <>
      {row(value.mode === 'horizontal' ? 'Left' : 'Top', value.start, black, start => onChange({ ...value, start }))}
      {row(value.mode === 'horizontal' ? 'Right' : 'Bottom', value.end, white, end => onChange({ ...value, end }))}
    </>}
    {value.mode === 'fourCorner' && corners.map(([key, label], index) =>
      row(label, value[key], [black, gray, gray, white][index], color => onChange({ ...value, [key]: color })))}
    {value.mode === 'gradient' && <>
      <label className="editor-inspector-row">Angle (°)<NumberField name="Angle" value={value.angle} initial={0} max={359}
        onChange={angle => onChange({ ...value, angle })} /></label>
      {value.stops.map((stop, index) => {
        const fraction = index / (value.stops.length - 1);
        const shade = Math.round(fraction * 255);
        return <div className="editor-gradient-stop" key={index}>
        {swatch('Stop ' + (index + 1) + ' color', stop.color, [shade, shade, shade, 255], color => updateStop(index, { color }))}
        <NumberField name={'Stop ' + (index + 1) + ' position (%)'} value={stop.position} initial={Math.round(fraction * 100)} max={100}
          onChange={position => updateStop(index, { position })} />
        <span aria-hidden>%</span>
        <button type="button" disabled={value.stops.length <= 2} aria-label={'Remove stop ' + (index + 1)}
          onClick={() => onChange({ ...value, stops: value.stops.filter((_, at) => at !== index) })}><Minus size={13} /></button>
      </div>;
      })}
      <button type="button" disabled={value.stops.length >= 12} onClick={addStop}><Plus size={13} /> Add stop</button>
    </>}
    {picker && <EditorColorDialog initial={picker.color} resetColor={picker.initial} onPreview={picker.update}
      onClose={() => setPicker(undefined)} onApply={color => {
      picker.update(color);
      setPicker(undefined);
    }} />}
  </fieldset>;
}

const presets = [
  ['HD', 1280, 720], ['Full HD', defaultFrame.width, defaultFrame.height], ['QHD', 2560, 1440],
  ['UHD 4K', 3840, 2160], ['DCI 4K', 4096, 2160], ['Vertical', 1080, 1920],
  ['Square', 1080, 1080], ['Classic', 1440, 1080], ['Cinema', 2520, 1080],
] as const;
const ratios = [['1:1', 1], ['4:3', 4 / 3], ['3:2', 3 / 2], ['16:9', 16 / 9],
  ['256:135', 4096 / 2160], ['21:9', 21 / 9], ['4:5', 4 / 5], ['9:16', 9 / 16]] as const;
const maxEdge = 8192;
const maxPixels = 16_777_216;
const frameArea = ({ width, height }: EditorFrame) => width * height;
function divisor(a: number, b: number): number { return b ? divisor(b, a % b) : a; }

export function FrameInspector({ value, locked, onChange }: {
  value: EditorFrame; locked: boolean; onChange: (value: EditorFrame) => void;
}) {
  const gcd = divisor(value.width, value.height);
  const list = useId();
  const preset = presets.find(([, width, height]) => value.width === width && value.height === height);
  const aspect = ratios.find(([, target]) => Math.abs(value.width - target * value.height) <= Math.max(1, target) / 2);
  const ratio = aspect?.[1] ?? value.width / value.height;
  const aspectRatio = aspect?.[0] ?? (value.width / gcd + ':' + value.height / gcd);
  function update(width: number, height: number) {
    const scale = Math.min(1, maxEdge / Math.max(width, height), Math.sqrt(maxPixels / (width * height)));
    const scaled = {
      width: Math.max(1, scale === 1 ? Math.round(width) : Math.floor(width * scale)),
      height: Math.max(1, scale === 1 ? Math.round(height) : Math.floor(height * scale)),
    };
    if (frameArea(scaled) <= maxPixels && (scaled.width !== value.width || scaled.height !== value.height)) onChange(scaled);
  }
  return <fieldset disabled={locked} className="editor-inspector nodrag nopan nokey nowheel">
    <label className="editor-inspector-row">Preset<select aria-label="Preset" value={preset?.[0] ?? ''}
      {...resetEditorControl(() => update(defaultFrame.width, defaultFrame.height))} onChange={event => {
      const chosen = presets.find(([name]) => name === event.currentTarget.value);
      if (chosen) update(chosen[1], chosen[2]);
    }}>
      <option value="" disabled>Custom</option>
      {presets.map(([name, width, height]) => <option key={name} value={name}>{name} ({width} × {height})</option>)}
    </select></label>
    <label className="editor-inspector-row">Aspect<input aria-label="Aspect ratio" list={list} key={aspectRatio}
      {...resetEditorControl<HTMLInputElement>(field => {
        field.value = aspectRatio;
        update(value.height * (defaultFrame.width / defaultFrame.height), value.height);
      })}
      defaultValue={aspectRatio} onBlur={event => {
        const field = event.currentTarget;
        const match = /^([1-9][0-9]{0,3})\s*:\s*([1-9][0-9]{0,3})$/.exec(field.value.trim());
        const next = match && Number(match[1]) / Number(match[2]);
        if (next && field.value !== aspectRatio) update(value.height * next, value.height);
        field.value = aspectRatio;
      }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
      <datalist id={list}>{ratios.map(([name]) => <option key={name} value={name} />)}</datalist>
    </label>
    <label className="editor-inspector-row">Width (px)<NumberField name="Width" value={value.width} initial={defaultFrame.width} min={1}
      max={Math.floor(Math.min(maxEdge, maxEdge * ratio, Math.sqrt(maxPixels * ratio)))}
      onChange={width => update(width, width / ratio)} /></label>
    <label className="editor-inspector-row">Height (px)<NumberField name="Height" value={value.height} initial={defaultFrame.height} min={1}
      max={Math.floor(Math.min(maxEdge, maxEdge / ratio, Math.sqrt(maxPixels / ratio)))}
      onChange={height => update(height * ratio, height)} /></label>
  </fieldset>;
}
