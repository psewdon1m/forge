import { useContext, useState, type CSSProperties } from 'react';
import { EditorAmount, EditorNumberField } from './editor-amount';
import { EditorLivePreview } from './editor-live-preview';
import { EditorRgbaChannels } from './editor-rgba-channels';
import { resetEditorControl, resetEditorRange } from './editor-reset';
import type { EditorContrast } from './project-api';

export const defaultContrast: EditorContrast = {
  channels: [true, true, true, false],
  gain: 1, lift: 0, gamma: 1, contrast: 0, brightness: 0, saturation: 1,
  low: 0, high: 1, direction: 'forward', clipBlack: false, clipWhite: false, preDivide: false,
};
const endpoints = ['low', 'high'] as const;
const limits = [
  ['Gain', 'gain', 0, 4, .01, 4], ['Lift', 'lift', -1, 1, -1, .99],
  ['Gamma', 'gamma', .1, 4, .1, 4], ['Contrast', 'contrast', -3, 3, -3, 3],
  ['Brightness', 'brightness', -1, 1, -1, 1], ['Saturation', 'saturation', 0, 3, .01, 3],
] as const;
const flags = [
  ['Clip black', 'clipBlack'], ['Clip white', 'clipWhite'], ['Pre-Divide / Post-Multiply', 'preDivide'],
] as const;
const round = (x: number) => Number(x.toFixed(3));
const step = .001;
type Endpoint = typeof endpoints[number];

function ContrastRange({ value, onChange }: {
  value: EditorContrast; onChange: (key: Endpoint, value: number) => void;
}) {
  const live = useContext(EditorLivePreview);
  const [draft, setDraft] = useState<{ key: Endpoint; value: number }>();
  const preview = draft ? { ...value, [draft.key]: draft.value } : value;
  function bounds(key: Endpoint) {
    return key === 'low' ? [0, round(value.high - step)] : [round(value.low + step), 1];
  }
  function save(key: Endpoint) {
    if (draft?.key !== key) return;
    live();
    if (draft.value !== value[key]) onChange(key, draft.value);
    setDraft(undefined);
  }
  return <div className="contrast-range" role="group" aria-label="Input range">
    <div className="contrast-range-track" style={{
      '--range-low': preview.low * 100 + '%', '--range-high': preview.high * 100 + '%',
    } as CSSProperties}>
      {endpoints.map(key => <input key={key} type="range" min={0} max={1} step={step} value={preview[key]}
        aria-label={key === 'low' ? 'Low slider' : 'High slider'}
        {...resetEditorRange(value[key], defaultContrast[key], next => onChange(key, next), () => { setDraft(undefined); live(); })}
        onChange={event => {
          const [min, max] = bounds(key);
          const next = Math.min(max, Math.max(min, event.currentTarget.valueAsNumber));
          setDraft({ key, value: next });
          live(() => onChange(key, next));
        }}
        onPointerUp={() => save(key)} onKeyUp={() => save(key)} onBlur={() => save(key)}
        onPointerCancel={() => { setDraft(undefined); live(); }} />)}
    </div>
    <div className="contrast-range-values">
      {endpoints.map(key => {
        const [min, max] = bounds(key);
        const label = key === 'low' ? 'Low' : 'High';
        return <label key={key}>{label}<EditorNumberField label={label} value={value[key]} initial={defaultContrast[key]}
          min={min} max={max} step={step} onChange={next => onChange(key, next)} /></label>;
      })}
    </div>
  </div>;
}

export function ContrastInspector({ value, locked, onChange }: {
  value: EditorContrast; locked: boolean; onChange: (next: EditorContrast) => void;
}) {
  const reverse = value.direction === 'reverse';
  const canReverse = value.gain >= .01 && value.lift <= .99 && value.saturation >= .01;
  return <fieldset disabled={locked} className="editor-inspector editor-contrast-inspector nodrag nopan nokey nowheel">
    <EditorRgbaChannels label="Contrast channels" value={value.channels} initial={defaultContrast.channels}
      onChange={channels => onChange({ ...value, channels })} />
    {limits.map(([label, key, min, max, reverseMin, reverseMax]) => <EditorAmount key={key} label={label}
      value={value[key]} initial={defaultContrast[key]} min={reverse ? reverseMin : min} max={reverse ? reverseMax : max}
      onChange={next => onChange({ ...value, [key]: next })} />)}
    <ContrastRange value={value} onChange={(key, next) => onChange({ ...value, [key]: next })} />
    <div className="editor-inspector-row"><span>Direction</span>
      <div className="contrast-directions" role="group" aria-label="Direction">
        <button type="button" aria-pressed={!reverse}
          {...resetEditorControl(() => onChange({ ...value, direction: 'forward' }))}
          onClick={() => onChange({ ...value, direction: 'forward' })}>Forward</button>
        <button type="button" aria-pressed={reverse} disabled={!canReverse}
          {...resetEditorControl(() => onChange({ ...value, direction: 'forward' }))}
          title={canReverse ? 'Ctrl + click to reset' : 'Reverse requires positive Gain and Saturation and Lift below 1.'}
          onClick={() => onChange({ ...value, direction: 'reverse' })}>Reverse</button>
      </div>
    </div>
    <div className="contrast-flags">
      {flags.map(([label, key]) => <label key={key}>
        <input type="checkbox" aria-label={label} checked={value[key]}
          {...resetEditorControl(() => onChange({ ...value, [key]: false }))}
          onChange={event => onChange({ ...value, [key]: event.currentTarget.checked })} />
        {label}
      </label>)}
    </div>
  </fieldset>;
}
