import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react';
import { firstWavelength, smoothWavelengthBands, wavelengthBins, wavelengthClass, wavelengthColor, wavelengthStep,
  type WavelengthOptions } from './wavelength-analysis';
import { requestWavelengthAnalysis } from './wavelength-gpu';
import { scopeAccelerationVersion, subscribeScopeAcceleration } from './scope-device';
import { videoFrameTime } from './scope-media';

type Measurement = Awaited<ReturnType<typeof requestWavelengthAnalysis>>;
const spectralColors = ['#a985ff', '#7867ff', '#48a8ff', '#4de2bb', '#96e059', '#f2df58', '#fca053', '#f76a60', '#d96386'];
const number = new Intl.NumberFormat();
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });
const lastWavelength = firstWavelength + (wavelengthBins - 1) * wavelengthStep;

export function WavelengthPlot({ pixels, sourceKey, time, expanded, projectId, id, pipeline, options, smooth, inspected }: {
  pixels?: ImageData; sourceKey?: string; time?: number; expanded: boolean; projectId: string; id: string; pipeline: boolean;
  options: WavelengthOptions; smooth: boolean; inspected?: { x: number; y: number };
}) {
  const output = useRef<HTMLCanvasElement>(null);
  const [cursor, setCursor] = useState<number>();
  const generation = useSyncExternalStore(subscribeScopeAcceleration, scopeAccelerationVersion);
  const [result, setResult] = useState<{ sourceKey?: string; options: WavelengthOptions; measurement?: Measurement; time?: number }>();
  const enqueue = useRef<(frame: ImageData, time?: number) => void>(undefined);
  useEffect(() => {
    let stopped = false;
    let working = false;
    let pending: { pixels: ImageData; time?: number } | undefined;
    async function measure() {
      working = true;
      while (!stopped && pending) {
        const frame = pending;
        pending = undefined;
        try {
          const measurement = await requestWavelengthAnalysis(frame.pixels, options);
          if (!stopped) setResult({ sourceKey, options, measurement, time: frame.time });
        } catch {
          if (!stopped) setResult({ sourceKey, options, time: frame.time });
        }
      }
      working = false;
    }
    enqueue.current = (frame, time) => {
      pending = { pixels: frame, time };
      if (!working) void measure();
    };
    return () => { stopped = true; enqueue.current = undefined; };
  }, [sourceKey, generation, options]);
  useEffect(() => {
    if (pixels) enqueue.current?.(pixels, time);
  }, [pixels, sourceKey, generation, options, time]);
  const current = pixels && result?.sourceKey === sourceKey && result?.options === options ? result : undefined;
  const measurement = current?.measurement;
  const backend = measurement?.backend;
  const diagnosticBackend = backend === 'gpu' ? 'wavelength-gpu' : options.mode === 'exact' && current
    ? measurement ? 'wavelength-exact' : 'wavelength-exact-failed' : undefined;
  useEffect(() => {
    if (diagnosticBackend) void window.forge?.project.reportMonitorBackend({
      projectId, nodeId: id, pipeline, kind: 'wavelength', backend: diagnosticBackend,
    }).catch(() => {});
  }, [diagnosticBackend, projectId, id, pipeline]);
  const data = measurement?.distribution;
  const rawBands = data?.weights ?? data?.counts;
  const bands = useMemo(() => rawBands && smooth ? smoothWavelengthBands(rawBands) : rawBands, [rawBands, smooth]);
  const denominator = (data?.weights ? data.weightTotal : data?.total) || 0;
  const left = expanded ? 58 : 26;
  const right = expanded ? 18 : 9;
  const top = expanded ? 22 : 10;
  const bottom = expanded ? 43 : 21;

  useLayoutEffect(() => {
    const canvas = output.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const draw = () => {
      const width = canvas.clientWidth, height = canvas.clientHeight;
      if (width <= left + right || height <= top + bottom) return;
      const dpr = Math.max(expanded ? 1 : 2, window.devicePixelRatio);
      const pixelsWide = Math.round(width * dpr), pixelsHigh = Math.round(height * dpr);
      if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
      if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const chartWidth = width - left - right, chartHeight = height - top - bottom;
      const base = height - bottom;
      const peak = bands ? Math.max(...bands) : 0;
      const maximum = denominator && peak ? peak / denominator : 1;
      const x = (index: number) => left + chartWidth * index / (wavelengthBins - 1);
      const y = (count: number) => base - chartHeight * count / (peak || 1);
      ctx.fillStyle = '#161616';
      ctx.fillRect(0, 0, width, height);
      ctx.font = (expanded ? 12 : 8) + 'px monospace';
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#ffffff29';
      ctx.fillStyle = '#d4d4d4';
      const levels = expanded ? 5 : 2;
      for (let index = 0; index <= levels; index++) {
        const fraction = index / levels;
        const row = base - fraction * chartHeight;
        ctx.beginPath(); ctx.moveTo(left, row); ctx.lineTo(width - right, row); ctx.stroke();
        ctx.textAlign = 'right';
        ctx.fillText(percent.format(fraction * maximum), left - 5, row + 3);
      }
      const ticks = expanded ? [380, 450, 500, 550, 600, 650, 700, 780] : [380, 500, 650, 780];
      for (const wavelength of ticks) {
        const column = x((wavelength - firstWavelength) / wavelengthStep);
        ctx.beginPath(); ctx.moveTo(column, top); ctx.lineTo(column, base); ctx.stroke();
        ctx.textAlign = wavelength === lastWavelength ? 'right' : wavelength === firstWavelength ? 'left' : 'center';
        ctx.fillText(String(wavelength), column, base + (expanded ? 18 : 12));
      }
      ctx.textAlign = 'right';
      if (expanded) {
        ctx.fillText('Wavelength (nm)', width - right, height - 7);
        ctx.textAlign = 'left';
        ctx.fillText(options.weighting === 'luminance' ? 'Share of luminance' : 'Share of samples', left, 13);
      }
      const gradient = ctx.createLinearGradient(left, 0, width - right, 0);
      spectralColors.forEach((color, index) => gradient.addColorStop(index / (spectralColors.length - 1), color));
      if (bands && peak) {
        ctx.beginPath();
        ctx.moveTo(left, base);
        bands.forEach((count, index) => ctx.lineTo(x(index), y(count)));
        ctx.lineTo(width - right, base);
        ctx.closePath();
        ctx.globalAlpha = .72;
        ctx.fillStyle = gradient;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = gradient;
      ctx.fillRect(left, base + 1, chartWidth, 2);
      if (expanded && cursor !== undefined) {
        const column = x(cursor);
        ctx.strokeStyle = '#ffffffaa';
        ctx.beginPath(); ctx.moveTo(column, top); ctx.lineTo(column, base); ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(column, y(bands?.[cursor] ?? 0), 3, 0, 2 * Math.PI); ctx.fill();
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [bands, denominator, options.weighting, cursor, expanded, left, right, top, bottom]);

  function track(event: PointerEvent<HTMLCanvasElement>) {
    const canvas = event.currentTarget;
    const bounds = canvas.getBoundingClientRect();
    const position = (event.clientX - bounds.left) * canvas.clientWidth / bounds.width;
    const at = (position - left) / Math.max(1, canvas.clientWidth - left - right);
    setCursor(at >= 0 && at <= 1 ? Math.round(at * (wavelengthBins - 1)) : undefined);
  }
  const count = cursor === undefined ? 0 : data?.counts[cursor] ?? 0;
  const share = (value: number, total: number) => total ? percent.format(value / total) : '—';
  const peak = rawBands ? Math.max(...rawBands) : 0;
  const peakBin = peak && rawBands ? rawBands.indexOf(peak) : -1;
  const peakText = data && peakBin >= 0
    ? (firstWavelength + peakBin * wavelengthStep) + ' nm · ' + number.format(data.counts[peakBin]) + ' samples · ' + share(peak, denominator)
    : undefined;
  let pixel: string | undefined;
  if (pixels && inspected) {
    const x = Math.min(pixels.width - 1, Math.floor(inspected.x * pixels.width));
    const y = Math.min(pixels.height - 1, Math.floor(inspected.y * pixels.height));
    const offset = (y * pixels.width + x) * 4;
    const [r, g, b, a] = pixels.data.subarray(offset, offset + 4);
    const sample = wavelengthColor(r, g, b, options, true);
    const classification = !a ? 'Excluded' : sample.bin === wavelengthClass.neutral ? 'Neutral'
      : sample.bin === wavelengthClass.purple ? 'Purples' : sample.wavelength === undefined ? 'Undefined'
      : sample.wavelength.toFixed(1) + ' nm';
    pixel = `Pixel ${x + 1}, ${y + 1} · RGB ${r}, ${g}, ${b} · ${classification} · Y ${percent.format(sample.luminance)}`;
  }
  return <>
    <div className="space-scope-plot">
      <canvas ref={output} aria-label="Dominant wavelength distribution" data-help="Point at the plot or use the arrow keys to read the original 5 nm band. Smoothing changes the graph only." data-analysis-backend={measurement?.backend}
        tabIndex={expanded ? 0 : undefined}
        onPointerMove={expanded ? track : undefined} onPointerLeave={() => setCursor(undefined)}
        onKeyDown={event => {
          if (!expanded || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
          event.preventDefault();
          event.stopPropagation();
          setCursor(value => Math.max(0, Math.min(wavelengthBins - 1, (value ?? 0) + (event.key === 'ArrowRight' ? 1 : -1))));
        }} />
    </div>
    {expanded && pixels && !data && (current ? <span role="alert">The frame could not be analyzed.</span>
      : <span role="status">Analyzing frame…</span>)}
    {expanded && data && <div className="space-scope-info wavelength-statistics" aria-label="Wavelength statistics">
      <span>{options.mode === 'exact' ? 'Exact' : 'Preview'} · {number.format(data.total)} / {number.format(data.areaPixels)} pixels
        {current?.time === undefined ? '' : ' · ' + videoFrameTime(current.time)}</span>
      {peakText && <span>Peak {peakText}</span>}
      <dl className="wavelength-categories">
        {([
          ['Spectral', data.spectral, 'Colors with a dominant wavelength'],
          ['Neutral', data.neutral, 'Achromatic or within the selected CIE xy distance from D65'],
          ['Purples', data.purple, 'Colors that meet the purple boundary and have no single dominant wavelength'],
          ['Undefined', data.undefinedCount, 'Black, below the minimum luminance, or without a stable locus intersection'],
          ['Excluded', data.excluded, 'Fully transparent pixels in the analysis area'],
        ] as const).map(([label, value, title]) => <div key={label} title={title}><dt>{label}</dt>
          <dd>{number.format(value)} · {share(value, data.total)}</dd></div>)}
      </dl>
      {data.outsideRegion > 0 && <span>Outside area {number.format(data.outsideRegion)} px</span>}
      <output className="space-scope-readout" aria-label="Wavelength cursor">{cursor === undefined ? 'Point at the graph or use the arrow keys' :
        (firstWavelength + cursor * wavelengthStep) + ' nm · ' + number.format(count) + ' samples · ' + share(rawBands?.[cursor] ?? 0, denominator)}</output>
      {pixel && <output aria-label="Selected pixel">{pixel}</output>}
    </div>}
  </>;
}
