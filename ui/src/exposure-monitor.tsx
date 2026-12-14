import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent } from 'react';
import { exposureDefaults, exposureFlags, exposureLabels, exposureSettings, isArri, measureExposure, type ExposureKind,
  type ExposurePixels, type ExposureResult, type ExposureSettings } from './exposure-analysis';
import { ExposureControls } from './exposure-controls';
import { downloadExposure, exposureMapFile, renderExposure } from './exposure-render';
import { getScopeMedia, loadScopePixels, readScopeMedia, scopeMediaKey, subscribeScopeMedia, trackScopeVideo, videoFrameTime,
  type ScopeBufferSource, type ScopeFrame, type ScopeSource } from './scope-media';
import type { Region } from './scope-analysis';
import { loadVideoScopeFrame, videoFormat, VideoPlayer } from './video-player';

type Measured = { result: ExposureResult; frame: ScopeFrame; input: ExposurePixels['input']; token: string; sourceKey?: string };
function useExposureMeasurement(frame: ScopeFrame | undefined, kind: ExposureKind, settings: ExposureSettings, token: string, sourceKey: string | undefined, active: boolean) {
  const [reply, setReply] = useState<Measured>();
  const [failed, setFailed] = useState('');
  const ask = useRef<(frame: ScopeFrame) => void>(undefined);
  useEffect(() => {
    if (!active || !token) return;
    let worker: Worker | undefined, pending: ScopeFrame | undefined, processing: ScopeFrame | undefined;
    let input: ExposurePixels['input'] = 'display';
    let ended = false;
    try { worker = new Worker(new URL('./exposure-worker.ts', import.meta.url), { type: 'module' }); } catch { /* a local calculation is available */ }
    function finish(result?: ExposureResult) {
      if (ended || !processing) return;
      if (result) { setReply({ result, frame: processing, input, token, sourceKey }); setFailed(''); }
      else setFailed(token);
      processing = undefined;
      dispatch();
    }
    function dispatch() {
      if (ended || processing || !pending) return;
      processing = pending;
      pending = undefined;
      const px = processing.pixels;
      const pixels = processing.exposure ?? { width: px.width, height: px.height, data: px.data, input: 'display' };
      input = pixels.input;
      if (worker) {
        worker.postMessage({ kind, settings, pixels });
      } else {
        window.setTimeout(() => {
          if (ended) return;
          try { finish(measureExposure(kind, pixels, settings)); } catch { finish(); }
        }, 0);
      }
    }
    if (worker) {
      worker.onmessage = event => finish(event.data.result as ExposureResult | undefined);
      worker.onerror = () => { worker?.terminate(); worker = undefined; finish(); };
    }
    ask.current = current => { pending = current; dispatch(); };
    return () => { ended = true; worker?.terminate(); ask.current = undefined; };
  }, [token, sourceKey, active, kind, settings]);
  useEffect(() => { if (frame) ask.current?.(frame); }, [frame, token, kind, settings, active]);
  return { measured: reply?.token === token ? reply : undefined, lastFrame: sourceKey && reply?.sourceKey === sourceKey ? reply : undefined, failed: failed === token };
}

type Point = { x: number; y: number };
const n = (value: number | null) => value === -Infinity ? '−∞' : value !== null && Number.isFinite(value) ? value.toFixed(2) : '—';
const area = (a: Point, b: Point): Region => ({
  x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y),
});
const statusLabels = { camera_calibrated: 'Camera profile warning', relative_exposure: 'Scene-relative stops',
  display_relative: 'Display-relative stops', signal_only: 'Signal levels' } as const;

