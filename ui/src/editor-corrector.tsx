import { useContext, useEffect, useState, type CSSProperties, type PointerEvent } from 'react';
import type { EditorCorrector, EditorCorrectorScopes, EditorGrade, EditorHistogramMode, EditorLevels, EditorTone } from './project-api';
import { resetEditorControl } from './editor-reset';
import { EditorAmount as Amount, EditorNumberField as NumberField } from './editor-amount';
import { EditorLivePreview } from './editor-live-preview';

const defaultTone: EditorTone = { contrast: 1, gain: 1, lift: 0, gamma: 1, brightness: 0 };
const defaultLevels: EditorLevels = { inputLow: 0, inputMid: 1, inputHigh: 1, outputLow: 0, outputHigh: 1 };
const defaultGrade: EditorGrade = {
  hue: 0, saturation: 1, tint: 0, strength: 0, tintMode: 'better',
  tone: Array(4).fill(defaultTone), levels: Array(4).fill(defaultLevels),
  suppression: Array(6).fill(1), suppressionAngle: 0,
};
export const defaultCorrector: EditorCorrector = { ranges: Array(4).fill(defaultGrade), histogram: Array(4).fill('keep') };
const panels = ['Colors', 'Levels', 'Histogram', 'Suppress'] as const;
const ranges = ['Master', 'Shadows', 'Midtones', 'Highlights'];
const channels = ['RGB', 'Red', 'Green', 'Blue'];
const hueNames = ['Red', 'Yellow', 'Green', 'Cyan', 'Blue', 'Magenta'];
const toneFields = [
  ['Contrast', 'contrast', 0, 4], ['Gain', 'gain', 0, 4], ['Lift', 'lift', -1, 1],
  ['Gamma', 'gamma', .1, 4], ['Brightness', 'brightness', -1, 1],
] as const;
const histogramModes = ['keep', 'equalize', 'match'] as const;
const withValue = <T,>(values: T[], index: number, value: T) => values.map((entry, i) => i === index ? value : entry);
const clamp = (x: number, min = 0, max = 1) => Math.min(Math.max(x, min), max);
const round = (x: number) => Number(x.toFixed(3));

function Segments<T extends string>({ label, options, value, initial, onChange }: {
  label: string; options: readonly T[]; value: T; initial: T; onChange: (value: T) => void;
}) {
  return <div role="group" aria-label={label} className="corrector-segments">
    {options.map(option => <button key={option} type="button" aria-pressed={option === value}
      {...resetEditorControl(() => onChange(initial))}
      onClick={() => onChange(option)}>{option[0].toUpperCase() + option.slice(1)}</button>)}
  </div>;
}

function relativePoint(event: PointerEvent, element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  return [
    (event.clientX - rect.left) / rect.width * 2 - 1,
    (event.clientY - rect.top) / rect.height * 2 - 1,
  ] as const;
}

const angle = (x: number, y: number) => (Math.atan2(-y, x) * 180 / Math.PI + 360) % 360;
function marker(radius: number, degrees: number) {
  const rad = degrees * Math.PI / 180;
  return { left: (50 + Math.cos(rad) * radius * 50) + '%', top: (50 - Math.sin(rad) * radius * 50) + '%' };
}

type WheelDraft = Partial<Pick<EditorGrade, 'hue' | 'saturation' | 'tint' | 'strength' | 'suppression'>>;
type WheelGesture = { kind: 'hue'; angle: number } | { kind: 'tint' } | { kind: 'suppress'; index: number };

