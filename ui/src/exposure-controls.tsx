import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { exposureDefaults, exposureIndices, exposureSettings, isArri, stopSpecialLabels, type ExposureKind,
  type ExposureSettings, type ExposureZone, type StopAnchor, type ZebraRule } from './exposure-analysis';

type Patch = (value: Partial<ExposureSettings> | ((settings: ExposureSettings) => Partial<ExposureSettings>)) => void;

function Numeric({ label, value, min, max, step = 1, optional = false, change }: {
  label: string; value: number | null; min: number; max: number; step?: number; optional?: boolean;
  change: (value: number | null) => void;
}) {
  return <label>{label}<input type="number" key={value} defaultValue={value ?? ''} min={min} max={max} step={step}
    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
    onBlur={event => {
      const input = event.currentTarget;
      if (optional && !input.value) { if (value !== null) change(null); }
      else if (input.value && Number.isFinite(input.valueAsNumber) && input.valueAsNumber >= min && input.valueAsNumber <= max) {
        if (input.valueAsNumber !== value) change(input.valueAsNumber);
      }
      else input.value = value === null ? '' : String(value);
    }} /></label>;
}

function Level({ label, value, set }: { label: string; value: number; set: (value: number) => void }) {
  return <Numeric label={label} value={value} min={-100} max={200} step={.1} change={n => { if (n !== null) set(n); }} />;
}

function ZoneEditor({ zones, commit }: { zones: ExposureZone[]; commit: (zones: ExposureZone[]) => void }) {
  const [draft, setDraft] = useState(zones);
  const [error, setError] = useState(false);
  useEffect(() => { setDraft(zones); setError(false); }, [zones]);
  function update(index: number, patch: Partial<ExposureZone>) {
    setDraft(draft.map((row, i) => i === index ? { ...row, ...patch } : row));
    setError(false);
  }
  function apply() {
    const ordered = [...draft].sort((a, b) => (a.low ?? -Infinity) - (b.low ?? -Infinity));
    const valid = ordered.length && ordered.every((z, i) => z.label.trim() && (z.low ?? -Infinity) < (z.high ?? Infinity) &&
      (i === 0 || (ordered[i - 1].high ?? Infinity) <= (z.low ?? -Infinity)));
    if (valid) commit(ordered.map(z => ({ ...z, label: z.label.trim() })));
    else setError(true);
  }
  return <fieldset className="exposure-zones">
    <legend>Custom zones · IRE</legend>
    {draft.map((zone, i) => <div key={i} className="exposure-zone-row">
      <label>Zone name<input maxLength={48} value={zone.label} onChange={event => update(i, { label: event.currentTarget.value })} /></label>
      <Numeric label="From" value={zone.low} min={-100} max={200} step={.1} optional change={low => update(i, { low })} />
      <Numeric label="To" value={zone.high} min={-100} max={200} step={.1} optional change={high => update(i, { high })} />
      <label>Color<input type="color" value={zone.color} onChange={event => update(i, { color: event.currentTarget.value })} /></label>
      <button type="button" aria-label={'Remove ' + zone.label + ' zone'} disabled={draft.length <= 1} onClick={() => setDraft(draft.filter((_, n) => n !== i))}>Remove</button>
    </div>)}
    <div className="exposure-actions"><button type="button" disabled={draft.length >= 24}
      onClick={() => setDraft([...draft, { label: 'Zone ' + (draft.length + 1), low: 10, high: 20, color: '#46bfb1' }])}>Add zone</button>
      <button type="button" onClick={apply}>Apply zones</button></div>
    {error && <span role="alert">Use named zones with increasing, non-overlapping bounds. An empty bound is open.</span>}
  </fieldset>;
}

