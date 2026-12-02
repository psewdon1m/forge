import { useEffect, useRef, useState, type ReactNode } from 'react';
import { comparisonFit, comparisonModes, ComparisonStage, type ComparisonMode, type ComparisonStageFile } from './comparison-stage';
import { usePipelineView } from './pipeline-view';

export type PipelineViewerInput =
  | { kind: 'image'; key: string; name: string; preview: NonNullable<Parameters<typeof usePipelineView>[0]> }
  | Extract<ComparisonStageFile, { asset: unknown }>;
type Mode = 'single' | ComparisonMode;
type ViewerState = { mode: Mode; side: 0 | 1; horizontal: number; vertical: number; opacity: number };
const defaults: ViewerState = { mode: 'single', side: 0, horizontal: 50, vertical: 50, opacity: 50 };
const modes: readonly (readonly [Mode, string])[] = [['single', 'Single'], ...comparisonModes];
const placeholder: ComparisonStageFile = { kind: 'image', name: '', key: '', rendered: {} };

function readView(key: string): ViewerState {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<ViewerState>;
    const amount = (n: unknown) => typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 50;
    return { mode: modes.find(([mode]) => mode === value.mode)?.[0] ?? 'single', side: value.side === 1 ? 1 : 0,
      horizontal: amount(value.horizontal), vertical: amount(value.vertical), opacity: amount(value.opacity) };
  } catch { return defaults; }
}

export function PipelineViewer({ storageId, inputs, active, transformPreview }: {
  storageId: string;
  inputs: [PipelineViewerInput | undefined, PipelineViewerInput | undefined];
  active: boolean;
  transformPreview?: ReactNode;
}) {
  const [state, setState] = useState(() => readView(storageId));
  const [camera, setCamera] = useState(comparisonFit);
  const lastSpace = useRef(-Infinity);
  useEffect(() => {
    try { localStorage.setItem(storageId, JSON.stringify(state)); } catch { /* Local storage can be unavailable. */ }
  }, [state, storageId]);

  const [a, b] = inputs;
  const comparable = Boolean(a && b);
  const mode = comparable ? state.mode : 'single';
  const chosen = state.side === 1 ? b ?? a : a ?? b;
  const single = mode === 'single';
  const first = single ? chosen : a;
  const second = single ? undefined : b;
  const showTransform = single && first === a && a?.kind === 'image' && !!transformPreview;
  const imageA = usePipelineView(first && 'preview' in first && !showTransform ? first.preview : undefined, active);
  const imageB = usePipelineView(second && 'preview' in second ? second.preview : undefined, active);
  function media(input: PipelineViewerInput | undefined, rendered: typeof imageA): ComparisonStageFile {
    if (!input) return placeholder;
    return 'asset' in input ? input : { kind: 'image', name: input.name, key: input.key, rendered };
  }
  const pair: [ComparisonStageFile, ComparisonStageFile] = [media(first, imageA), media(second, imageB)];
  const amount = mode === 'single' || mode === 'sideBySide' ? 50 : state[mode];
  const setAmount = (value: number) => {
    if (mode !== 'single' && mode !== 'sideBySide') setState(current => ({ ...current, [mode]: value }));
  };

  return <div className="pipeline-viewer nodrag nopan nokey nowheel" onKeyDown={event => {
    if (event.code !== 'Space' || event.repeat || event.ctrlKey || event.metaKey || event.altKey ||
      !(event.target instanceof Element) || !event.target.closest('.comparison-stage')) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.timeStamp - lastSpace.current <= 400) { setCamera(comparisonFit); lastSpace.current = -Infinity; }
    else lastSpace.current = event.timeStamp;
  }}>
    <div className="pipeline-viewer-tools">
      <select aria-label="Viewer mode" value={mode} onChange={event => {
        const next = event.currentTarget.value as Mode;
        setState(current => ({ ...current, mode: next }));
      }} disabled={!comparable}>
        {modes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      {single && a && b && <select aria-label="Viewer input" value={state.side} onChange={event => {
        const side = event.currentTarget.value === '1' ? 1 : 0;
        setState(current => ({ ...current, side }));
      }}><option value={0}>A</option><option value={1}>B</option></select>}
      {mode === 'opacity' && <label className="pipeline-viewer-opacity">Opacity
        <input className="comparison-slider" type="range" min={0} max={100} value={amount} aria-label="Top file opacity"
          onChange={event => setAmount(event.currentTarget.valueAsNumber)} /><output>{amount}%</output>
      </label>}
      <button type="button" aria-label="Fit Viewer" disabled={!first || showTransform} onClick={() => setCamera(comparisonFit)}>
        {Math.round(camera.scale * 100)}%
      </button>
    </div>
    <div ref={imageA.output} hidden /><div ref={imageB.output} hidden />
    {showTransform ? transformPreview : active && first ? <ComparisonStage
      key={JSON.stringify([first.key, second?.key])} playbackId={storageId + first.key + (second?.key ?? '')}
      pair={pair} mode={mode === 'single' ? 'sideBySide' : mode} amount={amount} onAmount={setAmount}
      compact={false} single={single} camera={camera} onCamera={setCamera} />
      : !first && <p className="pipeline-node-empty">Connect an image or video</p>}
  </div>;
}