function ColorWheel({ grade, suppress, onChange }: { grade: EditorGrade; suppress: boolean; onChange: (value: WheelDraft) => void }) {
  const live = useContext(EditorLivePreview);
  const [gesture, setGesture] = useState<WheelGesture>();
  const [draft, setDraft] = useState<WheelDraft>({});
  const preview = { ...grade, ...draft };
  function next(event: PointerEvent<HTMLDivElement>, action: WheelGesture): WheelDraft {
    const [x, y] = relativePoint(event, event.currentTarget);
    if (action.kind === 'suppress') {
      const rad = (action.index * 60 + grade.suppressionAngle) * Math.PI / 180;
      const radius = clamp((x * Math.cos(rad) - y * Math.sin(rad)) / .83);
      return { suppression: withValue(grade.suppression, action.index, round(radius)) };
    }
    if (action.kind === 'tint') return { tint: round(angle(x, y)), strength: round(clamp(Math.hypot(x, y) / .74)) };
    const degrees = grade.hue + angle(x, y) - action.angle;
    return { hue: round(((degrees + 540) % 360) - 180) };
  }
  function begin(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || event.ctrlKey) return;
    const [x, y] = relativePoint(event, event.currentTarget);
    const radius = Math.hypot(x, y);
    if (radius > 1.08) return;
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-sector]');
    if (suppress && !target) return;
    const action: WheelGesture = suppress ? { kind: 'suppress', index: Number(target!.dataset.sector) }
      : radius > .77 ? { kind: 'hue', angle: angle(x, y) } : { kind: 'tint' };
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setGesture(action);
    const update = next(event, action);
    setDraft(update);
    live(() => onChange(update));
  }
  return <div className="corrector-wheel" role="group" aria-label={suppress ? 'Suppression wheel' : 'Color wheel'}
    onPointerDown={begin}
    onPointerMove={event => {
      if (!gesture || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const update = next(event, gesture);
      setDraft(update);
      live(() => onChange(update));
    }}
    onPointerUp={event => {
      if (!gesture) return;
      const end = next(event, gesture);
      setGesture(undefined);
      setDraft({});
      onChange(end);
    }} onPointerCancel={() => { setGesture(undefined); setDraft({}); live(); }}>
    <div className="corrector-wheel-ring" style={{ rotate: -preview.hue + 'deg' }}
      {...resetEditorControl(suppress ? undefined : () => onChange({ hue: 0, saturation: 1 }))} />
    <div className="corrector-wheel-center"
      {...resetEditorControl(suppress ? undefined : () => onChange({ tint: 0, strength: 0 }))} />
    {suppress && hueNames.map((name, index) => <span key={name} className="corrector-wheel-spoke"
      style={{ rotate: -(index * 60 + grade.suppressionAngle) + 'deg' }} />)}
    {!suppress && <span className="corrector-wheel-marker" style={marker(preview.strength * .74, preview.tint)} />}
    {suppress && hueNames.map((name, index) => <button key={name} type="button"
      className="corrector-wheel-marker" data-sector={index} aria-label={name + ' suppression handle'}
      style={{ ...marker(Math.max(.14, preview.suppression[index] * .83), index * 60 + grade.suppressionAngle),
        '--marker-color': 'hsl(' + (index * 60 + grade.suppressionAngle) + ' 80% 58%)' } as CSSProperties}
      {...resetEditorControl(() => onChange({ suppression: withValue(grade.suppression, index, 1) }))}
      onKeyDown={event => {
        const change = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? .05 :
          event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -.05 : 0;
        if (!change) return;
        event.preventDefault();
        onChange({ suppression: withValue(grade.suppression, index, round(clamp(grade.suppression[index] + change))) });
      }} />)}
  </div>;
}

const scopeKeys = ['input', 'reference', 'output', 'curve'] as const;
const scopeNames = { input: 'Input', reference: 'Reference', output: 'Output', curve: 'Curve' };
type ScopeKey = typeof scopeKeys[number];
const defaultTraces = { input: true, reference: true, output: true, curve: false };

function ScopeChart({ scopes, channel, traces, onTrace }: {
  scopes?: EditorCorrectorScopes; channel: number; traces: typeof defaultTraces; onTrace: (key: ScopeKey, shown: boolean) => void;
}) {
  const densities = scopeKeys.slice(0, 3).map(key => {
    const values = scopes?.[key]?.[channel] ?? [];
    const total = values.reduce((sum, count) => sum + count, 0);
    return values.map(count => total > 0 ? count / total : 0);
  });
  const max = Math.max(.001, ...densities.flat());
  return <>
    <div role="group" aria-label="Histogram traces" className="corrector-segments">
      {scopeKeys.map(key => <button key={key} type="button" data-trace={key} aria-pressed={traces[key]}
        {...resetEditorControl(() => onTrace(key, defaultTraces[key]))} onClick={() => onTrace(key, !traces[key])}>{scopeNames[key]}</button>)}
    </div>
    <svg className="corrector-scope" viewBox="0 0 255 105" preserveAspectRatio="none" role="img"
      aria-label={'Histogram ' + channels[channel]}>
      {[0, 1, 2, 3, 4].map(index => <line key={index} x1={index * 63.75} x2={index * 63.75} y1={0} y2={105} />)}
      {scopeKeys.map((key, index) => traces[key] && (key === 'curve' ? scopes?.curve[channel] : densities[index])?.length
        ? <polyline key={key} data-trace={key} points={key === 'curve'
          ? scopes!.curve[channel].map((y, x) => x + ',' + (104 - y * 103 / 255)).join(' ')
          : densities[index].map((y, x) => x + ',' + (104 - Math.sqrt(y / max) * 103)).join(' ')} /> : null)}
    </svg>
  </>;
}