export function ExposureMonitor({ id, projectId, kind, source, buffer, active = true, expanded = false,
  exposure, onExposureChange, emptyMessage = 'Connect one image or video' }: {
  id: string; projectId: string; kind: ExposureKind; source?: ScopeSource; buffer?: ScopeBufferSource;
  active?: boolean; expanded?: boolean; emptyMessage?: string;
  exposure?: ExposureSettings; onExposureChange?: (settings: ExposureSettings) => void;
}) {
  const name = buffer?.name ?? source?.asset.name;
  const video = source?.asset.format && videoFormat(source.asset.format) ? source.asset.format : undefined;
  const stored = useMemo(() => exposure ? exposureSettings(exposure) : exposureDefaults, [exposure]);
  const set = (patch: Partial<ExposureSettings>) => onExposureChange?.(exposureSettings({ ...stored, ...patch }));
  const native = stored.source === 'native' && !video;
  const baseKey = source ? scopeMediaKey(source) : buffer?.key;
  const mediaKey = baseKey && (video ? baseKey : 'exposure:' + (native ? 'native:' : 'auto:') + baseKey);
  const subscribe = useCallback((listener: () => void) => mediaKey && active
    ? subscribeScopeMedia(mediaKey, listener) : () => {}, [mediaKey, active]);
  const get = useCallback(() => mediaKey && active ? getScopeMedia(mediaKey) : undefined, [mediaKey, active]);
  const media = useSyncExternalStore(subscribe, get);
  const canvas = useRef<HTMLCanvasElement>(null);
  const start = useRef<Point>(undefined);
  const [cursor, setCursor] = useState<Point>();
  const [drag, setDrag] = useState<Region>();
  const [select, setSelect] = useState(false);
  const [original, setOriginal] = useState(false);
  const [showVideo, setShowVideo] = useState(false);
  const [panel, setPanel] = useState<'settings' | 'statistics'>();
  const panelId = useId();

  useLayoutEffect(() => video && baseKey && active ? trackScopeVideo(baseKey) : undefined, [video, baseKey, active]);
  useEffect(() => {
    if (!mediaKey || !active) return;
    readScopeMedia(mediaKey, async () => {
      if (video && source) return loadVideoScopeFrame(source);
      if (buffer) return buffer.readExposure ? buffer.readExposure(native ? 'native' : 'analysis') : buffer.read();
      const api = window.forge?.project;
      if (!api || !source) throw new Error('Source unavailable.');
      return loadScopePixels(api.scopePixels({ ...source, sampleMode: native ? 'native' : 'exposure' }));
    });
  }, [mediaKey, buffer, video, source, native, active]);

  const analysisKey = JSON.stringify({ ...stored, opacity: undefined, stripeWidth: undefined, duty: undefined,
    animate: undefined, showLimits: undefined, background: undefined, source: native ? 'native' : 'auto' });
  const settings = useMemo(() => exposureSettings(JSON.parse(analysisKey)), [analysisKey]);
  const token = mediaKey ? JSON.stringify([mediaKey, analysisKey]) : '';
  const { measured, lastFrame, failed } = useExposureMeasurement(media?.frame, kind, settings, token, baseKey, active);
  const display = measured ?? (expanded ? lastFrame : undefined);
  const result = display?.result;
  const rendered = useRef<{ token: string; canvas: HTMLCanvasElement }>(undefined);
  useLayoutEffect(() => {
    const node = canvas.current;
    if (!node || !measured || !active) return;
    let timer: number | undefined;
    const draw = () => {
      const displayEdge = expanded ? Math.ceil(Math.max(node.clientWidth, node.clientHeight) * window.devicePixelRatio) : 0;
      renderExposure(node, measured.frame.pixels, measured.result, kind, stored, !original,
        stored.animate && !original ? performance.now() / 80 : 0, Math.max(960, displayEdge));
      rendered.current = { token, canvas: node };
    };
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(node);
    if (stored.animate && kind === 'zebra' && !original && expanded) timer = window.setInterval(draw, 125);
    return () => { resize.disconnect(); window.clearInterval(timer); };
  }, [measured, kind, stored, original, expanded, active, token]);

  const current = result && cursor && (() => {
    const x = Math.min(result.width - 1, Math.floor(cursor.x * result.width));
    const y = Math.min(result.height - 1, Math.floor(cursor.y * result.height));
    const offset = y * result.width + x;
    return { x, y, valid: Boolean(result.flags[offset] & exposureFlags.valid), ire: result.signal[offset],
      stops: result.stopsFromGrey[offset], zone: result.profile.zones[result.ids[offset]]?.label,
      headroom: result.headroom?.[offset] };
  })();
  const picked = drag ?? stored.region;
  const time = display?.frame.time ?? media?.frame?.time;
  const status = !name ? emptyMessage : media?.error || (failed ? 'Exposure measurement failed.' :
    measured && result ? name + (time === undefined ? '' : ' · ' + videoFrameTime(time)) + ' · ' + result.width + ' × ' + result.height : 'Measuring ' + name + '…');
  const mismatch = result && kind === 'falseColor' && isArri(stored.falseProfile) && !result.profile.calibrated;
  const coverage = (value: number) => result?.summary.valid ? (100 * value / result.summary.valid).toFixed(1) + '%' : '—';

  function pointer(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    return { x: clamp((event.clientX - bounds.left) / bounds.width), y: clamp((event.clientY - bounds.top) / bounds.height) };
  }
  function settingsFile() {
    downloadExposure(kind + '-profile.json', new Blob([JSON.stringify({ schemaVersion: 1, kind, settings: stored }, null, 2)], { type: 'application/json' }));
  }
  function exportData(mode: 'stats' | 'maps' | 'image') {
    if (!result || !measured) return;
    const trace = {
      schemaVersion: 1, profileVersion: 'forge-exposure-1', kind, inputSamples: measured.input, method: result.profile.status,
      unit: result.profile.unit, source: { name, projectId, monitorId: id, versionId: source?.versionId, pipelineRevision: buffer?.key, frameTime: time },
      width: result.width, height: result.height, settings: stored, zoneLegend: result.profile.zones,
    };
    if (mode === 'image') {
      const node = rendered.current?.token === token ? rendered.current.canvas : undefined;
      node?.toBlob(blob => { if (blob) downloadExposure(kind + '-overlay.png', blob); });
    } else if (mode === 'maps') {
      downloadExposure(kind + '-maps.fem', exposureMapFile(result, trace));
    } else {
      downloadExposure(kind + '-statistics.json', new Blob([JSON.stringify({ ...trace, statistics: result.summary }, null, 2)], { type: 'application/json' }));
    }
  }

  const sourceStatus = <span className="space-scope-status exposure-status" role="status" title={status}>{status}</span>;
  const picture = result && <div className="exposure-picture alpha-checker" data-region-selection={select || undefined}
      style={{ '--exposure-aspect': result.width / result.height } as CSSProperties}
      onPointerDown={event => {
        if (!expanded || !select || event.button !== 0) return;
        start.current = pointer(event);
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        if (!expanded) return;
        const p = pointer(event); setCursor(p);
        if (start.current) setDrag(area(start.current, p));
      }}
      onPointerLeave={() => setCursor(undefined)}
      onPointerCancel={() => { start.current = undefined; setDrag(undefined); }}
      onPointerUp={event => {
        if (!start.current) return;
        const region = area(start.current, pointer(event));
        start.current = undefined; setDrag(undefined);
        if (region.width >= .002 && region.height >= .002) { set({ region }); setSelect(false); }
      }}>
      <canvas ref={canvas} role="img" aria-label={exposureLabels[kind] + ' overlay'} />
      {picked && <div className="exposure-roi" style={{ left: picked.x * 100 + '%', top: picked.y * 100 + '%',
        width: picked.width * 100 + '%', height: picked.height * 100 + '%' }} />}
    </div>;
  const compactStops = !expanded && kind === 'stopZone';
  const legend = result && <div className={'exposure-legend' + (compactStops ? ' exposure-legend-stops' : '')}
      role="group" aria-label="Exposure legend">
      {compactStops && <strong>Stops</strong>}
      {kind === 'zebra' ? stored.zebras.map((z, i) => z.enabled && <span key={i}><i style={{ background: z.color }} />
        Zebra {i + 1}{expanded && ' · ' + coverage(result.summary.zebras[i])}</span>)
        : result.profile.zones.map((z, i) => {
          const range = (z.low ?? '−∞') + ' to ' + (z.high ?? '∞') + ' ' + result.profile.unit;
          return <span key={i} title={z.label + ' · ' + range}><i style={{ background: z.color }} />
            {compactStops ? z.label.replace(/ stops$/, '') : z.label}{expanded && ' · ' + coverage(result.summary.zones[i])}</span>;
        })}
    </div>;

  if (!expanded) return <section className="exposure-monitor exposure-compact" aria-label={exposureLabels[kind]}>
    {sourceStatus}
    {picture}
    {legend}
  </section>;

  return <section className="exposure-monitor exposure-expanded" aria-label={exposureLabels[kind]}>
    <div className="space-scope-info exposure-info">
      {sourceStatus}
      {result && <span>{statusLabels[result.profile.status]} · {display?.input === 'linear' ? 'Scene-linear source'
        : display?.input === 'native' ? 'Declared native RGB' : 'Decoded display RGB'}</span>}
    </div>
    {mismatch && <p className="exposure-warning" role="status">The camera profile needs matching native LogC samples and a pre-LUT source. Showing signal zones.</p>}
    <div className="scope-controls exposure-toolbar" role="group" aria-label="Monitor controls">
      <button type="button" aria-pressed={original} disabled={!result} onClick={() => setOriginal(!original)}>Show source</button>
      <button type="button" aria-pressed={select} disabled={!result} onClick={() => setSelect(!select)}>Analysis area</button>
      {stored.region && <button type="button" onClick={() => { set({ region: undefined }); setSelect(false); }}>Full frame</button>}
      {source && video && <button type="button" aria-pressed={showVideo} onClick={() => setShowVideo(!showVideo)}>Video controls</button>}
      <button type="button" aria-expanded={panel === 'settings'} aria-controls={panelId}
        onClick={() => setPanel(panel === 'settings' ? undefined : 'settings')}>Monitor settings</button>
      <button type="button" aria-expanded={panel === 'statistics'} aria-controls={panelId} disabled={!result}
        onClick={() => setPanel(panel === 'statistics' ? undefined : 'statistics')}>Statistics and export</button>
    </div>
    <div className="exposure-workbench" data-panel={panel && (panel === 'settings' || result) ? panel : undefined}>
      <div className="exposure-stage">{picture || <span>{status}</span>}</div>
      {panel && (panel === 'settings' || result) && <aside className="exposure-sidebar" id={panelId}
        aria-label={panel === 'settings' ? 'Monitor settings' : 'Statistics and export'}>
        {panel === 'settings' ? <ExposureControls kind={kind} settings={stored} set={set} video={Boolean(video)}
          onExportSettings={settingsFile} /> : result && <>
          {legend}
          <dl className="exposure-stats">
            <dt>Pixels included / excluded</dt><dd>{result.summary.valid.toLocaleString()} / {result.summary.omitted.toLocaleString()}</dd>
            <dt>Min / mean / max ({result.profile.unit})</dt><dd>{n(result.summary.min)} / {n(result.summary.mean)} / {n(result.summary.max)}</dd>
            <dt>Approx. P1 / P50 / P99</dt><dd>{n(result.summary.p1)} / {n(result.summary.p50)} / {n(result.summary.p99)}</dd>
            <dt>High R / G / B</dt><dd>{result.summary.high.map(coverage).join(' / ')}</dd>
            <dt>Low R / G / B</dt><dd>{result.summary.low.map(coverage).join(' / ')}</dd>
            <dt>Any / all channels high</dt><dd>{coverage(result.summary.anyHigh)} / {coverage(result.summary.allHigh)}</dd>
            {kind === 'stopZone' && <><dt>Black / below / above palette</dt><dd>{[result.summary.black, result.summary.underPalette, result.summary.overPalette].map(coverage).join(' / ')}</dd></>}
            {result.headroom && <><dt>Near configured clipping limit</dt><dd>{coverage(result.summary.nearClip)}</dd></>}
            {stored.noise && result.profile.scene && <><dt>At configured noise floor</dt><dd>{coverage(result.summary.noise)}</dd></>}
          </dl>
          <div className="exposure-actions">
            <button type="button" disabled={!measured} onClick={() => exportData('stats')}>Save statistics</button>
            <button type="button" disabled={!measured} onClick={() => exportData('maps')}>Save measurement maps</button>
            <button type="button" disabled={!measured || original} onClick={() => exportData('image')}>Save overlay preview</button>
          </div>
        </>}
      </aside>}
    </div>
    {video && source && showVideo && <div className="exposure-video">
      <VideoPlayer {...source} format={video} name={source.asset.name} card active={active} transportOnly />
    </div>}
    <output className="exposure-readout" aria-label="Cursor values" aria-live="off">
      {current?.valid && <>Pixel {current.x}, {current.y} · {n(current.ire)} IRE · {n(current.stops)} stops
        {current.zone ? ' · ' + current.zone : ''}{current.headroom !== undefined ? ' · ' + n(current.headroom) + ' stops headroom' : ''}</>}
    </output>
  </section>;
}
