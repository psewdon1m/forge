import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent } from 'react';
import { exposureDefaults, exposureFlags, exposureLabels, exposureRegion, exposureSettings, isArri, measureExposure, monitorProfile,
  stopSpecialKey, stopSpecialLabels, type ExposureZone, type ExposureKind,
  type ExposurePixels, type ExposureResult, type ExposureSettings, type ExposureSummary } from './exposure-analysis';
import { ExposureControls, exposureCurves, exposureSpaces } from './exposure-controls';
import { downloadExposure, exposureMapFile, renderExposure } from './exposure-render';
import { getScopeMedia, loadScopePixels, readScopeMedia, scopeMediaKey, subscribeScopeMedia, trackScopeVideo, videoFrameTime,
  type ScopeBufferSource, type ScopeFrame, type ScopeSource } from './scope-media';
import type { Region } from './scope-analysis';
import { loadVideoScopeFrame, videoFormat, VideoPlayer } from './video-player';
import { requestExposureGpu, type ExposureGpu } from './exposure-gpu';
import { scopeAccelerationEnabled, scopeAccelerationVersion, subscribeScopeAcceleration } from './scope-device';

type Measured = { result: ExposureResult; frame: ScopeFrame; input: ExposurePixels['input']; token: string; sourceKey?: string };
export const exposurePixels = (frame: ScopeFrame): ExposurePixels => frame.exposure ?? {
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
type CursorState = { pinned?: Point; hover?: { owner: string; point: Point } };
const cursors = new Map<string, CursorState>();
const cursorListeners = new Map<string, Set<() => void>>();
function subscribeCursor(key: string, listener: () => void) {
  let listeners = cursorListeners.get(key);
  if (!listeners) { listeners = new Set(); cursorListeners.set(key, listeners); }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) cursorListeners.delete(key);
  };
}
function publishCursor(key: string, update: (previous: CursorState) => CursorState) {
  const previous = cursors.get(key);
  const current = update(previous ?? {});
  if (previous === current) return;
  cursors.delete(key);
  if (current.hover || current.pinned) cursors.set(key, current);
  if (cursors.size > 64) {
    for (const old of cursors.keys()) {
      if (!cursorListeners.has(old)) { cursors.delete(old); break; }
    }
  }
  cursorListeners.get(key)?.forEach(listener => listener());
}
const n = (value: number | null | undefined) => value === -Infinity ? '−∞' : value != null && Number.isFinite(value) ? value.toFixed(2) : '—';
const area = (a: Point, b: Point): Region => ({
  x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y),
});
const statusLabels = { camera_calibrated: 'Camera profile warning', relative_exposure: 'Scene-relative stops',
  display_relative: 'Display-relative stops', signal_only: 'Signal levels' } as const;
function zoneInterval(zone: ExposureZone, unit: string, includeHigh: boolean) {
  const format = (value: number) => Number(value.toFixed(5)).toString();
  if (zone.low === null && zone.high === null) return 'All ' + unit + ' values';
  if (zone.low === null) return '< ' + format(zone.high!) + ' ' + unit;
  if (zone.high === null) return '≥ ' + format(zone.low) + ' ' + unit;
  return '[' + format(zone.low) + ', ' + format(zone.high) + (includeHigh ? ']' : ')') + ' ' + unit;
}