type LevelKey = keyof EditorLevels;
const levelLabels: Record<LevelKey, string> = {
  inputLow: 'Input black', inputMid: 'Input gamma', inputHigh: 'Input white', outputLow: 'Output black', outputHigh: 'Output white',
};
function levelLimits(levels: EditorLevels, key: LevelKey): [number, number] {
  switch (key) {
    case 'inputLow': return [0, Math.max(0, round(levels.inputHigh - .001))];
    case 'inputHigh': return [Math.min(1, round(levels.inputLow + .001)), 1];
    case 'inputMid': return [.1, 4];
    case 'outputLow': return [0, levels.outputHigh];
    case 'outputHigh': return [levels.outputLow, 1];
  }
}

function LevelsTrack({ levels, output, onChange }: { levels: EditorLevels; output?: boolean; onChange: (key: LevelKey, value: number) => void }) {
  const live = useContext(EditorLivePreview);
  const keys: LevelKey[] = output ? ['outputLow', 'outputHigh'] : ['inputLow', 'inputMid', 'inputHigh'];
  const [draft, setDraft] = useState<{ key: LevelKey; next: number }>();
  const preview = draft ? { ...levels, [draft.key]: draft.next } : levels;
  const position = (key: LevelKey) => key === 'inputMid'
    ? preview.inputLow + (preview.inputHigh - preview.inputLow) * .5 ** preview.inputMid : preview[key];
  function at(key: LevelKey, normalized: number) {
    const value = key === 'inputMid'
      ? Math.log2(clamp((normalized - levels.inputLow) / (levels.inputHigh - levels.inputLow), .01, .999)) / -1 : normalized;
    return clamp(round(value), ...levelLimits(levels, key));
  }
  function point(event: PointerEvent<HTMLButtonElement>, key: LevelKey) {
    const rect = event.currentTarget.parentElement!.getBoundingClientRect();
    return at(key, (event.clientX - rect.left) / rect.width);
  }
  return <div className="corrector-level-row" data-output={output || undefined}>
    <div className="corrector-level-track">
      {keys.map(key => <button type="button" key={key} style={{ left: position(key) * 100 + '%' }}
        aria-label={levelLabels[key] + ' handle'} {...resetEditorControl(() => onChange(key, defaultLevels[key]))}
        onPointerDown={event => {
          if (event.ctrlKey || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const next = point(event, key);
          setDraft({ key, next });
          live(() => onChange(key, next));
        }}
        onPointerUp={() => { live(); if (draft?.key === key) onChange(key, draft.next); setDraft(undefined); }}
        onPointerCancel={() => { setDraft(undefined); live(); }}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          onChange(key, at(key, position(key) + (event.key === 'ArrowLeft' ? -.01 : .01)));
        }} />)}
    </div>
    <div className="corrector-values">
      {keys.map(key => {
        const [min, max] = levelLimits(levels, key);
        return <label key={key}>{levelLabels[key]}<NumberField label={levelLabels[key]} value={levels[key]}
          initial={defaultLevels[key]} min={min} max={max} step={.001} onChange={value => onChange(key, value)} /></label>;
      })}
    </div>
  </div>;
}

