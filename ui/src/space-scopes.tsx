import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { PlotScopeKind, ScopeKind } from './data-links';
import { exposureKind, type ExposureSettings } from './exposure-analysis';
import { ExposureMonitor } from './exposure-monitor';
import { pixelRegion, type MeasureKind, type Region, type ScopeAnalysis } from './scope-analysis';
import { defaultScopeSettings, drawScope, histogramLevel, histogramRangeCounts, scopePlot, scopeReadout,
  type LevelSelection, type ScopeSettings } from './scope-plot';
import { prepareScopeAcceleration, requestScopeAnalysis, scopeAccelerationVersion, subscribeScopeAcceleration } from './scope-gpu';
import { getScopeMedia, loadScopePixels, readScopeMedia, scopeMediaKey, subscribeScopeMedia, trackScopeVideo,
  videoFrameTime, type ScopeBufferSource, type ScopeFrame, type ScopeSource } from './scope-media';
import { loadVideoScopeFrame, videoFormat, VideoPlayer } from './video-player';
import { WavelengthPlot } from './wavelength-monitor';
import { wavelengthDefaults, type WavelengthOptions } from './wavelength-analysis';
import { cie1931Attribution } from './cie1931-locus.mjs';

const scopeLabels: Record<PlotScopeKind, string> = {
  vectorscope: 'Vectorscope', histogram: 'Histogram', rgbParade: 'RGB Parade', waveform: 'Waveform',
};
const number = new Intl.NumberFormat();

async function decodeSource({ asset, ...selection }: ScopeSource): Promise<ScopeFrame> {
  const api = window.forge?.project;
  if (!api) throw new Error('Source unavailable.');
  if (videoFormat(asset.format)) return loadVideoScopeFrame({ ...selection, asset });
  return loadScopePixels(api.scopePixels(selection));
}

type StoredSettings = ScopeSettings & { regionSource?: string; wavelength?: Omit<WavelengthOptions, 'region'> & { smooth?: boolean } };
const settingsByNode = new Map<string, StoredSettings>();
const settingsListeners = new Set<() => void>();

function useScopeSettings(id: string) {
  const storageKey = 'forge.scope.' + id;
  const subscribe = useCallback((listener: () => void) => {
    settingsListeners.add(listener);
    return () => { settingsListeners.delete(listener); };
  }, []);
  const snapshot = useCallback(() => {
    let settings = settingsByNode.get(id);
    if (!settings) {
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as Partial<StoredSettings> | null;
        settings = { ...defaultScopeSettings, ...saved };
      } catch {
        settings = defaultScopeSettings;
      }
      settingsByNode.set(id, settings);
    }
    return settings;
  }, [id, storageKey]);
  const settings = useSyncExternalStore(subscribe, snapshot);
  function update(patch: Partial<StoredSettings>) {
    const next = { ...snapshot(), ...patch };
    settingsByNode.set(id, next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* session settings remain available */ }
    for (const listener of settingsListeners) listener();
  }
  return [settings, update] as const;
}

type Point = { x: number; y: number };

