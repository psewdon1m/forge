import { useEffect, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import type { PipelineComponentId, PipelineComponentSettings, SelectionPoint } from './project-api';

export const componentIds = {
  autoMask: 'biRefNetV2',
  selectObject: 'sam3',
  parallax: 'parallax',
} satisfies Record<PipelineComponentSettings['kind'], PipelineComponentId>;

export function defaultComponent(kind: PipelineComponentSettings['kind']): PipelineComponentSettings {
  if (kind === 'selectObject') return { kind, prompt: '', points: [], candidate: 0 };
  if (kind === 'parallax') return { kind, strength: 0.06, x: 0, y: 0 };
  return { kind };
}

function normalizedPoint(event: MouseEvent<HTMLElement> | PointerEvent<HTMLElement>) {
  const bounds = event.currentTarget.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
    y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
  };
}

function SelectionPhoto({ src, points, include, disabled, onPoint }: {
  src: string; points: SelectionPoint[]; include: boolean; disabled: boolean;
  onPoint: (point: SelectionPoint) => void;
}) {
  return <button type="button" className="pipeline-selection-photo" aria-label="Select a point on the input image"
    disabled={disabled} onClick={event => {
      const point = event.detail === 0 ? { x: 0.5, y: 0.5 } : normalizedPoint(event);
      onPoint({ ...point, include });
    }}>
    <img src={src} alt="" draggable={false} />
    {points.map((point, index) => <span key={index} className="pipeline-selection-dot"
      data-include={point.include} style={{ left: point.x * 100 + '%', top: point.y * 100 + '%' }}
      aria-hidden="true">{point.include ? '+' : '−'}</span>)}
  </button>;
}

function ParallaxSurface({ image, depth, settings, onChange, locked }: {
  image: string; depth: string; settings: Extract<PipelineComponentSettings, { kind: 'parallax' }>;
  onChange: (settings: PipelineComponentSettings) => void; locked: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const draw = useRef<(x: number, y: number) => void>(undefined);
  useEffect(() => {
    let mounted = true;
    const color = new Image();
    const distance = new Image();
    color.crossOrigin = 'anonymous';
    distance.crossOrigin = 'anonymous';
    color.src = image;
    distance.src = depth;
    void Promise.all([color.decode(), distance.decode()]).then(() => {
      const canvas = ref.current;
      if (!canvas || !mounted) return;
      const scale = Math.min(1, 640 / Math.max(color.naturalWidth, color.naturalHeight));
      const width = canvas.width = Math.max(1, Math.round(color.naturalWidth * scale));
      const height = canvas.height = Math.max(1, Math.round(color.naturalHeight * scale));
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) return;
      context.drawImage(distance, 0, 0, width, height);
      const depths = context.getImageData(0, 0, width, height).data;
      context.clearRect(0, 0, width, height);
      context.drawImage(color, 0, 0, width, height);
      const colors = context.getImageData(0, 0, width, height).data;
      const frame = context.createImageData(width, height);
      const amount = settings.strength * Math.min(width - 1, height - 1);
      draw.current = (offsetX, offsetY) => {
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const index = (y * width + x) * 4;
            const shift = (depths[index] / 255 - 0.5) * amount;
            const sx = Math.max(0, Math.min(width - 1, Math.round(x - offsetX * shift)));
            const sy = Math.max(0, Math.min(height - 1, Math.round(y - offsetY * shift)));
            const source = (sy * width + sx) * 4;
            for (let channel = 0; channel < 4; channel++) frame.data[index + channel] = colors[source + channel];
          }
        }
        context.putImageData(frame, 0, 0);
      };
      draw.current(settings.x, settings.y);
    }).catch(() => {});
    return () => { mounted = false; draw.current = undefined; };
  }, [image, depth, settings.strength, settings.x, settings.y]);

  return <canvas ref={ref} role="img" aria-label="Interactive parallax preview. Click to keep this viewpoint."
    onPointerMove={event => {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const point = normalizedPoint(event);
      draw.current?.(point.x * 2 - 1, point.y * 2 - 1);
    }} onPointerLeave={() => draw.current?.(settings.x, settings.y)}
    onClick={event => {
      if (locked) return;
      const point = normalizedPoint(event);
      onChange({ ...settings, x: point.x * 2 - 1, y: point.y * 2 - 1 });
    }} />;
}

export function ComponentInspector({ settings, inputSrc, outputSrc, depthSrc, error, working, locked, run, onChange }: {
  settings: PipelineComponentSettings; inputSrc?: string; outputSrc?: string; depthSrc?: string;
  error?: string; working: boolean; locked: boolean; run: () => void;
  onChange: (settings: PipelineComponentSettings) => void;
}) {
  const [include, setInclude] = useState(true);
  const [prompt, setPrompt] = useState(settings.kind === 'selectObject' ? settings.prompt : '');
  const promptFromProject = settings.kind === 'selectObject' ? settings.prompt : '';
  useEffect(() => setPrompt(promptFromProject), [promptFromProject]);
  const missingPrompt = settings.kind === 'selectObject' && !settings.prompt.trim() && !settings.points.some(point => point.include);
  return <fieldset className="editor-inspector pipeline-component-inspector nodrag nopan nokey nowheel" disabled={locked}>
    {settings.kind === 'selectObject' && <>
      <label>Object description
        <input value={prompt} maxLength={120} placeholder="red backpack" onChange={event => setPrompt(event.currentTarget.value)}
          onBlur={() => { if (prompt !== settings.prompt) onChange({ ...settings, prompt, candidate: 0 }); }}
          onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
      </label>
      <div className="pipeline-viewer-tools">
        <button type="button" aria-pressed={include} onClick={() => setInclude(true)}>Add point</button>
        <button type="button" aria-pressed={!include} onClick={() => setInclude(false)}>Remove point</button>
        <button type="button" disabled={!settings.points.length} onClick={() => onChange({ ...settings, points: [] })}>Clear points</button>
      </div>
      {inputSrc && <SelectionPhoto src={inputSrc} points={settings.points} include={include} disabled={settings.points.length >= 32}
        onPoint={point => onChange({ ...settings, points: [...settings.points, point] })} />}
      {Boolean(settings.prompt.trim()) && <label>Match
        <input type="number" min={1} max={32} value={settings.candidate + 1} onChange={event => {
          const value = event.currentTarget.valueAsNumber;
          if (Number.isInteger(value) && value >= 1 && value <= 32) onChange({ ...settings, candidate: value - 1 });
        }} />
      </label>}
    </>}
    {settings.kind === 'parallax' && <>
      <label>Strength
        <input type="range" min={0} max={0.15} step={0.005} value={settings.strength}
          onChange={event => onChange({ ...settings, strength: Number(event.currentTarget.value) })} />
      </label>
      {inputSrc && depthSrc && <ParallaxSurface image={inputSrc} depth={depthSrc} settings={settings} onChange={onChange} locked={locked} />}
      <button type="button" disabled={!settings.x && !settings.y} onClick={() => onChange({ ...settings, x: 0, y: 0 })}>Reset viewpoint</button>
    </>}
    <button type="button" onClick={run} disabled={!inputSrc || missingPrompt || working}>
      {working ? 'Processing…' : settings.kind === 'parallax' ? 'Preview depth' : 'Run'}
    </button>
    {!inputSrc && <p role="status">Connect an image.</p>}
    {error && <p role="alert">{error}</p>}
    {outputSrc && <img className="alpha-checker" src={outputSrc} crossOrigin="anonymous" alt="Selected foreground" draggable={false} />}
  </fieldset>;
}