function ZebraFields({ rule, index, change }: { rule: ZebraRule; index: number; change: (rule: Partial<ZebraRule>) => void }) {
  const id = 'Zebra ' + (index + 1);
  return <fieldset className="exposure-fields">
    <legend>{id}</legend>
    <label className="exposure-check"><input type="checkbox" checked={rule.enabled} onChange={event =>
      change({ enabled: event.currentTarget.checked })} />Enabled</label>
    <label>Mode<select aria-label={id + ' mode'} value={rule.mode} onChange={event =>
      change({ mode: event.currentTarget.value as ZebraRule['mode'],
        low: Math.min(rule.low, rule.high), high: Math.max(rule.low, rule.high) })}>
      <option value="above">Above threshold</option><option value="below">Below threshold</option>
      <option value="range">Inside range</option><option value="outside">Outside range</option>
    </select></label>
    <label>Channel<select aria-label={id + ' channel'} value={rule.channel} onChange={event =>
      change({ channel: event.currentTarget.value as ZebraRule['channel'] })}>
      <option value="luma">Luma (Y′)</option><option value="any">Any RGB channel</option><option value="all">All RGB channels</option>
      <option value="red">Red</option><option value="green">Green</option><option value="blue">Blue</option>
    </select></label>
    {rule.mode !== 'below' && <Level label={rule.mode === 'above' ? 'Threshold (IRE)' : 'Lower bound (IRE)'} value={rule.low}
      set={low => change(rule.mode === 'above' ? { low } : { low, high: Math.max(rule.high, low) })} />}
    {rule.mode !== 'above' && <Level label={rule.mode === 'below' ? 'Threshold (IRE)' : 'Upper bound (IRE)'} value={rule.high}
      set={high => change(rule.mode === 'below' ? { high } : { high, low: Math.min(rule.low, high) })} />}
    <label>Color<input type="color" value={rule.color} onChange={event => change({ color: event.currentTarget.value })} /></label>
    <label>Stripe direction<select aria-label={id + ' stripe direction'} value={rule.orientation} onChange={event =>
      change({ orientation: event.currentTarget.value as ZebraRule['orientation'] })}>
      <option value="forward">Diagonal /</option><option value="backward">Diagonal \</option>
      <option value="horizontal">Horizontal</option><option value="vertical">Vertical</option>
    </select></label>
  </fieldset>;
}

function StopPaletteEditor({ palette, commit }: { palette: StopAnchor[]; commit: (palette: StopAnchor[]) => void }) {
  const [draft, setDraft] = useState(palette);
  const [error, setError] = useState(false);
  useEffect(() => { setDraft(palette); setError(false); }, [palette]);
  function update(index: number, patch: Partial<StopAnchor>) {
    setDraft(current => current.map((row, i) => i === index ? { ...row, ...patch } : row));
    setError(false);
  }
  function apply() {
    const ordered = [...draft].sort((a, b) => a.value - b.value);
    if (ordered.some((row, i) => i > 0 && row.value === ordered[i - 1].value)) setError(true);
    else commit(ordered);
  }
  function add() {
    const occupied = new Set(draft.map(row => row.value));
    const value = Array.from({ length: 65 }, (_, index) => index - 32)
      .sort((a, b) => Math.abs(a) - Math.abs(b)).find(stop => !occupied.has(stop))!;
    setDraft([...draft, { value, color: '#909095' }]);
  }
  return <fieldset className="exposure-zones">
    <legend>Stop anchors</legend>
    {draft.map((anchor, i) => <div className="exposure-zone-row exposure-stop-row" key={i}>
      <Numeric label={'Anchor ' + (i + 1) + ' (stops)'} value={anchor.value} min={-32} max={32} step={.1}
        change={value => { if (value !== null) update(i, { value }); }} />
      <label>Color<input type="color" value={anchor.color} onChange={event => update(i, { color: event.currentTarget.value })} /></label>
      <button type="button" aria-label={'Remove stop anchor ' + (i + 1)} disabled={draft.length <= 2}
        onClick={() => { setDraft(draft.filter((_, index) => index !== i)); setError(false); }}>Remove</button>
    </div>)}
    <div className="exposure-actions">
      <button type="button" disabled={draft.length >= 24} onClick={add}>Add stop anchor</button>
      <button type="button" onClick={apply}>Apply stop palette</button>
      <button type="button" onClick={() => commit(exposureDefaults.stopPalette)}>Reset stop palette</button>
    </div>
    {error && <span role="alert">Use a different stop value for each anchor.</span>}
  </fieldset>;
}

export const exposureCurves = { srgb: 'sRGB', rec709: 'Rec.709 OETF', linear: 'Scene linear', slog3: 'Sony S-Log3',
  logc3: 'ARRI LogC3 (EI 800 curve)', logc4: 'ARRI LogC4', pq: 'PQ (display)', hlg: 'HLG (relative)' };
