import type { EditorGradeSettings, EditorProcessingControls, EditorRawDevelop, PipelineSourceInfo } from './project-api';
import { EditorAmount } from './editor-amount';
import { resetEditorControl } from './editor-reset';

export const defaultGradeSettings: EditorGradeSettings = {
  gain: 1, lift: 0, gamma: 1, contrast: 1, brightness: 0, inputLow: 0, inputHigh: 1, outputLow: 0, outputHigh: 1,
  hue: 0, saturation: 1, tint: 0, suppression: [1, 1, 1, 1, 1, 1], histogram: 'keep',
};
export const defaultProcessingControls: EditorProcessingControls = {
  channels: [true, true, true], range: 'master', clipBlack: false, clipWhite: false, reverse: false, alpha: 'preserve',
};
export const defaultRawDevelop: EditorRawDevelop = { balance: 'asShot', exposure: 0 };
export const gradeKinds = ['tonalAdjustment', 'chromaticAdjustment', 'statisticalAdjustment'] as const;
export type GradeKind = typeof gradeKinds[number];

function Option<T extends string>({ label, value, initial, choices, onChange }: {
  label: string; value: T; initial: T; choices: [T, string][]; onChange: (value: T) => void;
}) {
  return <label>{label}<select value={value} {...resetEditorControl(() => onChange(initial))}
    onChange={event => onChange(event.currentTarget.value as T)}>
    {choices.map(([key, name]) => <option value={key} key={key}>{name}</option>)}
  </select></label>;
}

type Adjustment = Exclude<keyof EditorGradeSettings, 'histogram' | 'suppression'>;
const tone: [Adjustment, string, number, number][] = [
  ['gain', 'Gain', .001, 8], ['lift', 'Lift', -2, 2], ['gamma', 'Gamma', .05, 8],
  ['contrast', 'Contrast', .001, 8], ['brightness', 'Brightness', -2, 2],
  ['inputLow', 'Input black', -4, 4], ['inputHigh', 'Input white', -4, 4],
  ['outputLow', 'Output black', -4, 4], ['outputHigh', 'Output white', -4, 4],
];
const chroma: [Adjustment, string, number, number][] = [
  ['hue', 'Hue shift', -180, 180], ['saturation', 'Saturation', 0, 5], ['tint', 'Tint', -1, 1],
];

export function GradeInspector({ kind, value, locked, onChange }: {
  kind: GradeKind; value: EditorGradeSettings; locked: boolean; onChange: (value: EditorGradeSettings) => void;
}) {
  return <fieldset className="editor-inspector pipeline-inspector nodrag nopan nokey nowheel" disabled={locked}>
    {kind === 'statisticalAdjustment' ? <Option label="Histogram" initial="keep" value={value.histogram}
      choices={ [['keep', 'Keep'], ['equalize', 'Equalize'], ['match', 'Match reference']] }
      onChange={histogram => onChange({ ...value, histogram })} /> :
      (kind === 'tonalAdjustment' ? tone : chroma).map(([id, label, min, max]) => {
        const limit = id === 'inputHigh' ? [Math.max(min, value.inputLow + .001), max]
          : id === 'outputHigh' ? [Math.max(min, value.outputLow + .001), max]
          : id === 'inputLow' ? [min, Math.min(max, value.inputHigh - .001)]
          : id === 'outputLow' ? [min, Math.min(max, value.outputHigh - .001)] : [min, max];
        return <EditorAmount key={id} label={label} value={value[id]} initial={defaultGradeSettings[id]}
          min={limit[0]} max={limit[1]} step={id === 'hue' ? 1 : .01}
          onChange={number => {
            const low = id === 'inputHigh' ? 'inputLow' : id === 'outputHigh' ? 'outputLow' : undefined;
            const high = id === 'inputLow' ? 'inputHigh' : id === 'outputLow' ? 'outputHigh' : undefined;
            const next = { ...value, [id]: number };
            if (low && number - next[low] < .001) next[low] = defaultGradeSettings[low];
            if (high && next[high] - number < .001) next[high] = defaultGradeSettings[high];
            onChange(next);
          }} />;
      })}
    {kind === 'chromaticAdjustment' && <details><summary>Color suppression</summary>
      {['Red', 'Yellow', 'Green', 'Cyan', 'Blue', 'Magenta'].map((name, index) => <EditorAmount key={name}
        label={name} min={0} max={1} step={.01} initial={1} value={value.suppression[index]}
        onChange={amount => onChange({ ...value, suppression: value.suppression.map((previous, i) => i === index ? amount : previous) })} />)}
    </details>}
  </fieldset>;
}