function RegionPicker({ pixels, selection, onChange, onPixel }: {
  pixels: ImageData;
  selection?: Region;
  onChange: (region: Region) => void;
  onPixel?: (point: Point) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const start = useRef<Point>(undefined);
  const [draft, setDraft] = useState<Region>();
  const shown = draft ?? selection;
  useLayoutEffect(() => {
    const output = canvas.current;
    if (!output) return;
    const scale = Math.min(1, 400 / pixels.width, 168 / pixels.height);
    output.width = Math.max(1, Math.round(pixels.width * scale));
    output.height = Math.max(1, Math.round(pixels.height * scale));
    const context = output.getContext('2d');
    if (!context) return;
    const image = context.createImageData(output.width, output.height);
    // This small image is only a guide for selecting a region in the original pixels.
    for (let y = 0; y < output.height; y++) {
      const row = Math.floor((y + .5) * pixels.height / output.height) * pixels.width;
      for (let x = 0; x < output.width; x++) {
        const offset = (row + Math.floor((x + .5) * pixels.width / output.width)) * 4;
        image.data.set(pixels.data.subarray(offset, offset + 4), (y * output.width + x) * 4);
      }
    }
    context.putImageData(image, 0, 0);
  }, [pixels]);

  function point(event: React.PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const clamp = (n: number) => Math.max(0, Math.min(1, n));
    return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
  }
  function area(a: Point, b: Point) {
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
  }
  return <div className="scope-region-picker">
    <div className="scope-region-image"
      onPointerDown={event => {
        if (event.button !== 0) return;
        start.current = point(event);
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => { if (start.current) setDraft(area(start.current, point(event))); }}
      onPointerUp={event => {
        if (!start.current) return;
        const end = point(event);
        const region = area(start.current, end);
        if (region.width > .002 && region.height > .002) onChange(region);
        else if (region.width <= .002 && region.height <= .002) onPixel?.(end);
        start.current = undefined;
        setDraft(undefined);
      }}
      onPointerCancel={() => { start.current = undefined; setDraft(undefined); }}>
      <canvas ref={canvas} aria-label={onPixel ? 'Drag to select a region or click to inspect a pixel' : 'Drag on the image to select the analysis area'} />
      {shown && <span className="scope-region-selection" aria-hidden="true" style={{
        left: shown.x * 100 + '%', top: shown.y * 100 + '%', width: shown.width * 100 + '%', height: shown.height * 100 + '%',
      }} />}
    </div>
  </div>;
}

type MonitorProps = {
  id: string; projectId: string; source?: ScopeSource; buffer?: ScopeBufferSource;
  active?: boolean; expanded?: boolean; emptyMessage?: string;
  exposure?: ExposureSettings; onExposureChange?: (settings: ExposureSettings) => void | Promise<boolean>;
};

export function SpaceScope({ kind, ...props }: MonitorProps & { kind: ScopeKind }) {
  if (kind === 'wavelength') return <WavelengthScope {...props} />;
  return exposureKind(kind) ? <ExposureMonitor kind={kind} {...props} /> : <PlotScope kind={kind} {...props} />;
}

function WavelengthScope({ source, buffer, active = true, expanded = false, emptyMessage = 'Connect one image or video', projectId, id }: MonitorProps) {
  const [panel, setPanel] = useState<'video' | 'settings' | 'region'>();
  const showVideo = panel === 'video';
  const showSettings = panel === 'settings';
  const showRegion = panel === 'region';
  const [samplePoint, setSamplePoint] = useState<{ family: string; point: Point }>();
  const [stored, update] = useScopeSettings(projectId + ':' + id);
  const preferences = stored.wavelength ?? wavelengthDefaults;
  const mode = expanded ? preferences.mode : 'preview';
  const sourceKey = source && scopeMediaKey(source);
  const family = buffer?.family ?? sourceKey;
  const full = mode === 'exact' && buffer?.readFull;
  const key = buffer ? (full ? buffer.key + ':full-display' : buffer.key) : sourceKey;
  const region = stored.regionSource === family ? stored.region : undefined;
  const { weighting, neutralDistance, minimumLuminance } = preferences;
  const options = useMemo(() => ({ mode, weighting, neutralDistance, minimumLuminance, region }),
    [mode, weighting, neutralDistance, minimumLuminance, region]);
  const subscribe = useCallback((listener: () => void) => key && active ? subscribeScopeMedia(key, listener) : () => {}, [key, active]);
  const snapshot = useCallback(() => key && active ? getScopeMedia(key) : undefined, [key, active]);
  const frame = useSyncExternalStore(subscribe, snapshot);
  const video = source && videoFormat(source.asset.format) ? source.asset.format : undefined;
  const name = buffer?.name ?? source?.asset.name;
  useLayoutEffect(() => video && key && active ? trackScopeVideo(key) : undefined, [video, key, active]);
  useEffect(() => {
    if (key && active && (buffer || source)) readScopeMedia(key, full || buffer?.read || (() => decodeSource(source!)));
  }, [key, active, source, buffer, full]);
  const pixels = frame?.frame?.pixels;
  const settings = (patch: Partial<NonNullable<StoredSettings['wavelength']>>) =>
    update({ wavelength: { ...preferences, ...patch } });
  const inspected = family && samplePoint?.family === family ? samplePoint.point : undefined;
  return <section className={'space-scope wavelength-scope' + (expanded ? ' space-scope-expanded' : '')} aria-label="Wavelength Monitor">
    <div className="space-scope-info">
      <span className="space-scope-status">{!name ? emptyMessage : frame?.error ??
        (frame?.frame ? name + (frame.frame.time === undefined ? '' : ' · ' + videoFrameTime(frame.frame.time)) : 'Reading ' + name + '…')}</span>
      {expanded && <span title={cie1931Attribution}>Estimated dominant wavelengths · sRGB / D65 · CIE 1931 2° · 5 nm bands</span>}
    </div>
    {expanded && <div className="scope-controls">
      <label>Analysis <select aria-label="Analysis" value={mode} onChange={event => settings({ mode: event.currentTarget.value === 'exact' ? 'exact' : 'preview' })}>
        <option value="preview">Preview</option><option value="exact">Exact</option>
      </select></label>
      <label>Weighting <select aria-label="Weighting" value={weighting} onChange={event => settings({ weighting: event.currentTarget.value === 'luminance' ? 'luminance' : 'pixels' })}>
        <option value="pixels">Pixel count</option><option value="luminance">Luminance weighted</option>
      </select></label>
      <button aria-expanded={showSettings} onClick={() => setPanel(showSettings ? undefined : 'settings')}>Plot settings</button>
      <button aria-expanded={showRegion} disabled={!pixels} onClick={() => setPanel(showRegion ? undefined : 'region')}>Analysis area</button>
      {region && <button onClick={() => update({ region: undefined, regionSource: undefined })}>Full frame</button>}
      {source && video && <button aria-expanded={showVideo} onClick={() => setPanel(showVideo ? undefined : 'video')}>Video controls</button>}
    </div>}
    {expanded && showSettings && <div className="scope-controls">
      <label title="Maximum CIE xy distance from D65 classified as neutral">
        Neutral distance <input type="number" min="0" max=".1" step=".001" value={neutralDistance}
          onChange={event => settings({ neutralDistance: Math.min(.1, Math.max(0, Number(event.currentTarget.value))) })} />
      </label>
      <label title="Display-relative linear luminance below this percentage is classified as undefined">
        Minimum luminance (%) <input type="number" min="0" max="100" step=".1" value={Math.round(minimumLuminance * 10_000) / 100}
          onChange={event => settings({ minimumLuminance: Math.min(100, Math.max(0, Number(event.currentTarget.value))) / 100 })} />
      </label>
      <label><input type="checkbox" checked={stored.wavelength?.smooth ?? false}
        onChange={event => settings({ smooth: event.currentTarget.checked })} /> Smooth plot</label>
    </div>}
    {expanded && showRegion && pixels && family && <RegionPicker key={family} pixels={pixels} selection={region}
      onChange={selection => update({ region: selection, regionSource: family })}
      onPixel={point => setSamplePoint({ family, point })} />}
    {expanded && showVideo && source && video && <div className="exposure-video">
      <VideoPlayer key={key} {...source} format={video} name={source.asset.name} card active={active} transportOnly />
    </div>}
    <WavelengthPlot pixels={pixels} sourceKey={key} time={frame?.frame?.time} expanded={expanded} options={options}
      inspected={showRegion ? inspected : undefined} smooth={stored.wavelength?.smooth ?? false}
      projectId={projectId} id={id} pipeline={Boolean(buffer || source?.viewer)} />
  </section>;
}
function PlotScope({ id, projectId, kind, source, buffer, active = true, expanded = false,
  emptyMessage = 'Connect one image or video' }: MonitorProps & { kind: PlotScopeKind }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [cursor, setCursor] = useState<Point>();
  const [selecting, showSelection] = useState(false);
  const [showVideo, setShowVideo] = useState(false);
  const video = source && videoFormat(source.asset.format) ? source.asset.format : undefined;
  const [stored, update] = useScopeSettings(projectId + ':' + id);
  const key = buffer?.key ?? (source && scopeMediaKey(source));
  useLayoutEffect(() => video && key && active ? trackScopeVideo(key) : undefined, [video, key, active]);
  const family = buffer?.family ?? key;
  const subscribe = useCallback((listener: () => void) => key && active
    ? subscribeScopeMedia(key, listener) : () => {}, [key, active]);
  const snapshot = useCallback(() => key && active ? getScopeMedia(key) : undefined, [key, active]);
  const media = useSyncExternalStore(subscribe, snapshot);
  const currentFrame = media?.frame;
  const region = stored.regionSource === family ? stored.region : undefined;
  const settings = useMemo(() => ({ ...stored, region }), [stored, region]);
  const mode: MeasureKind = kind === 'rgbParade' && settings.paradeMode === 'ycbcr' ? 'ycbcr' : kind;
  const acceleration = useSyncExternalStore(subscribeScopeAcceleration, scopeAccelerationVersion);
  const [measured, setMeasured] = useState<{
    family?: string; mode: MeasureKind; region?: Region; frame?: ScopeFrame;
    time?: number; width: number; height: number; analysis: ScopeAnalysis; backend: 'cpu' | 'gpu';
  }>();
  const [failure, setFailure] = useState<ScopeFrame>();
  const result = family && measured?.family === family && measured.mode === mode && measured.region === region
    ? measured : undefined;
  const frame = currentFrame ?? result?.frame;
  const analysis = result?.analysis;
  const levelsStart = useRef<number>(undefined);
  const [levels, setLevels] = useState<LevelSelection>();

  const requestFrame = useRef<(frame: ScopeFrame) => void>(undefined);
  useEffect(() => {
    let current = true;
    let pending: ScopeFrame | undefined;
    let working = false;
    async function measure() {
      working = true;
      while (current && pending) {
        const frame = pending;
        pending = undefined;
        try {
          const result = await requestScopeAnalysis(mode, frame.pixels, region);
          if (current) {
            setMeasured({ family, mode, region, frame: expanded ? frame : undefined,
              time: frame.time, width: frame.pixels.width, height: frame.pixels.height, ...result });
            setFailure(undefined);
          }
        } catch {
          if (current) setFailure(frame);
        }
      }
      working = false;
    }
    requestFrame.current = frame => {
      pending = frame;
      if (!working) void measure();
    };
    return () => { current = false; requestFrame.current = undefined; };
  }, [family, mode, region, acceleration, active, expanded]);
  useEffect(() => {
    if (currentFrame) requestFrame.current?.(currentFrame);
  }, [currentFrame, family, mode, region, acceleration, active]);

  useEffect(() => {
    if (!key || !active) return;
    if (kind !== 'histogram') prepareScopeAcceleration();
    if (buffer) {
      const timer = window.setTimeout(() => readScopeMedia(key, buffer.read), 180);
      return () => window.clearTimeout(timer);
    }
    if (source) readScopeMedia(key, () => decodeSource(source));
  }, [key, kind, source, buffer, active]);

  useLayoutEffect(() => {
    const output = canvas.current;
    if (!output || !active) return;
    const context = output.getContext('2d', { alpha: false });
    if (!context) return;
    const render = () => {
      const width = output.clientWidth;
      const height = output.clientHeight;
      if (!width || !height) return;
      const scale = Math.max(expanded ? 1 : 3, window.devicePixelRatio);
      const pixelsWide = Math.round(width * scale);
      const pixelsHigh = Math.round(height * scale);
      if (output.width !== pixelsWide) output.width = pixelsWide;
      if (output.height !== pixelsHigh) output.height = pixelsHigh;
      context.setTransform(pixelsWide / width, 0, 0, pixelsHigh / height, 0, 0);
      drawScope(context, kind, width, height, analysis, settings, expanded ? levels : undefined);
    };
    render();
    const observer = new ResizeObserver(render);
    observer.observe(output);
    return () => observer.disconnect();
  }, [analysis, kind, expanded, active, settings, levels]);

  const time = result?.time ?? frame?.time;
  const frameTime = time === undefined ? '' : ' · ' + videoFrameTime(time);
  const pixels = result ?? frame?.pixels;
  const pixelDimensions = pixels && (pixels.width + ' × ' + pixels.height);
  const histogram = analysis && 'histogram' in analysis ? analysis.histogram : undefined;
  const sourceName = buffer?.name ?? source?.asset.name;
  const sourceStatus = sourceName && pixels
    ? sourceName + frameTime + ' · ' + pixelDimensions + ' · RGB8 sRGB · BT.709 matrix'
    : sourceName ? media?.error ?? 'Reading source…' : emptyMessage;
  const count = histogram && number.format(histogram.total) + ' pixels analyzed';
  const selectedRegion = frame && region && pixelRegion(frame.pixels, region);
  const output = canvas.current;
  const pointer = expanded && cursor && output && scopeReadout(kind,
    scopePlot(kind, output.clientWidth, output.clientHeight), cursor.x, cursor.y, analysis, settings);
  const selection = levels && histogram ? histogramRangeCounts(histogram, levels) : undefined;
  const selectedLevels = levels && selection && 'Levels ' + Math.min(...levels) + '–' + Math.max(...levels) + ' · ' +
    selection.map((count, i) => ['R', 'G', 'B'][i] + ' ' + number.format(count)).join(' · ') + ' px';
  function point(event: React.PointerEvent<HTMLDivElement>) {
    const element = event.currentTarget;
    const rect = element.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * element.clientWidth / rect.width,
      y: (event.clientY - rect.top) * element.clientHeight / rect.height,
    };
  }
  const trackPointer = expanded ? {
    onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => {
      const at = point(event);
      setCursor(at);
      if (levelsStart.current !== undefined && output) {
        setLevels([levelsStart.current, histogramLevel(scopePlot(kind, output.clientWidth, output.clientHeight), at.x)]);
      }
    },
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
      if (kind !== 'histogram' || event.button !== 0 || !output) return;
      const at = point(event);
      const plot = scopePlot(kind, output.clientWidth, output.clientHeight);
      if (at.x < plot.x || at.x > plot.x + plot.width || at.y < plot.y || at.y > plot.y + plot.height) return;
      levelsStart.current = histogramLevel(plot, at.x);
      setLevels([levelsStart.current, levelsStart.current]);
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerUp: () => { levelsStart.current = undefined; },
    onPointerCancel: () => { levelsStart.current = undefined; },
    onPointerLeave: () => setCursor(undefined),
  } : {};
  function resetControl<K extends keyof ScopeSettings>(name: K) {
    return (event: React.PointerEvent<HTMLElement>) => {
      if (!event.ctrlKey || event.button !== 0) return;
      event.preventDefault();
      update({ [name]: defaultScopeSettings[name] });
    };
  }
  return <div className={'space-scope' + (expanded ? ' space-scope-expanded' : '')}>
    <div className="space-scope-info">
      <span className="space-scope-status" title={sourceStatus}>{sourceStatus}</span>
      {count && <span className="scope-pixel-count">{count}</span>}
      {frame?.sceneRange && <output title="Linear RGB before conversion to the SDR display. Counts are for the sampled frame."
        aria-label="Scene-linear range">
        Linear peak {frame.sceneRange.peak.toFixed(3)} · Over white {frame.sceneRange.aboveWhite.toLocaleString()} · Below black {frame.sceneRange.belowBlack.toLocaleString()}
      </output>}
      {failure && failure === frame && <span role="alert">The source could not be analyzed.</span>}
      {expanded && !failure && frame && !analysis && <span role="status">Analyzing source…</span>}
      {expanded && (pointer || selectedLevels) &&
        <output className="space-scope-readout" aria-label="Cursor values" aria-live="off">{[pointer, selectedLevels].filter(Boolean).join(' | ')}</output>}
    </div>
    {expanded && <div className="scope-controls">
      {kind === 'histogram' && <label>Y scale
        <select value={settings.histogramScale} onPointerDown={resetControl("histogramScale")}
          onChange={event => update({ histogramScale: event.currentTarget.value as ScopeSettings['histogramScale'] })}>
          <option value="linear">Linear</option>
          <option value="sqrt">Square Root</option>
          <option value="log">Logarithmic</option>
          <option value="normalized">Normalized</option>
        </select>
      </label>}
      {kind === 'histogram' && levels && <button onClick={() => setLevels(undefined)}>Clear levels</button>}
      {kind === 'waveform' && <span>Luma · Y′</span>}
      {kind === 'rgbParade' && <label>Mode
        <select value={settings.paradeMode} onPointerDown={resetControl("paradeMode")}
          onChange={event => update({ paradeMode: event.currentTarget.value as ScopeSettings['paradeMode'] })}>
          <option value="parade">RGB Parade</option>
          <option value="overlay">RGB Overlay</option>
          <option value="ycbcr">YCbCr Parade</option>
        </select>
      </label>}
      {(kind === 'waveform' || kind === 'rgbParade') && <label title="Video maps decoded code 16 to 0 IRE and 235 to 100 IRE">
        Signal range
        <select value={settings.signalRange} onPointerDown={resetControl("signalRange")}
          onChange={event => update({ signalRange: event.currentTarget.value as ScopeSettings['signalRange'] })}>
          <option value="full">Full</option>
          <option value="video">Video</option>
        </select>
      </label>}
      {kind !== 'histogram' && <label>Trace intensity
        <input type="range" min=".25" max="2" step=".05" value={settings.intensity}
          onPointerDown={resetControl("intensity")}
          onChange={event => update({ intensity: Number(event.currentTarget.value) })} />
      </label>}
      {kind === 'vectorscope' && <label>
        <input type="checkbox" checked={settings.skinLine}
          onClick={event => { if (event.ctrlKey) { event.preventDefault(); update({ skinLine: false }); } }} onChange={event => update({ skinLine: event.currentTarget.checked })} />
        Skin tone guide
      </label>}
      {video && <button aria-expanded={showVideo} onClick={() => setShowVideo(value => !value)}>Video controls</button>}
      <button disabled={!frame} aria-expanded={selecting} onClick={() => showSelection(value => !value)}>Analysis area</button>
      {selectedRegion && <>
        <span>{selectedRegion.right - selectedRegion.left} × {selectedRegion.bottom - selectedRegion.top} px</span>
        <button onClick={() => update({ region: undefined, regionSource: undefined })}>Full frame</button>
      </>}
    </div>}
    {expanded && selecting && frame &&
      <RegionPicker key={key} pixels={frame.pixels} selection={region}
        onChange={region => update({ region, regionSource: family })} />}
    {expanded && showVideo && video && source && <div className="exposure-video">
      <VideoPlayer key={key} {...source} format={video} name={source.asset.name} card active={active} transportOnly />
    </div>}
    <div className="space-scope-plot" {...trackPointer}>
      <canvas ref={canvas} aria-label={scopeLabels[kind] + ' trace'} data-render-backend={result?.backend} />
      {expanded && cursor && <div className="space-scope-crosshair" aria-hidden="true">
        <div style={{ left: cursor.x }} />
        <div style={{ top: cursor.y }} />
      </div>}
    </div>
  </div>;
}
