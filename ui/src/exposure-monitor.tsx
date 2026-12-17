import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent } from 'react';
import { exposureDefaults, exposureFlags, exposureLabels, exposureRegion, exposureSettings, isArri, measureExposure, monitorProfile, type ExposureKind,
  type ExposurePixels, type ExposureResult, type ExposureSettings, type ExposureSummary } from './exposure-analysis';
import { ExposureControls } from './exposure-controls';
import { downloadExposure, exposureMapFile, renderExposure } from './exposure-render';
import { getScopeMedia, loadScopePixels, readScopeMedia, scopeMediaKey, subscribeScopeMedia, trackScopeVideo, videoFrameTime,
  type ScopeBufferSource, type ScopeFrame, type ScopeSource } from './scope-media';
import type { Region } from './scope-analysis';
import { loadVideoScopeFrame, videoFormat, VideoPlayer } from './video-player';
import { requestExposureGpu, type ExposureGpu } from './exposure-gpu';
import { scopeAccelerationEnabled, scopeAccelerationVersion, subscribeScopeAcceleration } from './scope-device';

type Measured = { result: ExposureResult; frame: ScopeFrame; input: ExposurePixels['input']; token: string; sourceKey?: string };
const exposurePixels = (frame: ScopeFrame): ExposurePixels => frame.exposure ?? {
  width: frame.pixels.width, height: frame.pixels.height, data: frame.pixels.data, input: 'display',
};

function measureForExport(frame: ScopeFrame, kind: ExposureKind, settings: ExposureSettings): Promise<ExposureResult> {
  const pixels = exposurePixels(frame);
  let worker: Worker;
  try { worker = new Worker(new URL('./exposure-worker.ts', import.meta.url), { type: 'module' }); }
  catch { return Promise.resolve().then(() => measureExposure(kind, pixels, settings)); }
  return new Promise((resolve, reject) => {
    const fail = () => { worker.terminate(); reject(new Error('Exposure export could not be measured.')); };
    worker.onerror = worker.onmessageerror = fail;
    worker.onmessage = event => {
      if (!event.data.result) { fail(); return; }
      worker.terminate();
      resolve(event.data.result as ExposureResult);
    };
    worker.postMessage({ kind, settings, pixels });
  });
}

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
      const pixels = exposurePixels(processing);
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
      worker.onerror = worker.onmessageerror = () => {
        worker?.terminate();
        worker = undefined;
        const frame = processing;
        processing = undefined;
        pending ??= frame;
        dispatch();
      };
    }
    ask.current = current => { pending = current; dispatch(); };
    return () => { ended = true; worker?.terminate(); ask.current = undefined; };
  }, [token, sourceKey, active, kind, settings]);
  useEffect(() => { if (frame) ask.current?.(frame); }, [frame, token, kind, settings, active]);
  return { measured: reply?.token === token ? reply : undefined, lastFrame: sourceKey && reply?.sourceKey === sourceKey ? reply : undefined, failed: failed === token };
}

function useExposureRenderer(frame: ScopeFrame | undefined, active: boolean, sourceKey: string | undefined) {
  const generation = useSyncExternalStore(subscribeScopeAcceleration, scopeAccelerationVersion);
  const [available, setAvailable] = useState<{ generation: number; renderer?: ExposureGpu }>();
  const [failed, setFailed] = useState<{ renderer: ExposureGpu; sourceKey?: string }>();
  const eligible = Boolean(active && frame && !frame.exposure && frame.pixels.width * frame.pixels.height >= 65_536);
  const enabled = eligible && scopeAccelerationEnabled();
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const timer = window.setTimeout(() => {
      if (current) setAvailable({ generation });
    }, 300);
    void requestExposureGpu().then(renderer => {
      window.clearTimeout(timer);
      if (current) setAvailable({ generation, renderer });
    });
    return () => { current = false; window.clearTimeout(timer); };
  }, [enabled, generation]);

  if (!eligible) return { reason: frame?.exposure ? 'source-precision' : 'small-frame' };
  if (!enabled) return { reason: 'acceleration-disabled' };
  if (available?.generation !== generation) return { waiting: true };
  const renderer = available.renderer;
  if (!renderer) return { reason: 'webgpu-unavailable' };
  if (failed?.renderer === renderer && failed.sourceKey === sourceKey) return { reason: 'webgpu-render-failed' };
  if (!frame || !renderer.fits(frame.pixels)) return { reason: 'webgpu-buffer-limit' };
  return { renderer, fallback: (error: unknown) => {
    console.debug('Exposure Monitor · CPU fallback during WebGPU rendering', error);
    setFailed({ renderer, sourceKey });
  } };
}