export function CorrectorInspector({ value, projectId, targetId, correctorId, revision, locked, onChange }: {
  value: EditorCorrector; projectId: string; targetId?: string; correctorId: string; revision: string;
  locked: boolean; onChange: (next: EditorCorrector) => void;
}) {
  const [panel, setPanel] = useState<(typeof panels)[number]>('Colors');
  const [range, setRange] = useState(0);
  const [channel, setChannel] = useState(0);
  const [traces, setTraces] = useState(defaultTraces);
  const [scopeReply, setScopeReply] = useState<{ revision: string; scopes?: EditorCorrectorScopes; error?: string }>();
  const wantsScopes = panel === 'Levels' || panel === 'Histogram';
  useEffect(() => {
    if (!wantsScopes || !targetId) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void window.forge?.project.editorCorrectorScopes({ projectId, targetId, correctorId }).then(reply => {
        if (!live) return;
        setScopeReply(reply.ok ? { revision, scopes: reply.value ?? undefined } : { revision, error: reply.error.message });
      }).catch(() => { if (live) setScopeReply({ revision, error: 'Could not read the histogram.' }); });
    }, 120);
    return () => { live = false; window.clearTimeout(timer); };
  }, [wantsScopes, targetId, projectId, correctorId, revision]);
  const grade = value.ranges[range];
  const tone = grade.tone[channel];
  const levels = grade.levels[channel];
  const scope = scopeReply?.revision === revision ? scopeReply : undefined;
  const updateGrade = (patch: Partial<EditorGrade>) => onChange({ ...value, ranges: withValue(value.ranges, range, { ...grade, ...patch }) });
  const resetGrades = (patch: Partial<EditorGrade>) => onChange({ ...value, ranges: value.ranges.map(entry => ({ ...entry, ...patch })) });
  const updateLevel = (key: LevelKey, next: number) => updateGrade({ levels: withValue(grade.levels, channel, { ...levels, [key]: next }) });
  const channelControls = <Segments label="Channel" options={channels} value={channels[channel]} initial="RGB" onChange={selected => setChannel(channels.indexOf(selected))} />;
  return <fieldset disabled={locked} className="editor-inspector editor-corrector-inspector nodrag nopan nokey nowheel">
    <Segments label="Corrector mode" options={panels} value={panel} initial="Colors" onChange={setPanel} />
    {panel !== 'Histogram' && <label className="editor-inspector-row">Range
      <select aria-label="Range" value={range} {...resetEditorControl(() => setRange(0))}
        onChange={event => setRange(Number(event.currentTarget.value))}>
        {ranges.map((name, index) => <option key={name} value={index}>{name}</option>)}
      </select>
    </label>}
    {panel === 'Colors' && <>
      <ColorWheel key={range} grade={grade} suppress={false} onChange={updateGrade} />
      <div className="corrector-values">
        {([['Tint', 'tint', 0, 360, 1], ['Strength', 'strength', 0, 1, .01]] as const).map(([label, key, min, max, step]) =>
          <label key={key}>{label}<NumberField label={label} value={grade[key]} initial={defaultGrade[key]}
            min={min} max={max} step={step} onChange={next => updateGrade({ [key]: next })} /></label>)}
      </div>
      <div className="editor-inspector-row"><span>Tint mode</span>
        <Segments label="Tint mode" options={['fast', 'full', 'better']} value={grade.tintMode} initial="better" onChange={tintMode => updateGrade({ tintMode })} />
      </div>
      <Amount label="Hue" value={grade.hue} initial={0} min={-180} max={180} step={1} onChange={hue => updateGrade({ hue })} />
      <Amount label="Saturation" value={grade.saturation} initial={1} min={0} max={3} onChange={saturation => updateGrade({ saturation })} />
      {channelControls}
      {toneFields.map(([label, key, min, max]) => <Amount key={key} label={label} value={tone[key]} initial={defaultTone[key]}
        min={min} max={max} onChange={next => updateGrade({ tone: withValue(grade.tone, channel, { ...tone, [key]: next }) })} />)}
      <button type="button" onClick={() => resetGrades({ hue: 0, saturation: 1, tint: 0, strength: 0, tintMode: 'better', tone: defaultGrade.tone })}>
        Reset all colors
      </button>
    </>}
    {wantsScopes && <>
      {channelControls}
      <ScopeChart scopes={scope?.scopes} channel={channel} traces={traces}
        onTrace={(key, shown) => setTraces(current => ({ ...current, [key]: shown }))} />
      {scope && !scope.scopes && <span role="status">{scope.error ?? 'Connect Image in to see the histogram.'}</span>}
    </>}
    {panel === 'Levels' && <>
      <LevelsTrack key={'input-' + range + '-' + channel} levels={levels} onChange={updateLevel} />
      <LevelsTrack key={'output-' + range + '-' + channel} levels={levels} output onChange={updateLevel} />
      <button type="button" onClick={() => resetGrades({ levels: defaultGrade.levels })}>Reset all levels</button>
    </>}
    {panel === 'Histogram' && <>
      <Segments<EditorHistogramMode> label="Histogram type" options={histogramModes} value={value.histogram[channel]} initial="keep"
        onChange={mode => onChange({ ...value, histogram: withValue(value.histogram, channel, mode) })} />
      {value.histogram[channel] === 'match' && scope && !scope.scopes?.reference &&
        <span role="status">Connect Reference to match its histogram.</span>}
      <button type="button" onClick={() => onChange({ ...value, histogram: defaultCorrector.histogram })}>Reset histogram</button>
    </>}
    {panel === 'Suppress' && <>
      <ColorWheel key={range} grade={grade} suppress onChange={updateGrade} />
      <div className="corrector-values corrector-suppression">
        {hueNames.map((name, index) => <label key={name} style={{ '--sector-color': 'hsl(' + (index * 60 + grade.suppressionAngle) + ' 70% 43%)' } as CSSProperties}>
          {name}<NumberField label={name + ' suppression'} value={grade.suppression[index]} initial={1} min={0} max={1}
            onChange={next => updateGrade({ suppression: withValue(grade.suppression, index, next) })} /></label>)}
      </div>
      <Amount label="Suppression angle" value={grade.suppressionAngle} initial={0} min={-180} max={180} step={1}
        onChange={suppressionAngle => updateGrade({ suppressionAngle })} />
      <button type="button" onClick={() => resetGrades({ suppression: defaultGrade.suppression, suppressionAngle: 0 })}>Reset all suppression</button>
    </>}
  </fieldset>;
}
