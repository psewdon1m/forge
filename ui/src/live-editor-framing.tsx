import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { RotateCw } from 'lucide-react';
import { resetEditorControl } from './editor-reset';
import { MediaGuides, mediaFlip, type MediaView } from './media-view-tools';
import type { MediaAdjustments } from './live-editor';
import type { EffectFrame } from './live-editor-gpu';

type Size = { width: number; height: number };
type Edges = Partial<Record<'top' | 'right' | 'bottom' | 'left', number>>;
type Edge = keyof Edges;
type CropModifiers = { shiftKey: boolean; altKey: boolean };
const handles = {
  'top left': ['top', 'left'], top: ['top'], 'top right': ['top', 'right'],
  right: ['right'], 'bottom right': ['bottom', 'right'], bottom: ['bottom'],
  'bottom left': ['bottom', 'left'], left: ['left'],
} satisfies Record<string, Edge[]>;
const opposite = { top: 'bottom', right: 'left', bottom: 'top', left: 'right' } as const;
const fit = { scale: 1, x: 0, y: 0 };
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const normalizedAngle = (angle: number) => Math.round((((angle % 360 + 540) % 360) - 180) * 10) / 10;
function inset(edge: Edge, value: number, draft: MediaAdjustments, source: Size) {
  const length = edge === 'left' || edge === 'right' ? source.width : source.height;
  const limit = Math.floor((.95 - (draft[opposite[edge]] ?? 0)) * length + 1e-7);
  return clamp(Math.round(value * length), 0, limit) / length;
}

function cropAxis(length: number, near: number, far: number, edge: Edge | undefined, delta: Edges, mirror: boolean) {
  const start = near * length;
  const end = (1 - far) * length;
  const pivot = mirror || !edge ? .5 : edge === 'left' || edge === 'top' ? 1 : 0;
  const anchor = start + (end - start) * pivot;
  const limit = Math.min(pivot > 0 ? anchor / pivot : length, pivot < 1 ? (length - anchor) / (1 - pivot) : length);
  const motion = edge ? delta[edge] ?? 0 : 0;
  const requested = end - start - motion * length * (mirror ? 2 : 1);
  return { length, anchor, pivot, limit, requested, minimum: Math.ceil(length * .05 - 1e-7) };
}

function axisInsets(axis: ReturnType<typeof cropAxis>, size: number) {
  const length = clamp(Math.round(size), axis.minimum, axis.length);
  const start = clamp(Math.round(axis.anchor - length * axis.pivot), 0, axis.length - length);
  return { near: start / axis.length, far: (axis.length - start - length) / axis.length };
}

function resizeCrop(original: MediaAdjustments, edges: Edge[], delta: Edges, rotated: Size, source: Size,
  { shiftKey, altKey }: CropModifiers): MediaAdjustments {
  const next = { ...original };
  if (!shiftKey) {
    for (const edge of edges) {
      const offset = delta[edge] ?? 0;
      if (!altKey) {
        next[edge] = inset(edge, (original[edge] ?? 0) + offset, original, rotated);
        continue;
      }
      const other = opposite[edge];
      const length = edge === 'left' || edge === 'right' ? rotated.width : rotated.height;
      const near = original[edge] ?? 0;
      const far = original[other] ?? 0;
      const change = clamp(Math.round(offset * length), Math.ceil(-Math.min(near, far) * length - 1e-7),
        Math.floor((.95 - near - far) * length / 2 + 1e-7)) / length;
      next[edge] = near + change;
      next[other] = far + change;
    }
    return next;
  }

  const xEdge = edges.find(edge => edge === 'left' || edge === 'right');
  const yEdge = edges.find(edge => edge === 'top' || edge === 'bottom');
  const x = cropAxis(rotated.width, original.left ?? 0, original.right ?? 0, xEdge, delta, altKey);
  const y = cropAxis(rotated.height, original.top ?? 0, original.bottom ?? 0, yEdge, delta, altKey);
  const aspect = clamp(source.width / source.height, x.minimum / y.length, x.length / y.minimum);
  const minimum = Math.max(y.minimum, x.minimum / aspect);
  const maximum = Math.max(minimum, Math.min(y.limit, x.limit / aspect));
  // For a corner, find the aspect-locked size closest to the pointer on both axes.
  const requested = !xEdge ? y.requested : !yEdge ? x.requested / aspect :
    (x.requested * aspect + y.requested) / (aspect * aspect + 1);
  const height = clamp(requested, minimum, maximum);
  const horizontal = axisInsets(x, height * aspect);
  const vertical = axisInsets(y, height);
  return { ...next, left: horizontal.near, right: horizontal.far, top: vertical.near, bottom: vertical.far };
}