export function ProcessingInspector({ value, locked, onChange }: {
  value: EditorProcessingControls; locked: boolean; onChange: (value: EditorProcessingControls) => void;
}) {
  return <fieldset className="editor-inspector pipeline-inspector nodrag nopan nokey nowheel" disabled={locked}>
    <div className="pipeline-rgb" role="group" aria-label="Processing channels">
      {['Red', 'Green', 'Blue'].map((channel, index) => <label key={channel}><input type="checkbox" checked={value.channels[index]}
        {...resetEditorControl(() => onChange({ ...value, channels: value.channels.map((item, i) => i === index || item) }))}
        onChange={event => {
          const checked = event.currentTarget.checked;
          onChange({ ...value, channels: value.channels.map((item, i) => i === index ? checked : item) });
        }} />{channel}</label>)}
    </div>
    <Option label="Tonal range" value={value.range} initial="master"
      choices={ [['master', 'Master'], ['shadows', 'Shadows'], ['midtones', 'Midtones'], ['highlights', 'Highlights']] }
      onChange={range => onChange({ ...value, range })} />
    <Option label="Direction" value={value.reverse ? 'reverse' : 'forward'} initial="forward"
      choices={ [['forward', 'Forward'], ['reverse', 'Reverse']] } onChange={direction => onChange({ ...value, reverse: direction === 'reverse' })} />
    <Option label="Alpha" value={value.alpha} initial="preserve"
      choices={ [['preserve', 'Preserve'], ['grade', 'Grade with tonal controls'], ['unpremultiply', 'Unpremultiply / premultiply']] }
      onChange={alpha => onChange({ ...value, alpha })} />
    {(['clipBlack', 'clipWhite'] as const).map((key, index) => <label className="pipeline-check" key={key}><input type="checkbox" checked={value[key]}
      {...resetEditorControl(() => onChange({ ...value, [key]: false }))}
      onChange={event => onChange({ ...value, [key]: event.currentTarget.checked })} />{index ? 'Clip white' : 'Clip black'}</label>)}
  </fieldset>;
}

export function RawInspector({ value, profile, locked, onChange }: {
  value: EditorRawDevelop; profile?: PipelineSourceInfo['raw']; locked: boolean; onChange: (value: EditorRawDevelop) => void;
}) {
  return <fieldset className="editor-inspector pipeline-inspector nodrag nopan nokey nowheel" disabled={locked}>
    {profile ? <div className="pipeline-profile"><strong>{profile.camera || 'Unknown camera'}</strong>
      <span>{profile.profile === 'None' ? 'Uncalibrated camera RGB' : profile.profile.replace(/([a-z])([A-Z])/g, '$1 $2')}</span>
      <span>{profile.width} × {profile.height} · {profile.profile === 'None' ? 'Float32' : 'Linear sRGB Float32'}</span>
      {!profile.whiteBalance && <span>As-shot white balance unavailable</span>}</div> : <p>Connect a camera RAW source.</p>}
    <EditorAmount label="Exposure (EV)" value={value.exposure} initial={0} min={-8} max={8} step={.1}
      onChange={exposure => onChange({ ...value, exposure })} />
    <Option label="White balance" value={value.balance} initial="asShot"
      choices={ [['asShot', 'As shot'], ['auto', 'Automatic'], ['daylight', 'Daylight']] }
      onChange={balance => onChange({ ...value, balance })} />
  </fieldset>;
}