export function ExposureMonitor({ id, projectId, kind, source, buffer, active = true, expanded = false,
  exposure, onExposureChange, emptyMessage = 'Connect one image or video' }: {
  id: string; projectId: string; kind: ExposureKind; source?: ScopeSource; buffer?: ScopeBufferSource;
  active?: boolean; expanded?: boolean; emptyMessage?: string;
  exposure?: ExposureSettings; onExposureChange?: (settings: ExposureSettings) => void | Promise<boolean>;
}) {
  const name = buffer?.name ?? source?.asset.name;
  const video = source?.asset.format && videoFormat(source.asset.format) ? source.asset.format : undefined;
  const savedSettings = useMemo(() => exposure ? exposureSettings(exposure) : exposureDefaults, [exposure]);
  const pendingSettings = useRef<ExposureSettings>(undefined);
  const [editingSettings, setEditingSettings] = useState<ExposureSettings>();
  const stored = editingSettings ?? savedSettings;
  useEffect(() => {
    if (editingSettings && exposure === editingSettings && pendingSettings.current === editingSettings) {
      pendingSettings.current = undefined;
      setEditingSettings(undefined);
    }
  }, [editingSettings, exposure]);
  function set(update: Partial<ExposureSettings> | ((settings: ExposureSettings) => Partial<ExposureSettings>)) {
    if (!onExposureChange) return;
    const previous = pendingSettings.current ?? savedSettings;
    const next = exposureSettings({ ...previous, ...(typeof update === 'function' ? update(previous) : update) });
    const saving = onExposureChange(next);
    if (!saving) return;
    pendingSettings.current = next;
    setEditingSettings(next);
    const finish = () => {
      if (pendingSettings.current !== next) return;
      pendingSettings.current = undefined;
      setEditingSettings(undefined);
    };
    void saving.then(saved => { if (!saved) finish(); }, finish);
  }
  const native = stored.source === 'native' && !video;
  const baseKey = source ? scopeMediaKey(source) : buffer?.key;
  const mediaKey = baseKey && (video ? baseKey : 'exposure:' + (native ? 'native:' : 'auto:') + baseKey);
  const subscribe = useCallback((listener: () => void) => mediaKey && active
    ? subscribeScopeMedia(mediaKey, listener) : () => {}, [mediaKey, active]);
  const get = useCallback(() => mediaKey && active ? getScopeMedia(mediaKey) : undefined, [mediaKey, active]);
  const media = useSyncExternalStore(subscribe, get);
  const canvas = useRef<HTMLCanvasElement>(null);
  const start = useRef<Point>(undefined);
  const panelId = useId();
  const listenCursor = useCallback((listener: () => void) => baseKey && active
    ? subscribeCursor(baseKey, listener) : () => {}, [baseKey, active]);
  const readCursor = useCallback(() => baseKey && active ? cursors.get(baseKey) : undefined, [baseKey, active]);
  const cursorState = useSyncExternalStore(listenCursor, readCursor);
  const cursor = cursorState?.pinned ?? cursorState?.hover?.point;
  const clearHover = useCallback(() => {
    if (baseKey) publishCursor(baseKey, current => current.hover?.owner === panelId ? { pinned: current.pinned } : current);
  }, [baseKey, panelId]);
  useEffect(() => clearHover, [clearHover, active]);
  const [drag, setDrag] = useState<Region>();
  const [select, setSelect] = useState(false);
  const [original, setOriginal] = useState(false);
  const [showVideo, setShowVideo] = useState(false);
  const [panel, setPanel] = useState<'settings' | 'statistics'>();
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');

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
    if (statisticsFallback) void window.forge?.project.reportMonitorBackend({ projectId, nodeId: id, pipeline, kind, backend: 'webgpu-statistics-failed' })
      .catch(() => {});
  }, [statisticsFallback, projectId, id, pipeline, kind]);
  const { measured, lastFrame, failed } = useExposureMeasurement(frame, kind, settings, token, baseKey,
    active && (!renderer && !waiting || Boolean(statisticsFallback)));
  useEffect(() => {
    if (active && failed) void window.forge?.project.reportMonitorBackend({
      projectId, nodeId: id, pipeline, kind, backend: 'exposure-measurement-failed',
    }).catch(() => {});
  }, [active, failed, projectId, id, pipeline, kind]);
  const cpuDisplay = measured ?? (expanded ? lastFrame : undefined);
  const gpuFrame = renderer && frame;
  const previewFrame = gpuFrame || cpuDisplay?.frame;
  const displayProfile = useMemo(() => monitorProfile(kind, 'display', settings), [kind, settings]);
  const profile = gpuFrame ? displayProfile : cpuDisplay?.result.profile;
  const dimensions = gpuFrame ? gpuFrame.pixels : cpuDisplay?.result;
  const summary = gpuFrame ? statistics?.summary ?? (statisticsFallback ? measured?.result.summary : undefined) : cpuDisplay?.result.summary;
  const statisticsTime = gpuFrame ? statistics?.time ?? (statisticsFallback ? measured?.frame.time : undefined) : cpuDisplay?.frame.time;
  const rendered = useRef<{ token: string; frame: ScopeFrame; canvas: HTMLCanvasElement; phase: number; maxEdge: number }>(undefined);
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
      const complete = () => {
        if (stopped) return;
        node.dataset.renderBackend = renderer ? 'gpu' : 'cpu';
        rendered.current = { token, frame: previewFrame, canvas: node, phase, maxEdge };
        const backend = renderer ? 'gpu' : reason;
        const entry = [projectId, id, backend].join(':');
        if (backend && recorded.current !== entry) {
          recorded.current = entry;
          void window.forge?.project.reportMonitorBackend({ projectId, nodeId: id, pipeline, kind, backend }).catch(() => {});
        }
      };
      if (renderer) gpuDraw.current = renderer.draw(node, previewFrame.pixels, kind, stored, !original, phase, maxEdge)
        .then(complete, error => { if (!stopped) failRender.current?.(error); })
        .finally(() => { gpuDraw.current = undefined; });
      else if (measured) {
        renderExposure(node, measured.frame.pixels, measured.result, kind, stored, !original, phase, maxEdge);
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

  const current = expanded && dimensions && cursor && (() => {
    const x = Math.min(dimensions.width - 1, Math.floor(cursor.x * dimensions.width));
    const y = Math.min(dimensions.height - 1, Math.floor(cursor.y * dimensions.height));
    let result = cpuDisplay?.result;
    let offset = y * dimensions.width + x;
    const { left, top, right, bottom } = exposureRegion(dimensions, settings.region);
    if (x < left || x >= right || y < top || y >= bottom) return { x, y, valid: false, outside: true };
    if (gpuFrame) {
      const data = gpuFrame.pixels.data.subarray(offset * 4, offset * 4 + 4);
      result = measureExposure(kind, { width: 1, height: 1, data, input: 'display' }, { ...settings, region: undefined });
      offset = 0;
    }
    if (!result) return;
    const flags = result.flags[offset];
    const special = stopSpecialKey(flags);
    const zone = special ? stopSpecialLabels[special] : result.profile.zones[result.ids[offset]]?.label;
    return { x, y, valid: Boolean(flags & exposureFlags.valid), ire: result.signal[offset],
      stops: result.stopsFromGrey[offset], zone, headroom: result.headroom?.[offset] };
  })();
  const selected = drag ?? stored.region;
  const picked = dimensions && selected && exposureRegion(dimensions, selected);
  const time = previewFrame?.time ?? frame?.time;
  const input = gpuFrame ? 'display' : cpuDisplay?.input;
  const status = !name ? emptyMessage : media?.error || (!renderer && failed ? 'Exposure measurement failed.' :
    (gpuFrame || measured) && dimensions ? name + (time === undefined ? '' : ' · ' + videoFrameTime(time)) + ' · ' + dimensions.width + ' × ' + dimensions.height : 'Measuring ' + name + '…');
  const mismatch = profile && kind === 'falseColor' && isArri(stored.falseProfile) && !profile.calibrated;
  const coverage = (value?: number) => summary?.valid && value !== undefined ? (100 * value / summary.valid).toFixed(4) + '%' : '—';
  const count = (value?: number) => value === undefined ? '—' : value.toLocaleString() + ' px · ' + coverage(value);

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
      { frame: previewFrame, phase: 0, maxEdge: Math.max(960, Math.ceil(Math.max(node.clientWidth, node.clientHeight) * window.devicePixelRatio)) };
    setExportError('');
    setExporting(true);
    try {
      const result = measured?.frame === snapshot.frame ? measured.result : await measureForExport(snapshot.frame, kind, settings);
      const trace = {
        schemaVersion: 1, profileVersion: 'forge-exposure-2', kind, inputSamples: exposurePixels(snapshot.frame).input, method: result.profile.status,
        unit: result.profile.unit, source: { name, projectId, monitorId: id, versionId: source?.versionId, pipelineRevision: buffer?.key, frameTime: snapshot.frame.time },
        width: result.width, height: result.height, settings: stored, zoneLegend: result.profile.zones,
        analysisSpace: result.profile.analysisSpace, analysisRegion: exposureRegion(result, settings.region),
        rules: { roiEndExclusive: true, zoneLowerInclusive: true, zoneUpperExclusive: true, lastStopUpperInclusive: true,
          zebraLimitsInclusive: true, zebraOutsideLimitsExclusive: true, zebraPeriodUnit: 'sourcePixels', zebraOverlayOrder: [1, 2],
          boundaryChannels: 'any RGB channel at normalized code 0 or 1' },
      };
      if (mode === 'image') {
        const output = document.createElement('canvas');
        renderExposure(output, snapshot.frame.pixels, result, kind, stored, true, snapshot.phase, snapshot.maxEdge);
        const blob = await new Promise<Blob | null>(resolve => output.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('Exposure PNG encoding failed.');
        downloadExposure(kind + '-overlay.png', blob);
      } else if (mode === 'maps') {
        downloadExposure(kind + '-maps.fem', exposureMapFile(result, trace));
      } else {
        downloadExposure(kind + '-statistics.json', new Blob([JSON.stringify({ ...trace, statistics: result.summary }, null, 2)], { type: 'application/json' }));
      }
    } catch {
      setExportError('Exposure export failed.');
      void window.forge?.project.reportMonitorBackend({
        projectId, nodeId: id, pipeline, kind, backend: 'exposure-export-failed',
      }).catch(() => {});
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
        const p = pointer(event);
        if (baseKey) publishCursor(baseKey, state => state.pinned ? state : { hover: { owner: panelId, point: p } });
        if (start.current) setDrag(area(start.current, p));
      }}
      onPointerLeave={clearHover}
      onPointerCancel={() => { start.current = undefined; setDrag(undefined); clearHover(); }}
      onPointerUp={event => {
        if (!expanded || event.button !== 0) return;
        const p = pointer(event);
        if (start.current) {
          const { left, top, right, bottom } = exposureRegion(dimensions, area(start.current, p));
          start.current = undefined; setDrag(undefined);
          set({ region: { x: left / dimensions.width, y: top / dimensions.height,
            width: (right - left) / dimensions.width, height: (bottom - top) / dimensions.height } });
          setSelect(false);
        } else if (!select && baseKey) {
          publishCursor(baseKey, state => state.pinned ? { hover: { owner: panelId, point: p } } : { pinned: p });
        }
      }}>
      <canvas key={renderer ? 'gpu' : 'cpu'} ref={canvas} role="img" data-render-reason={reason} aria-label={exposureLabels[kind] + ' overlay'} />
      {picked && <div className="exposure-roi" style={{ left: picked.left / dimensions.width * 100 + '%', top: picked.top / dimensions.height * 100 + '%',
        width: (picked.right - picked.left) / dimensions.width * 100 + '%', height: (picked.bottom - picked.top) / dimensions.height * 100 + '%' }} />}
      {cursor && <div className="exposure-cursor" data-pinned={Boolean(cursorState?.pinned)} style={{
        left: (Math.min(dimensions.width - 1, Math.floor(cursor.x * dimensions.width)) + .5) / dimensions.width * 100 + '%',
        top: (Math.min(dimensions.height - 1, Math.floor(cursor.y * dimensions.height)) + .5) / dimensions.height * 100 + '%',
      }} />}
    </div> : <div className="exposure-picture exposure-picture-empty" role="img" aria-label={exposureLabels[kind] + ' monitor (no signal)'} />;
  const compactStops = !expanded && kind === 'stopZone';
  const legend = profile && <div className={'exposure-legend' + (compactStops ? ' exposure-legend-stops' : '')}
      role="group" aria-label="Exposure legend">
      {compactStops && <strong>Stops</strong>}
      {kind === 'zebra' ? stored.zebras.map((z, i) => z.enabled && <span key={i}><i style={{ background: z.color }} />
        Zebra {i + 1}{expanded && ' · ' + count(summary?.zebras[i])}</span>)
        : profile.zones.map((z, i) => {
          const range = zoneInterval(z, profile.unit, kind === 'stopZone' && i === profile.zones.length - 1);
          return <span key={i} title={z.label + ' · ' + range}><i style={{ background: z.color }} />
            {compactStops ? z.label.replace(/ stops$/, '') : z.label}{expanded && ' · ' + range + ' · ' + count(summary?.zones[i])}</span>;
        })}
      {kind === 'falseColor' && expanded && <span>Unmapped · {count(summary?.unmapped)}</span>}
      {kind === 'stopZone' && <div className="exposure-special-legend">
        {([
          ['black', summary?.black, 'Black'],
          ['below', summary?.underPalette, 'Below'],
          ['above', summary?.overPalette, 'Above'],
        ] as const).map(([key, total, short]) => <span key={key} title={stopSpecialLabels[key]}>
          <i style={{ background: stored.stopSpecial[key] }} />{expanded ? stopSpecialLabels[key] + ' · ' + count(total) : short}
        </span>)}
      </div>}
    </div>;

  if (!expanded) return <section className="exposure-monitor exposure-compact" aria-label={exposureLabels[kind]}>
    {sourceStatus}
    {picture}
    {legend}
  </section>;

  return <section className="exposure-monitor exposure-expanded" aria-label={exposureLabels[kind]}>
    <div className="space-scope-info exposure-info">
      {sourceStatus}
      {profile && <span title={profile.calibrated ? 'Camera profile uses Rec.709 signal weights; linear statistics use declared RGB primaries.' : undefined}>
        {statusLabels[profile.status]} · {input === 'linear' ? 'Scene-linear source'
          : input === 'native' ? 'Declared native RGB' : 'Decoded display RGB'} · {exposureSpaces[profile.analysisSpace.signalPrimaries]}
        {' · ' + exposureCurves[profile.analysisSpace.signalTransfer] + ' · ' + (profile.analysisSpace.range === 'full' ? 'Full range' : 'Legal range')}
        {input === 'linear' && ' · linear luminance'}{profile.calibrated && ' · linear ' + exposureSpaces[profile.analysisSpace.linearPrimaries]}
      </span>}
    </div>
    {mismatch && <p className="exposure-warning" role="status">The camera profile needs matching native LogC samples and a pre-LUT source. Showing signal zones.</p>}
    <div className="scope-controls exposure-toolbar" role="group" aria-label="Monitor controls">
      <button type="button" aria-pressed={original} disabled={!dimensions} onClick={() => setOriginal(!original)}>Show source</button>
      <button type="button" aria-pressed={select} disabled={!dimensions} onClick={() => setSelect(!select)}>Analysis area</button>
      {stored.region && <button type="button" onClick={() => { set({ region: undefined }); setSelect(false); }}>Full frame</button>}
      {cursorState?.pinned && <button type="button" onClick={() => { if (baseKey) publishCursor(baseKey, () => ({})); }}>Clear pinned pixel</button>}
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
        {panel === 'settings' ? <ExposureControls kind={kind} settings={stored} set={set} video={Boolean(video)} scene={Boolean(profile?.scene)}
          onExportSettings={settingsFile} /> : profile && <>
          {legend}
          {summary ? <dl className="exposure-stats" data-statistics-backend={statistics?.summary ? 'gpu' : 'cpu'}>
            {statisticsTime !== undefined && statisticsTime !== time && <><dt>Frame</dt><dd>{videoFrameTime(statisticsTime)}</dd></>}
            <dt>Pixels included / excluded</dt><dd>{summary.valid.toLocaleString()} / {summary.omitted.toLocaleString()}</dd>
            <dt>Outside area / excluded inside area</dt><dd>{summary.outsideRegion.toLocaleString()} / {summary.excludedInRegion.toLocaleString()}</dd>
            {stored.region && picked && <><dt>Analysis bounds (px)</dt><dd>{picked.left}, {picked.top} · {picked.right - picked.left} × {picked.bottom - picked.top}</dd></>}
            <dt>{kind === 'stopZone' ? 'Measured finite' : 'Signal'} min / mean / max ({profile.unit})</dt><dd>{n(summary.min)} / {n(summary.mean)} / {n(summary.max)}</dd>
            <dt>Approx. P1 / P50 / P99</dt><dd>{n(summary.p1)} / {n(summary.p50)} / {n(summary.p99)}</dd>
            <dt>Signal limits · Y′ outside low / high</dt><dd>{coverage(summary.signalBelow)} / {coverage(summary.signalAbove)}</dd>
            <dt>RGB at or above high limits</dt><dd>{summary.high.map(coverage).join(' / ')}</dd>
            <dt>RGB at or below low limits</dt><dd>{summary.low.map(coverage).join(' / ')}</dd>
            <dt>Any / all channels high</dt><dd>{coverage(summary.anyHigh)} / {coverage(summary.allHigh)}</dd>
            <dt>Boundary saturation · any RGB at 0% / 100% code</dt><dd>{coverage(summary.boundaryLow)} / {coverage(summary.boundaryHigh)}</dd>
            {kind === 'stopZone' && <>
              <dt>Palette floor / ceiling (stops)</dt><dd>{n(stored.stopPalette[0].value)} / {n(stored.stopPalette.at(-1)!.value)}</dd>
              {summary.undefinedStops > 0 && <><dt>Other undefined EV</dt><dd>{count(summary.undefinedStops)}</dd></>}
            </>}
            {profile.scene && stored.clip && <>
              <dt>Known source clipping · at or above reference</dt><dd>{count(summary.sourceClipped)}</dd>
              <dt>Within ⅔ stop of reference or above</dt><dd>{coverage(summary.nearClip)}</dd>
            </>}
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
      {current && <>Pixel {current.x}, {current.y}{cursorState?.pinned ? ' · Pinned' : ''}
        {current.valid ? <> · {n(current.ire)} IRE · {current.stops === -Infinity ? stopSpecialLabels.black
          : Number.isFinite(current.stops) ? n(current.stops) + ' stops' : 'EV undefined'}
          {current.zone && current.stops !== -Infinity ? ' · ' + current.zone : ''}
          {current.headroom !== undefined && Number.isFinite(current.headroom) ? ' · ' + n(current.headroom) + ' stops headroom' : ''}</>
          : current.outside ? ' · Outside analysis area' : ' · Excluded sample'}</>}
    </output>
  </section>;
}