function rotatedSize(source: Size, degrees: number): Size {
  const angle = degrees * Math.PI / 180;
  const c = Math.abs(Math.cos(angle));
  const s = Math.abs(Math.sin(angle));
  return {
    width: Math.ceil(source.width * c + source.height * s - 1e-7),
    height: Math.ceil(source.width * s + source.height * c - 1e-7),
  };
}

function cropRect({ top = 0, right = 0, bottom = 0, left = 0 }: Edges, { width, height }: Size) {
  return {
    x: Math.floor(width * left + 1e-7),
    y: Math.floor(height * top + 1e-7),
    width: Math.max(1, Math.floor(width * (1 - left - right) + 1e-7)),
    height: Math.max(1, Math.floor(height * (1 - top - bottom) + 1e-7)),
  };
}

export function editedMediaSize(source: Size, adjustments: MediaAdjustments) {
  return cropRect(adjustments, rotatedSize(source, adjustments.rotation ?? 0));
}

export function EditorMediaFrame({ source, draft, framing, onDraft, onCommit, onApply, children, embedded = false, guides, renderFrame, outputSize }: {
  source?: Size; draft: MediaAdjustments; framing: boolean;
  onDraft: (edit: MediaAdjustments, commit?: boolean) => void; onCommit: () => void; onApply: () => void; children: ReactNode;
  guides?: MediaView;
  embedded?: boolean;
  renderFrame?: (frame: EffectFrame) => ReactNode;
  outputSize?: Size;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [view, setView] = useState(fit);
  const [dragging, setDragging] = useState(false);
  const [angleText, setAngleText] = useState<string>();
  const angleInput = useRef<HTMLInputElement>(null);
  const cancelAngle = useRef(false);
  const gesture = useRef<{
    pointer: number; startX: number; startY: number; original: MediaAdjustments; box: DOMRect; rotated: Size; source: Size;
    edges?: Edge[]; delta?: Edges; angle?: number; pan?: typeof fit & { pointerScale: number }; selection?: ReturnType<typeof cropRect>;
  }>(undefined);
  const angle = draft.rotation ?? 0;
  const mirror = mediaFlip(draft);
  const displayedAngle = angle.toFixed(1);
  const rotated = source && rotatedSize(source, angle);
  const crop = rotated && cropRect(draft, rotated);
  const movableCrop = Boolean(crop && rotated && (crop.width < rotated.width || crop.height < rotated.height));
  const shown = framing ? rotated : crop;
  const padded = !framing && outputSize;
  const visible = padded || shown;
  const scale = visible ? Math.max(0, Math.min(
    (size.width - (framing ? embedded ? Math.min(100, size.width / 3) : 150 : 0)) / visible.width,
    (size.height - (framing ? embedded ? 44 : 60 : 0)) / visible.height,
  )) : 0;
  const updateCropModifiers = useEffectEvent((event: KeyboardEvent) => {
    const active = gesture.current;
    if (!active?.edges || !['Shift', 'Alt'].includes(event.key)) return;
    if (event.key === 'Alt') event.preventDefault();
    if (!event.repeat && active.delta) {
      onDraft(resizeCrop(active.original, active.edges, active.delta, active.rotated, active.source, event), false);
    }
  });

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const resize = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ width, height });
    });
    let lastSpace = -Infinity;
    function onWheel(event: WheelEvent) {
      if (event.altKey || !event.deltaY || !element || !frame.current?.classList.contains('is-ready')) return;
      event.preventDefault();
      element.focus({ preventScroll: true });
      const sensitivity = event.deltaMode === 1 ? .035 : event.deltaMode === 2 ? .5 : .0018;
      const box = element.getBoundingClientRect();
      const pointerScale = element.clientWidth / box.width;
      const x = (event.clientX - box.x - box.width / 2) * pointerScale;
      const y = (event.clientY - box.y - box.height / 2) * pointerScale;
      setView(previous => {
        const next = clamp(previous.scale * Math.exp(-event.deltaY * sensitivity), .15, 16);
        if (next === previous.scale) return previous;
        const ratio = next / previous.scale;
        return { scale: next, x: x - (x - previous.x) * ratio, y: y - (y - previous.y) * ratio };
      });
    }
    function onKey(event: KeyboardEvent) {
      updateCropModifiers(event);
      if (embedded && !element?.contains(document.activeElement)) return;
      if (event.code !== 'Space' || event.repeat || event.ctrlKey || event.metaKey || event.altKey ||
          event.target instanceof HTMLElement &&
          event.target.closest('button, input:not([type="range"]), textarea, select, [contenteditable]')) return;
      if (!frame.current?.classList.contains('is-ready')) return;
      event.preventDefault();
      if (event.timeStamp - lastSpace <= 400) {
        setView(fit);
        lastSpace = -Infinity;
      } else lastSpace = event.timeStamp;
    }
    const onKeyUp = (event: KeyboardEvent) => updateCropModifiers(event);
    resize.observe(element);
    element.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      resize.disconnect();
      element.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [embedded]);

  useEffect(() => {
    if (framing) viewport.current?.focus({ preventScroll: true });
  }, [framing]);

  function begin(event: PointerEvent<HTMLElement>, control: 'pan' | 'rotate' | 'moveCrop' | Edge[]) {
    if (!source || !rotated || !frame.current || event.button !== 0 || event.ctrlKey) return;
    event.stopPropagation();
    const box = frame.current.getBoundingClientRect();
    if (control === 'pan' && view.scale === 1) return;
    if (control === 'moveCrop' || Array.isArray(control)) event.preventDefault();
    const { clientX: startX, clientY: startY } = event;
    gesture.current = {
      pointer: event.pointerId, startX, startY, original: draft, box, rotated, source,
      ...(control === 'pan' ? { pan: { ...view, pointerScale: frame.current.offsetWidth * view.scale / box.width } } :
        control === 'rotate' ? { angle: Math.atan2(startY - box.y - box.height / 2, startX - box.x - box.width / 2) } :
          control === 'moveCrop' ? { selection: crop } : { edges: control }),
    };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current;
    if (!active || active.pointer !== event.pointerId) return;
    const { box, original, edges, angle: startAngle, pan, selection, rotated } = active;
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    if (pan) {
      setView({ scale: pan.scale, x: pan.x + dx * pan.pointerScale, y: pan.y + dy * pan.pointerScale });
    } else if (selection) {
      const x = clamp(selection.x + Math.round(dx * rotated.width / box.width), 0, rotated.width - selection.width);
      const y = clamp(selection.y + Math.round(dy * rotated.height / box.height), 0, rotated.height - selection.height);
      onDraft(x === selection.x && y === selection.y ? original : {
        ...original,
        left: x / rotated.width, right: (rotated.width - x - selection.width) / rotated.width,
        top: y / rotated.height, bottom: (rotated.height - y - selection.height) / rotated.height,
      }, false);
    } else if (edges) {
      const delta = { left: dx / box.width, right: -dx / box.width, top: dy / box.height, bottom: -dy / box.height };
      active.delta = delta;
      onDraft(resizeCrop(original, edges, delta, active.rotated, active.source, event), false);
    } else if (startAngle !== undefined) {
      const pointerAngle = Math.atan2(event.clientY - box.y - box.height / 2, event.clientX - box.x - box.width / 2);
      const next = (original.rotation ?? 0) + (pointerAngle - startAngle) * 180 / Math.PI;
      onDraft({ ...original, rotation: normalizedAngle(event.shiftKey ? Math.round(next / 15) * 15 : next) }, false);
    }
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current;
    if (!active || active.pointer !== event.pointerId) return;
    gesture.current = undefined;
    setDragging(false);
    if (!active.pan) onCommit();
  }

  function applyAngle(text: string) {
    setAngleText(undefined);
    if (cancelAngle.current) {
      cancelAngle.current = false;
      return;
    }
    const value = text.trim().replace(/°$/, '').trim().replace(',', '.');
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return;
    const number = Number(value);
    if (!Number.isFinite(number)) return;
    const rotation = normalizedAngle(number);
    if (rotation !== angle) onDraft({ ...draft, rotation });
  }

  const ready = Boolean(source && rotated && crop && shown && scale > 0);
  const x = framing ? 0 : crop?.x ?? 0;
  const y = framing ? 0 : crop?.y ?? 0;
  const padX = padded && shown ? Math.floor((padded.width - shown.width) / 2) : 0;
  const padY = padded && shown ? Math.floor((padded.height - shown.height) / 2) : 0;
  return <div ref={viewport} className="live-media-view" data-zoomed={view.scale !== 1} data-dragging={dragging}
    tabIndex={-1} onKeyDown={event => {
      if (!framing || event.key !== 'Enter' || event.ctrlKey || event.metaKey ||
          event.shiftKey || event.altKey || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      gesture.current = undefined;
      setDragging(false);
      viewport.current?.focus({ preventScroll: true });
      onApply();
    }} onPointerDown={event => {
      if (event.button === 0) event.currentTarget.focus({ preventScroll: true });
      begin(event, 'pan');
    }} onPointerMove={move} onPointerUp={finish}
    onPointerCancel={finish} onLostPointerCapture={finish}>
    <div ref={frame} className={'live-media-frame' + (ready ? ' is-ready' : '')}
      style={ready && visible ? { width: visible.width * scale, height: visible.height * scale, background: padded ? '#000' : undefined,
        transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.scale + ')' } : undefined}>
      <div className="live-media-content" hidden={!ready} style={shown ? {
        left: padX * scale, top: padY * scale, width: shown.width * scale, height: shown.height * scale,
      } : undefined}>
        <div className="live-media-plane" style={source && rotated ? {
          width: source.width * scale, height: source.height * scale,
          left: (rotated.width / 2 - x) * scale, top: (rotated.height / 2 - y) * scale,
          transform: 'translate(-50%, -50%) ' + (mirror ? mirror + ' ' : '') + 'rotate(' + angle + 'deg)',
        } : undefined}>{children}</div>
      </div>
      {ready && source && rotated && shown && renderFrame && <div className="live-media-effect-region"
        style={{ left: padX * scale, top: padY * scale, width: shown.width * scale, height: shown.height * scale }}>
        {renderFrame({ x, y, width: shown.width, height: shown.height,
          sourceWidth: source.width, sourceHeight: source.height, rotatedWidth: rotated.width, rotatedHeight: rotated.height,
          rotation: angle, flipX: Boolean(draft.flipX), flipY: Boolean(draft.flipY) })}
      </div>}
      {!framing && ready && guides && <MediaGuides value={guides} />}
      {framing && rotated && crop && ready && <svg className="live-framing-shade" viewBox={`0 0 ${rotated.width} ${rotated.height}`}
        preserveAspectRatio="none" aria-hidden="true">
        <path fillRule="evenodd" d={`M0 0H${rotated.width}V${rotated.height}H0Z M${crop.x} ${crop.y}h${crop.width}v${crop.height}h${-crop.width}Z`} />
      </svg>}
      {framing && crop && ready && <div className="live-framing" aria-label="Crop frame" data-movable={movableCrop || undefined}
        onPointerDown={movableCrop ? event => begin(event, 'moveCrop') : undefined}
        style={{ left: crop.x * scale, top: crop.y * scale, width: crop.width * scale, height: crop.height * scale }}>
        <MediaGuides value={guides ?? { thirds: true }} />
        <span className="live-framing-width">{crop.width} px</span>
        <span className="live-framing-height">{crop.height} px</span>
        {Object.entries(handles).map(([name, edges]) => <button key={name} type="button"
          className={'live-framing-grip ' + name} aria-label={'Crop ' + name}
          onPointerDown={event => begin(event, edges)}
          onKeyDown={event => {
            const steps: Record<string, number[]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
            const step = steps[event.key];
            if (!step || !source || !rotated) return;
            event.preventDefault();
            const n = event.shiftKey ? 10 : 1;
            const delta = { left: n * step[0] / rotated.width, right: -n * step[0] / rotated.width,
              top: n * step[1] / rotated.height, bottom: -n * step[1] / rotated.height };
            onDraft(resizeCrop(draft, edges, delta, rotated, source, event));
          }} />)}
      </div>}
      {framing && crop && ready && <div className="live-framing-rotation"
        style={{ left: (crop.x + crop.width) * scale, top: crop.y * scale }}
        {...resetEditorControl(() => {
          setAngleText(undefined);
          if (angle !== 0) onDraft({ ...draft, rotation: 0 });
        })}
        onPointerDown={event => event.stopPropagation()}>
        <button type="button" aria-label="Rotate image"
          data-help="Drag to rotate. Hold Shift to snap. Ctrl + click to reset."
          onPointerDown={event => {
            if (angleInput.current !== event.currentTarget.ownerDocument.activeElement) begin(event, 'rotate');
          }}
          onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
            event.preventDefault();
            onDraft({ ...draft, rotation: normalizedAngle(angle + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 15 : 1)) });
          }}><RotateCw size={13} /></button>
        <input ref={angleInput} type="text" inputMode="decimal" aria-label="Rotation angle"
          data-help="Type an angle in degrees and press Enter to apply. Press Escape to cancel."
          value={angleText ?? displayedAngle} onFocus={event => event.currentTarget.select()}
          onClick={event => { if (angleText === undefined) event.currentTarget.select(); }}
          onChange={event => setAngleText(event.currentTarget.value)}
          onBlur={event => applyAngle(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.repeat) return;
            cancelAngle.current = event.key === 'Escape';
            viewport.current?.focus({ preventScroll: true });
          }} />
        <span aria-hidden="true">°</span>
      </div>}
    </div>
  </div>;
}
