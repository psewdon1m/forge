import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react';
import { firstWavelength, wavelengthBins, wavelengthStep } from './wavelength-analysis';
import { requestWavelengthAnalysis } from './wavelength-gpu';
import { scopeAccelerationVersion, subscribeScopeAcceleration } from './scope-device';

type Measurement = Awaited<ReturnType<typeof requestWavelengthAnalysis>>;
const spectralColors = ['#a985ff', '#7867ff', '#48a8ff', '#4de2bb', '#96e059', '#f2df58', '#fca053', '#f76a60', '#d96386'];
const number = new Intl.NumberFormat();
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });
const lastWavelength = firstWavelength + (wavelengthBins - 1) * wavelengthStep;

export function WavelengthPlot({ pixels, sourceKey, expanded, projectId, id, pipeline }: {
  pixels?: ImageData; sourceKey?: string; expanded: boolean; projectId: string; id: string; pipeline: boolean;
}) {
  const output = useRef<HTMLCanvasElement>(null);
  const [cursor, setCursor] = useState<number>();
  const generation = useSyncExternalStore(subscribeScopeAcceleration, scopeAccelerationVersion);
  const [result, setResult] = useState<{ sourceKey?: string; measurement: Measurement }>();
  const enqueue = useRef<(frame: ImageData) => void>(undefined);
  useEffect(() => {
    let stopped = false;
    let working = false;
    let pending: ImageData | undefined;
    async function measure() {
      working = true;
      while (!stopped && pending) {
        const frame = pending;
        pending = undefined;
        try {
          const measurement = await requestWavelengthAnalysis(frame);
          if (!stopped) setResult({ sourceKey, measurement });
        } catch {
          if (!stopped) setResult(undefined);
        }
      }
      working = false;
    }
    enqueue.current = frame => {
      pending = frame;
      if (!working) void measure();
    };
    return () => { stopped = true; enqueue.current = undefined; };
  }, [sourceKey, generation]);
  useEffect(() => {
    if (pixels) enqueue.current?.(pixels);
  }, [pixels, sourceKey, generation]);
  const measurement = pixels && result?.sourceKey === sourceKey ? result?.measurement : undefined;
  const backend = measurement?.backend;
  useEffect(() => {
    if (backend === 'gpu') void window.forge?.project.reportMonitorBackend({ projectId, nodeId: id, pipeline, backend: 'wavelength-gpu' })
      .catch(() => {});
  }, [backend, projectId, id, pipeline]);
  const data = measurement?.distribution;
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
      const peak = data ? Math.max(...data.counts) : 0;
      const maximum = data?.total && peak ? peak / data.total : 1;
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
      if (expanded) ctx.fillText('Wavelength (nm)', width - right, height - 7);
      const gradient = ctx.createLinearGradient(left, 0, width - right, 0);
      spectralColors.forEach((color, index) => gradient.addColorStop(index / (spectralColors.length - 1), color));
      if (data && peak) {
        ctx.beginPath();
        ctx.moveTo(left, base);
        data.counts.forEach((count, index) => ctx.lineTo(x(index), y(count)));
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
        ctx.beginPath(); ctx.arc(column, y(data?.counts[cursor] ?? 0), 3, 0, 2 * Math.PI); ctx.fill();
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [data, cursor, expanded, left, right, top, bottom]);

  function track(event: PointerEvent<HTMLCanvasElement>) {
    const canvas = event.currentTarget;
    const bounds = canvas.getBoundingClientRect();
    const position = (event.clientX - bounds.left) * canvas.clientWidth / bounds.width;
    const at = (position - left) / Math.max(1, canvas.clientWidth - left - right);
    setCursor(at >= 0 && at <= 1 ? Math.round(at * (wavelengthBins - 1)) : undefined);
  }
  const count = cursor === undefined ? 0 : data?.counts[cursor] ?? 0;
  return <>
    <div className="space-scope-plot">
      <canvas ref={output} aria-label="Dominant wavelength distribution" data-help="Point at the plot or use the arrow keys to see wavelength, sample count and percentage." data-analysis-backend={measurement?.backend}
        tabIndex={expanded ? 0 : undefined}
        onPointerMove={expanded ? track : undefined} onPointerLeave={() => setCursor(undefined)}
        onKeyDown={event => {
          if (!expanded || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
          event.preventDefault();
          event.stopPropagation();
          setCursor(value => Math.max(0, Math.min(wavelengthBins - 1, (value ?? 0) + (event.key === 'ArrowRight' ? 1 : -1))));
        }} />
    </div>
    {expanded && <div className="space-scope-info">
      <span>Estimated from RGB · {number.format(data?.total ?? 0)} samples</span>
      <span>Neutral {percent.format((data?.neutral ?? 0) / (data?.total || 1))} · Purples {percent.format((data?.purple ?? 0) / (data?.total || 1))}</span>
      <output className="space-scope-readout" aria-label="Wavelength cursor">{cursor === undefined ? 'Point at the graph or use the arrow keys' :
        (firstWavelength + cursor * wavelengthStep) + ' nm · ' + number.format(count) + ' samples · ' + percent.format(count / (data?.total || 1))}</output>
    </div>}
  </>;
}
