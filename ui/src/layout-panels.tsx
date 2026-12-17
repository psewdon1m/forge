import { useEffect, useEffectEvent, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { AppWindow, ArrowLeftToLine, ArrowRightToLine, PanelLeft, PanelRight, X } from 'lucide-react';
import type { LayoutPoint } from '../../apps/desktop/layout-artwork.mjs';

export const layoutPanelNames = {
  layers: 'Layers',
  properties: 'Properties',
  export: 'Export Manager',
  import: 'Import Manager',
  workspace: 'Workspace settings',
} as const;

export type LayoutPanelId = keyof typeof layoutPanelNames;
export type LayoutPanelSide = 'left' | 'right';
type FloatingPanelSize = { width: number; height: number; zoom: number };
export type FloatingPanelPosition = LayoutPoint & { space?: 'canvas'; size?: FloatingPanelSize };
type AnchoredPanel = FloatingPanelPosition & { space: 'canvas'; size: FloatingPanelSize };
type ResizeHandle = { x: -1 | 0 | 1; y: -1 | 0 | 1; label: string; cursor: string };
type PanelGesture = { pointer: number; start: LayoutPoint; initial: AnchoredPanel; resize?: ResizeHandle };
type LayoutPanelState = { side: LayoutPanelSide; open: boolean; floating?: FloatingPanelPosition };
type LayoutPanels = Record<LayoutPanelId, LayoutPanelState>;

export const layoutPanelIds: LayoutPanelId[] = ['layers', 'properties', 'export', 'import', 'workspace'];
const clampFraction = (value: number) => Math.min(1, Math.max(0, value));
const resizeHandles: ResizeHandle[] = [
  { x: -1, y: -1, label: 'top left', cursor: 'nwse-resize' },
  { x: 0, y: -1, label: 'top', cursor: 'ns-resize' },
  { x: 1, y: -1, label: 'top right', cursor: 'nesw-resize' },
  { x: 1, y: 0, label: 'right', cursor: 'ew-resize' },
  { x: 1, y: 1, label: 'bottom right', cursor: 'nwse-resize' },
  { x: 0, y: 1, label: 'bottom', cursor: 'ns-resize' },
  { x: -1, y: 1, label: 'bottom left', cursor: 'nesw-resize' },
  { x: -1, y: 0, label: 'left', cursor: 'ew-resize' },
];

function resizePanel(initial: AnchoredPanel, handle: ResizeHandle, delta: LayoutPoint, keepRatio: boolean): AnchoredPanel {
  const { width, height, zoom } = initial.size;
  const minWidth = Math.min(width, 192), minHeight = Math.min(height, 124);
  const maxWidth = Math.max(width, 8192), maxHeight = Math.max(height, 8192);
  const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(maximum, value));
  let nextWidth = clamp(width + delta.x * zoom * handle.x, minWidth, maxWidth);
  let nextHeight = clamp(height + delta.y * zoom * handle.y, minHeight, maxHeight);
  if (keepRatio && handle.x && handle.y) {
    const xScale = nextWidth / width, yScale = nextHeight / height;
    const scale = clamp(Math.abs(xScale - 1) > Math.abs(yScale - 1) ? xScale : yScale,
      Math.max(minWidth / width, minHeight / height), Math.min(maxWidth / width, maxHeight / height));
    nextWidth = width * scale;
    nextHeight = height * scale;
  }
  return {
    x: initial.x + (handle.x < 0 ? (width - nextWidth) / zoom : 0),
    y: initial.y + (handle.y < 0 ? (height - nextHeight) / zoom : 0),
    space: 'canvas',
    size: { width: nextWidth, height: nextHeight, zoom },
  };
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function readLayoutPanels(value: unknown): LayoutPanels {
  const panels: LayoutPanels = {
    layers: { side: 'left', open: true },
    properties: { side: 'right', open: true },
    export: { side: 'right', open: false },
    import: { side: 'right', open: false },
    workspace: { side: 'right', open: false },
  };
  if (typeof value !== 'string') return panels;
  try {
    const saved: Partial<LayoutPanels> | null = JSON.parse(value);
    for (const id of layoutPanelIds) {
      const panel = saved?.[id];
      if (panel?.side === 'left' || panel?.side === 'right') panels[id].side = panel.side;
      if (typeof panel?.open === 'boolean') panels[id].open = panel.open;
      if (panel?.floating && Number.isFinite(panel.floating.x) && Number.isFinite(panel.floating.y)) {
        const { x, y, space, size } = panel.floating;
        panels[id].floating = space === 'canvas' ? { x, y, space } : { x: clampFraction(x), y: clampFraction(y) };
        if (space === 'canvas' && size && isPositiveFinite(size.width) && isPositiveFinite(size.height) && isPositiveFinite(size.zoom)) {
          panels[id].floating.size = size;
        }
      }
    }
  } catch { /* Invalid settings use the default panel layout. */ }
  return panels;
}

export function LayoutDockPanel({ id, name, className, side, open, index, row, floating, front, onMove, onFloat, onPosition, canvasPoint, canvasZoom,
  onRaise, onClose, actions, children }: {
  id: string; name: string; className: string; side: LayoutPanelSide; open: boolean; index: number; row: number;
  floating?: FloatingPanelPosition; front: boolean;
  onFloat: () => void; onPosition: (position: FloatingPanelPosition) => void; onRaise: () => void;
  canvasPoint: (client: LayoutPoint) => LayoutPoint | undefined;
  canvasZoom: () => number | undefined;
  onMove: (side: LayoutPanelSide) => void; onClose: () => void; actions?: ReactNode; children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<PanelGesture>(undefined);
  const [draft, setDraft] = useState<FloatingPanelPosition>();
  const position = draft ?? floating;
  const destination = side === 'left' ? 'right' : 'left';
  const MoveIcon = side === 'left' ? ArrowRightToLine : ArrowLeftToLine;
  const DockIcon = side === 'left' ? PanelLeft : PanelRight;
  const moveLabel = `${floating ? 'Dock' : 'Move'} ${name} to ${destination}`;
  const floatLabel = floating ? `Dock ${name} to ${side}` : `Place ${name} on canvas`;
  const closeLabel = `Close ${name}`;

  function measureSize(element: HTMLElement): FloatingPanelSize | undefined {
    const zoom = canvasZoom();
    if (zoom && element.offsetWidth > 0 && element.offsetHeight > 0) {
      const style = getComputedStyle(element);
      return { width: parseFloat(style.width), height: parseFloat(style.height), zoom };
    }
  }

  const anchorPanel = useEffectEvent(() => {
    if (!floating || drag.current) return;
    const element = panel.current;
    if (!element) return;
    const bounds = element.getBoundingClientRect();
    const size = measureSize(element);
    const point = floating.space === 'canvas'
      ? { x: floating.x, y: floating.y }
      : canvasPoint({ x: bounds.left, y: bounds.top });
    if (point && size) onPosition({ ...point, space: 'canvas', size });
  });
  useEffect(() => {
    const element = panel.current;
    if (!open || !floating || floating.size || !element) return;
    // Measure the panel after the stage has applied its initial camera.
    const request = requestAnimationFrame(() => anchorPanel());
    const observer = new ResizeObserver(() => anchorPanel());
    observer.observe(element);
    return () => { cancelAnimationFrame(request); observer.disconnect(); };
  }, [open, floating]);

  function start(event: PointerEvent<HTMLElement>, resize?: ResizeHandle) {
    if (!floating || event.button !== 0 || !event.isPrimary ||
      (!resize && (event.target as Element).closest('button'))) return;
    const element = panel.current;
    if (!element) return;
    const bounds = element.getBoundingClientRect();
    const client = { x: event.clientX, y: event.clientY };
    const start = canvasPoint(client);
    const origin = floating.space === 'canvas' ? floating : canvasPoint({ x: bounds.left, y: bounds.top });
    const size = floating.size ?? measureSize(element);
    if (!start || !origin || !size) return;
    event.preventDefault();
    drag.current = { pointer: event.pointerId, start, initial: { x: origin.x, y: origin.y, space: 'canvas', size }, resize };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent<HTMLElement>, finished: boolean) {
    const current = drag.current;
    if (current?.pointer !== event.pointerId) return;
    if (finished) cancel(event);
    const point = canvasPoint({ x: event.clientX, y: event.clientY });
    if (!point) return;
    const delta = { x: point.x - current.start.x, y: point.y - current.start.y };
    if (!delta.x && !delta.y) { setDraft(undefined); return; }
    const { initial, resize } = current;
    const next = resize ? resizePanel(initial, resize, delta, event.shiftKey) :
      { ...initial, x: initial.x + delta.x, y: initial.y + delta.y };
    if (finished) {
      if (next.x !== initial.x || next.y !== initial.y ||
        next.size.width !== initial.size.width || next.size.height !== initial.size.height) onPosition(next);
    } else setDraft(next);
  }
  function cancel(event: PointerEvent<HTMLElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = undefined;
    setDraft(undefined);
  }
  function resizeWithKeys(event: KeyboardEvent<HTMLButtonElement>, handle: ResizeHandle) {
    if (floating?.space !== 'canvas' || !floating.size || event.ctrlKey || event.altKey || event.metaKey) return;
    const step = 8 / floating.size.zoom;
    const x = handle.x ? (event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0) : 0;
    const y = handle.y ? (event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0) : 0;
    if (!x && !y) return;
    event.preventDefault();
    event.stopPropagation();
    onPosition(resizePanel({ ...floating, space: 'canvas', size: floating.size }, handle,
      { x, y }, event.shiftKey));
  }

  return <aside ref={panel} id={id} className={`layout-dock-panel ${className}`} data-side={side} data-floating={!!floating} data-anchor={position?.space}
    data-front={front} aria-label={name} hidden={!open} onPointerDownCapture={floating ? onRaise : undefined}
    onFocusCapture={floating ? onRaise : undefined} style={{ '--layout-panel-index': index, '--layout-panel-row': row,
      '--layout-panel-x': position?.space === 'canvas' ? `${position.x}px` : position?.x,
      '--layout-panel-y': position?.space === 'canvas' ? `${position.y}px` : position?.y,
      '--layout-panel-width': position?.size && `${position.size.width}px`,
      '--layout-panel-height': position?.size && `${position.size.height}px`,
      '--layout-panel-reference-zoom': position?.size?.zoom } as CSSProperties}>
    <div className="layout-panel-heading" onPointerDown={event => start(event)} onPointerMove={event => move(event, false)}
      onPointerUp={event => move(event, true)} onPointerCancel={cancel} onLostPointerCapture={cancel}>
      <h2 title={name}>{name}</h2>
      <div className="layout-panel-heading-actions">
        {actions}
        <button type="button" className="layout-icon-button" title={moveLabel} aria-label={moveLabel}
          data-help={`Dock this panel on the ${destination} side of Layout.`}
          onClick={() => onMove(destination)}><MoveIcon size={15}/></button>
        <button type="button" className="layout-icon-button" title={floatLabel} aria-label={floatLabel}
          data-help={floating ? `Return this panel to the ${side} dock.` : 'Pin this panel to the canvas so it moves and scales with the artwork. Drag its header to move it or an edge or corner to resize it.'}
          onClick={floating ? () => onMove(side) : onFloat}>{floating ? <DockIcon size={15}/> : <AppWindow size={15}/>}</button>
        <button type="button" className="layout-icon-button" title={closeLabel} aria-label={closeLabel}
          data-help="Hide this panel. Use its button above the canvas to reopen it at the saved position."
          onClick={onClose}><X size={15}/></button>
      </div>
    </div>
    {children}
    {floating?.space === 'canvas' && floating.size && resizeHandles.map(handle =>
      <button key={handle.label} type="button" className="layout-panel-resize"
        tabIndex={front ? 0 : -1} aria-label={`Resize ${name} from ${handle.label}`}
        data-help="Drag or use the arrow keys to resize the floating panel. Hold Shift on a corner to keep its proportions."
        data-x={handle.x} data-y={handle.y} style={{ cursor: handle.cursor }}
        onPointerDown={event => start(event, handle)} onPointerMove={event => move(event, false)}
        onPointerUp={event => move(event, true)} onPointerCancel={cancel} onLostPointerCapture={cancel}
        onKeyDown={event => resizeWithKeys(event, handle)} />)}
  </aside>;
}