function useExposureStatistics(renderer: ExposureGpu | undefined, frame: ScopeFrame | undefined,
  kind: ExposureKind, settings: ExposureSettings, token: string, active: boolean) {
  const [reply, setReply] = useState<{ renderer: ExposureGpu; token: string; summary?: ExposureSummary; time?: number }>();
  const ask = useRef<(frame: ScopeFrame) => void>(undefined);
  useEffect(() => {
    if (!renderer || !active) return;
    let pending: ScopeFrame | undefined;
    let busy = false;
    let stopped = false;
    const collect = async () => {
      busy = true;
      while (!stopped && pending) {
        const current = pending;
        pending = undefined;
        try {
          const summary = await renderer.statistics(current.pixels, kind, settings);
          if (!stopped) setReply({ renderer, token, summary, time: current.time });
        } catch (error) {
          if (!stopped) {
            console.debug('Exposure Monitor · CPU fallback for statistics', error);
            setReply({ renderer, token });
          }
          stopped = true;
          break;
        }
      }
      busy = false;
    };
    ask.current = next => {
      if (stopped) return;
      pending = next;
      if (!busy) void collect();
    };
    return () => { stopped = true; ask.current = undefined; };
  }, [renderer, kind, settings, token, active]);
  useEffect(() => { if (frame) ask.current?.(frame); }, [renderer, frame, token, active]);
  return active && reply?.renderer === renderer && reply?.token === token ? reply : undefined;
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
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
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
  const frame = media?.frame;
  const { renderer, waiting, reason, fallback } = useExposureRenderer(frame, active, baseKey);
  const failRender = useRef(fallback);
  failRender.current = fallback;
  const statistics = useExposureStatistics(renderer, frame, kind, settings, token, active && panel === 'statistics');
  const statisticsFallback = statistics && !statistics.summary;
  const pipeline = Boolean(buffer || source?.viewer);
  useEffect(() => {
    if (statisticsFallback) void window.forge?.project.reportMonitorBackend({ projectId, nodeId: id, pipeline, backend: 'webgpu-statistics-failed' })
      .catch(() => {});
  }, [statisticsFallback, projectId, id, pipeline]);
  const { measured, lastFrame, failed } = useExposureMeasurement(frame, kind, settings, token, baseKey,
    active && (!renderer && !waiting || Boolean(statisticsFallback)));
  const cpuDisplay = measured ?? (expanded ? lastFrame : undefined);
  const gpuFrame = renderer && frame;
  const previewFrame = gpuFrame || cpuDisplay?.frame;
  const displayProfile = useMemo(() => monitorProfile(kind, 'display', settings), [kind, settings]);
  const profile = gpuFrame ? displayProfile : cpuDisplay?.result.profile;
  const dimensions = gpuFrame ? gpuFrame.pixels : cpuDisplay?.result;
  const summary = gpuFrame ? statistics?.summary ?? (statisticsFallback ? measured?.result.summary : undefined) : cpuDisplay?.result.summary;
  const statisticsTime = gpuFrame ? statistics?.time ?? (statisticsFallback ? measured?.frame.time : undefined) : cpuDisplay?.frame.time;
  const rendered = useRef<{ token: string; frame: ScopeFrame; canvas: HTMLCanvasElement; phase: number; maxEdge: number; cssWidth: number }>(undefined);
  const recorded = useRef<string>(undefined);
  const gpuDraw = useRef<Promise<void>>(undefined);
  useLayoutEffect(() => {
    const node = canvas.current;
    if (!node || !previewFrame || !active || !renderer && !measured) return;
    let timer: number | undefined;
    let animation = 0;
    let stopped = false;
    const draw = () => {
      if (stopped) return;
      if (renderer && gpuDraw.current) { void gpuDraw.current.then(schedule); return; }
      const displayEdge = expanded ? Math.ceil(Math.max(node.clientWidth, node.clientHeight) * window.devicePixelRatio) : 0;
      const maxEdge = Math.max(960, displayEdge);
      const phase = stored.animate && !original ? performance.now() / 80 : 0;
      const cssWidth = node.clientWidth;
      const complete = () => {
        if (stopped) return;
        node.dataset.renderBackend = renderer ? 'gpu' : 'cpu';
        rendered.current = { token, frame: previewFrame, canvas: node, phase, maxEdge, cssWidth };
        const backend = renderer ? 'gpu' : reason;
        const entry = [projectId, id, backend].join(':');
        if (backend && recorded.current !== entry) {
          recorded.current = entry;
          void window.forge?.project.reportMonitorBackend({ projectId, nodeId: id, pipeline, backend }).catch(() => {});
        }
      };
      if (renderer) gpuDraw.current = renderer.draw(node, previewFrame.pixels, kind, stored, !original, phase, maxEdge, cssWidth)
        .then(complete, error => { if (!stopped) failRender.current?.(error); })
        .finally(() => { gpuDraw.current = undefined; });
      else if (measured) {
        renderExposure(node, measured.frame.pixels, measured.result, kind, stored, !original, phase, maxEdge, cssWidth);
        complete();
      }
    };
    const schedule = () => {
      if (stopped) return;
      window.cancelAnimationFrame(animation);
      animation = window.requestAnimationFrame(draw);
    };
    draw();
    const resize = new ResizeObserver(schedule);
    resize.observe(node);
    if (stored.animate && kind === 'zebra' && !original && expanded) timer = window.setInterval(schedule, 125);
    return () => {
      stopped = true;
      resize.disconnect();
      window.clearInterval(timer);
      window.cancelAnimationFrame(animation);
    };
  }, [renderer, previewFrame, measured, kind, stored, original, expanded, active, token, projectId, id, pipeline, reason]);

  const current = dimensions && cursor && (() => {
    const x = Math.min(dimensions.width - 1, Math.floor(cursor.x * dimensions.width));
    const y = Math.min(dimensions.height - 1, Math.floor(cursor.y * dimensions.height));
    let result = cpuDisplay?.result;
    let offset = y * dimensions.width + x;
    if (gpuFrame) {
      const { left, top, right, bottom } = exposureRegion(dimensions, settings.region);
      if (x < left || x >= right || y < top || y >= bottom) return;
      const data = gpuFrame.pixels.data.subarray(offset * 4, offset * 4 + 4);
      result = measureExposure(kind, { width: 1, height: 1, data, input: 'display' }, { ...settings, region: undefined });
      offset = 0;
    }
    if (!result) return;
    return { x, y, valid: Boolean(result.flags[offset] & exposureFlags.valid), ire: result.signal[offset],
      stops: result.stopsFromGrey[offset], zone: result.profile.zones[result.ids[offset]]?.label, headroom: result.headroom?.[offset] };
  })();
  const picked = drag ?? stored.region;
  const time = previewFrame?.time ?? frame?.time;
  const input = gpuFrame ? 'display' : cpuDisplay?.input;
  const status = !name ? emptyMessage : media?.error || (!renderer && failed ? 'Exposure measurement failed.' :
    (gpuFrame || measured) && dimensions ? name + (time === undefined ? '' : ' · ' + videoFrameTime(time)) + ' · ' + dimensions.width + ' × ' + dimensions.height : 'Measuring ' + name + '…');
  const mismatch = profile && kind === 'falseColor' && isArri(stored.falseProfile) && !profile.calibrated;
  const coverage = (value?: number) => summary?.valid && value !== undefined ? (100 * value / summary.valid).toFixed(1) + '%' : '—';

  function pointer(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    return { x: clamp((event.clientX - bounds.left) / bounds.width), y: clamp((event.clientY - bounds.top) / bounds.height) };
  }
  function settingsFile() {
    downloadExposure(kind + '-profile.json', new Blob([JSON.stringify({ schemaVersion: 1, kind, settings: stored }, null, 2)], { type: 'application/json' }));
  }
  async function exportData(mode: 'stats' | 'maps' | 'image') {
    const node = canvas.current;
    if (!node || !previewFrame || exporting) return;
    const saved = rendered.current;
    const snapshot = saved?.token === token && saved.canvas === node ? saved :
      { frame: previewFrame, phase: 0, maxEdge: Math.max(960, Math.ceil(Math.max(node.clientWidth, node.clientHeight) * window.devicePixelRatio)), cssWidth: node.clientWidth };
    setExportError('');
    setExporting(true);
    try {
      const result = measured?.frame === snapshot.frame ? measured.result : await measureForExport(snapshot.frame, kind, settings);
      const trace = {
        schemaVersion: 1, profileVersion: 'forge-exposure-1', kind, inputSamples: exposurePixels(snapshot.frame).input, method: result.profile.status,
        unit: result.profile.unit, source: { name, projectId, monitorId: id, versionId: source?.versionId, pipelineRevision: buffer?.key, frameTime: snapshot.frame.time },
        width: result.width, height: result.height, settings: stored, zoneLegend: result.profile.zones,
      };
      if (mode === 'image') {
        const output = document.createElement('canvas');
        renderExposure(output, snapshot.frame.pixels, result, kind, stored, true, snapshot.phase, snapshot.maxEdge, snapshot.cssWidth);
        output.toBlob(blob => { if (blob) downloadExposure(kind + '-overlay.png', blob); });
      } else if (mode === 'maps') {
        downloadExposure(kind + '-maps.fem', exposureMapFile(result, trace));
      } else {
        downloadExposure(kind + '-statistics.json', new Blob([JSON.stringify({ ...trace, statistics: result.summary }, null, 2)], { type: 'application/json' }));
      }
    } catch {
      setExportError('Exposure export failed.');
    } finally {
      setExporting(false);
    }
  }

  const sourceStatus = <span className="space-scope-status exposure-status" role="status" title={status}>{status}</span>;
  const picture = dimensions ? <div className="exposure-picture alpha-checker" data-region-selection={select || undefined}
      style={{ '--exposure-aspect': dimensions.width / dimensions.height } as CSSProperties}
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
      <canvas key={renderer ? 'gpu' : 'cpu'} ref={canvas} role="img" data-render-reason={reason} aria-label={exposureLabels[kind] + ' overlay'} />
      {picked && <div className="exposure-roi" style={{ left: picked.x * 100 + '%', top: picked.y * 100 + '%',
        width: picked.width * 100 + '%', height: picked.height * 100 + '%' }} />}
    </div> : <div className="exposure-picture exposure-picture-empty" role="img" aria-label={exposureLabels[kind] + ' monitor (no signal)'} />;
  const compactStops = !expanded && kind === 'stopZone';
  const legend = profile && <div className={'exposure-legend' + (compactStops ? ' exposure-legend-stops' : '')}
      role="group" aria-label="Exposure legend">
      {compactStops && <strong>Stops</strong>}
      {kind === 'zebra' ? stored.zebras.map((z, i) => z.enabled && <span key={i}><i style={{ background: z.color }} />
        Zebra {i + 1}{expanded && ' · ' + coverage(summary?.zebras[i])}</span>)
        : profile.zones.map((z, i) => {
          const range = (z.low ?? '−∞') + ' to ' + (z.high ?? '∞') + ' ' + profile.unit;
          return <span key={i} title={z.label + ' · ' + range}><i style={{ background: z.color }} />
            {compactStops ? z.label.replace(/ stops$/, '') : z.label}{expanded && ' · ' + coverage(summary?.zones[i])}</span>;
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
      {profile && <span>{statusLabels[profile.status]} · {input === 'linear' ? 'Scene-linear source'
        : input === 'native' ? 'Declared native RGB' : 'Decoded display RGB'}</span>}
    </div>
    {mismatch && <p className="exposure-warning" role="status">The camera profile needs matching native LogC samples and a pre-LUT source. Showing signal zones.</p>}
    <div className="scope-controls exposure-toolbar" role="group" aria-label="Monitor controls">
      <button type="button" aria-pressed={original} disabled={!dimensions} onClick={() => setOriginal(!original)}>Show source</button>
      <button type="button" aria-pressed={select} disabled={!dimensions} onClick={() => setSelect(!select)}>Analysis area</button>
      {stored.region && <button type="button" onClick={() => { set({ region: undefined }); setSelect(false); }}>Full frame</button>}
      {source && video && <button type="button" aria-pressed={showVideo} onClick={() => setShowVideo(!showVideo)}>Video controls</button>}
      <button type="button" aria-expanded={panel === 'settings'} aria-controls={panelId}
        onClick={() => setPanel(panel === 'settings' ? undefined : 'settings')}>Monitor settings</button>
      <button type="button" aria-expanded={panel === 'statistics'} aria-controls={panelId} disabled={!dimensions}
        onClick={() => setPanel(panel === 'statistics' ? undefined : 'statistics')}>Statistics and export</button>
    </div>
    <div className="exposure-workbench" data-panel={panel && (panel === 'settings' || dimensions) ? panel : undefined}>
      <div className="exposure-stage">{picture}</div>
      {panel && (panel === 'settings' || dimensions) && <aside className="exposure-sidebar" id={panelId}
        aria-label={panel === 'settings' ? 'Monitor settings' : 'Statistics and export'}>
        {panel === 'settings' ? <ExposureControls kind={kind} settings={stored} set={set} video={Boolean(video)}
          onExportSettings={settingsFile} /> : profile && <>
          {legend}
          {summary ? <dl className="exposure-stats" data-statistics-backend={statistics?.summary ? 'gpu' : 'cpu'}>
            {statisticsTime !== undefined && statisticsTime !== time && <><dt>Frame</dt><dd>{videoFrameTime(statisticsTime)}</dd></>}
            <dt>Pixels included / excluded</dt><dd>{summary.valid.toLocaleString()} / {summary.omitted.toLocaleString()}</dd>
            <dt>Min / mean / max ({profile.unit})</dt><dd>{n(summary.min)} / {n(summary.mean)} / {n(summary.max)}</dd>
            <dt>Approx. P1 / P50 / P99</dt><dd>{n(summary.p1)} / {n(summary.p50)} / {n(summary.p99)}</dd>
            <dt>High R / G / B</dt><dd>{summary.high.map(coverage).join(' / ')}</dd>
            <dt>Low R / G / B</dt><dd>{summary.low.map(coverage).join(' / ')}</dd>
            <dt>Any / all channels high</dt><dd>{coverage(summary.anyHigh)} / {coverage(summary.allHigh)}</dd>
            {kind === 'stopZone' && <><dt>Black / below / above palette</dt><dd>{[summary.black, summary.underPalette, summary.overPalette].map(coverage).join(' / ')}</dd></>}
            {profile.scene && stored.clip && <><dt>Near configured clipping limit</dt><dd>{coverage(summary.nearClip)}</dd></>}
            {stored.noise && profile.scene && <><dt>At configured noise floor</dt><dd>{coverage(summary.noise)}</dd></>}
          </dl> : <p className="exposure-warning" role="status">Measuring statistics…</p>}
          <div className="exposure-actions">
            <button type="button" disabled={!previewFrame || exporting} onClick={() => void exportData('stats')}>Save statistics</button>
            <button type="button" disabled={!previewFrame || exporting} onClick={() => void exportData('maps')}>Save measurement maps</button>
            <button type="button" disabled={!previewFrame || exporting || original} onClick={() => void exportData('image')}>Save overlay preview</button>
          </div>
          {exportError && <p role="alert">{exportError}</p>}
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