export const exposureSpaces = { '709': 'Rec.709 / sRGB', '2020': 'Rec.2020', p3: 'P3 D65', acescg: 'ACEScg',
  sgamut3: 'Sony S-Gamut3', sgamut3cine: 'Sony S-Gamut3.Cine', awg3: 'ARRI Wide Gamut 3', awg4: 'ARRI Wide Gamut 4' };

export function ExposureControls({ kind, settings: s, set, video, scene, onExportSettings }: {
  kind: ExposureKind; settings: ExposureSettings; set: Patch; video: boolean; scene: boolean; onExportSettings: () => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [importError, setImportError] = useState('');
  async function importSettings(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    try {
      if (file.size > 64_000) throw new Error();
      const incoming = JSON.parse(await file.text());
      if (!incoming || incoming.schemaVersion !== 1 || incoming.kind !== kind || typeof incoming.settings !== 'object' || !incoming.settings) throw new Error();
      set(exposureSettings(incoming.settings));
      setImportError('');
    } catch { setImportError('Choose a Forge profile for this monitor.'); }
  }
  function setProfile(value: ExposureSettings['falseProfile']) {
    if (isArri(value)) {
      const indices = exposureIndices(value);
      set({ falseProfile: value, source: 'native', stage: 'preLut', encoding: value === 'arri3' ? 'logc3' : 'logc4',
        gamut: value === 'arri3' ? 'awg3' : 'awg4', ei: indices.includes(s.ei) ? s.ei : 800 });
    } else set({ falseProfile: value });
  }
  return <div className="exposure-controls">
    <fieldset className="exposure-fields">
      <legend>Input and display</legend>
      {!video && <label>Input samples<select value={s.source} onChange={event => set({ source: event.currentTarget.value as ExposureSettings['source'] })}>
        <option value="auto">Automatic (Forge frame)</option><option value="native">Native RGB (known encoding)</option>
      </select></label>}
      {!video && s.source === 'native' && <>
        <label>Encoding<select value={s.encoding} onChange={event => set({ encoding: event.currentTarget.value as ExposureSettings['encoding'] })}>
          {Object.entries(exposureCurves).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Primaries<select value={s.gamut} onChange={event => set({ gamut: event.currentTarget.value as ExposureSettings['gamut'] })}>
          {Object.entries(exposureSpaces).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Signal range<select value={s.range} onChange={event => set({ range: event.currentTarget.value as ExposureSettings['range'] })}>
          <option value="full">Full</option><option value="legal">Legal / extended</option>
        </select></label>
        <label>Code scale<select value={s.bits} onChange={event => set({ bits: Number(event.currentTarget.value) as ExposureSettings['bits'] })}>
          {[8, 10, 12, 16].map(bits => <option key={bits} value={bits}>{bits}-bit</option>)}
        </select></label>
        <label>Input alpha<select value={s.alpha} onChange={event => set({ alpha: event.currentTarget.value as ExposureSettings['alpha'] })}>
          <option value="straight">Straight</option><option value="premultiplied">Premultiplied</option>
        </select></label>
        <label>Signal stage<select value={s.stage} onChange={event => set({ stage: event.currentTarget.value as ExposureSettings['stage'] })}>
          <option value="preLut">Pre-LUT</option><option value="postLut">Post-LUT</option>
        </select></label>
      </>}
      <Numeric label="Overlay opacity" value={s.opacity} min={0} max={1} step={.05} change={opacity => opacity !== null && set({ opacity })} />
      <label className="exposure-check"><input type="checkbox" checked={s.opaqueOnly} onChange={event => set({ opaqueOnly: event.currentTarget.checked })} />Opaque pixels only</label>
      {kind === 'stopZone' && <Numeric label="Middle gray" value={s.grey} min={.000001} max={10000} step={.001}
        change={grey => grey !== null && set({ grey })} />}
      {kind === 'falseColor' && <>
        <label>Color profile<select value={s.falseProfile} onChange={event => setProfile(event.currentTarget.value as ExposureSettings['falseProfile'])}>
          <option value="fixed">Fixed signal zones</option><option value="spectrum">Spectrum</option>
          <option value="custom">Custom IRE zones</option><option value="redVideo">RED KOMODO · Video IRE</option>
          <option value="arri3" disabled={video}>ARRI LogC3</option>
          <option value="arri35" disabled={video}>ARRI LogC4 · ALEXA 35</option><option value="arri265" disabled={video}>ARRI LogC4 · ALEXA 265</option>
        </select></label>
        {isArri(s.falseProfile) && !video && <label>Exposure index<select value={s.ei} onChange={event => set({ ei: Number(event.currentTarget.value) })}>
          {exposureIndices(s.falseProfile).map(ei => <option value={ei} key={ei}>{ei}</option>)}
        </select></label>}
        {s.falseProfile === 'spectrum' && <>
          <Level label="Spectrum start (IRE)" value={s.spectrumLow} set={low => set({ spectrumLow: Math.min(low, s.spectrumHigh - .1) })} />
          <Level label="Spectrum end (IRE)" value={s.spectrumHigh} set={high => set({ spectrumHigh: Math.max(high, s.spectrumLow + .1) })} />
        </>}
        <label>Unmapped pixels<select value={s.background} onChange={event => set({ background: event.currentTarget.value as ExposureSettings['background'] })}>
          <option value="gray">Grayscale</option><option value="image">Source image</option>
        </select></label>
      </>}
      {kind === 'zebra' && <>
        <Numeric label="Stripe period (source px)" value={s.stripeWidth} min={3} max={50} change={stripeWidth => stripeWidth !== null && set({ stripeWidth })} />
        <Numeric label="Stripe duty" value={s.duty} min={.1} max={.9} step={.05} change={duty => duty !== null && set({ duty })} />
        <label className="exposure-check"><input type="checkbox" checked={s.animate} onChange={event => set({ animate: event.currentTarget.checked })} />Animate stripes</label>
      </>}
    </fieldset>
    {kind === 'falseColor' && s.falseProfile === 'custom' && <ZoneEditor zones={s.zones} commit={zones => set({ zones })} />}
    {kind === 'stopZone' && <>
      <fieldset className="exposure-fields">
        <legend>Outside the stop palette</legend>
        {(Object.keys(stopSpecialLabels) as Array<keyof ExposureSettings['stopSpecial']>).map(key =>
          <label key={key}>{stopSpecialLabels[key]}<input type="color" value={s.stopSpecial[key]} onChange={event => {
            const color = event.currentTarget.value;
            set(current => ({ stopSpecial: { ...current.stopSpecial, [key]: color } }));
          }} /></label>)}
      </fieldset>
      <StopPaletteEditor palette={s.stopPalette} commit={stopPalette => set({ stopPalette })} />
    </>}
    {kind === 'zebra' && s.zebras.map((rule, index) => <ZebraFields rule={rule} index={index} key={index} change={next =>
      set(({ zebras: [first, second] }) => ({
        zebras: index === 0 ? [{ ...first, ...next }, second] : [first, { ...second, ...next }],
      }))} />)}
    {kind === 'zebra' && <p>Thresholds and inside ranges include their limits. Outside ranges exclude their limits. Zebra 2 draws over Zebra 1 where stripes overlap.</p>}
    <fieldset className="exposure-fields">
      <legend>Signal limits</legend>
      <Level label="Low channel limit (IRE)" value={s.lowLimit} set={lowLimit => set({ lowLimit: Math.min(lowLimit, s.highLimit) })} />
      <Level label="High channel limit (IRE)" value={s.highLimit} set={highLimit => set({ highLimit: Math.max(highLimit, s.lowLimit) })} />
      <label className="exposure-check"><input type="checkbox" checked={s.showLimits} onChange={event => set({ showLimits: event.currentTarget.checked })} />Mark limit warnings</label>
    </fieldset>
    {!video && <fieldset className="exposure-fields" disabled={!scene}>
        <legend>Known source limits</legend>
        {!scene && <p>Available with scene-linear or declared pre-LUT samples.</p>}
        <Numeric label="Known linear clipping reference" min={.000001} max={10000} step={.001} optional value={s.clip} change={clip => set({ clip })} />
        <Numeric label="Known linear noise floor" min={.000001} max={10000} step={.001} optional value={s.noise} change={noise => set({ noise })} />
    </fieldset>}
    <div className="exposure-actions">
      <button type="button" onClick={onExportSettings}>Save profile</button>
      <button type="button" onClick={() => picker.current?.click()}>Load profile</button>
      <input type="file" accept=".json,application/json" aria-label="Load monitor profile file" ref={picker} hidden onChange={event => void importSettings(event)} />
      <button type="button" onClick={() => set({ ...exposureDefaults, region: undefined })}>Reset monitor</button>
    </div>
    {importError && <span role="alert">{importError}</span>}
  </div>;
}
