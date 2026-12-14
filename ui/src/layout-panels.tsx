import { useEffect, useEffectEvent, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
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
type LayoutPanelState = { side: LayoutPanelSide; open: boolean; floating?: FloatingPanelPosition };
type LayoutPanels = Record<LayoutPanelId, LayoutPanelState>;

export const layoutPanelIds: LayoutPanelId[] = ['layers', 'properties', 'export', 'import', 'workspace'];
const clampFraction = (value: number) => Math.min(1, Math.max(0, value));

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
  const drag = useRef<{ pointer: number; offset: LayoutPoint; start: LayoutPoint; size: FloatingPanelSize }>(undefined);
  const [draft, setDraft] = useState<FloatingPanelPosition>();
  const position = draft ?? floating;
  const destination = side === 'left' ? 'right' : 'left';
  const MoveIcon = side === 'left' ? ArrowRightToLine : ArrowLeftToLine;
  const DockIcon = side === 'left' ? PanelLeft : PanelRight;
  const moveLabel = `${floating ? 'Dock' : 'Move'} ${name} to ${destination}`;
  const floatLabel = floating ? `Dock ${name} to ${side}` : `Place ${name} on canvas`;
  const closeLabel = `Close ${name}`;

  function measureSize(bounds: DOMRect): FloatingPanelSize | undefined {
    const zoom = canvasZoom();
    if (zoom && bounds.width > 0 && bounds.height > 0) return { width: bounds.width, height: bounds.height, zoom };
  }

  const anchorPanel = useEffectEvent(() => {
    if (!floating || drag.current) return;
    const bounds = panel.current?.getBoundingClientRect();
    if (!bounds) return;
    const size = measureSize(bounds);
    const point = floating.space === 'canvas'
      ? { x: floating.x, y: floating.y }
      : canvasPoint({ x: bounds.left, y: bounds.top });
    if (point && size) onPosition({ ...point, space: 'canvas', size });
  });
  useEffect(() => {
    if (!open || !floating || floating.size) return;
    // Measure the panel after the stage has applied its initial camera.
    const request = requestAnimationFrame(() => anchorPanel());
    return () => cancelAnimationFrame(request);
  }, [open, floating]);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!floating || event.button !== 0 || !event.isPrimary || (event.target as Element).closest('button')) return;
    const bounds = panel.current?.getBoundingClientRect();
    if (!bounds) return;
    const client = { x: event.clientX, y: event.clientY };
    const pointer = canvasPoint(client);
    const origin = canvasPoint({ x: bounds.left, y: bounds.top });
    const size = floating.size ?? measureSize(bounds);
    if (!pointer || !origin || !size) return;
    event.preventDefault();
    drag.current = { pointer: event.pointerId, offset: { x: pointer.x - origin.x, y: pointer.y - origin.y }, start: client, size };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent<HTMLDivElement>, finished: boolean) {
    const current = drag.current;
    if (current?.pointer !== event.pointerId) return;
    if (finished) cancel(event);
    if (event.clientX === current.start.x && event.clientY === current.start.y) { setDraft(undefined); return; }
    const point = canvasPoint({ x: event.clientX, y: event.clientY });
    if (!point) return;
    const next: FloatingPanelPosition = { x: point.x - current.offset.x, y: point.y - current.offset.y, space: 'canvas', size: current.size };
    if (finished) onPosition(next);
    else setDraft(next);
  }
  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = undefined;
    setDraft(undefined);
  }

  return <aside ref={panel} id={id} className={`layout-dock-panel ${className}`} data-side={side} data-floating={!!floating} data-anchor={position?.space}
    data-front={front} aria-label={name} hidden={!open} onPointerDownCapture={floating ? onRaise : undefined}
    onFocusCapture={floating ? onRaise : undefined} style={{ '--layout-panel-index': index, '--layout-panel-row': row,
      '--layout-panel-x': position?.space === 'canvas' ? `${position.x}px` : position?.x,
      '--layout-panel-y': position?.space === 'canvas' ? `${position.y}px` : position?.y,
      '--layout-panel-width': position?.size && `${position.size.width}px`,
      '--layout-panel-height': position?.size && `${position.size.height}px`,
      '--layout-panel-reference-zoom': position?.size?.zoom } as CSSProperties}>
    <div className="layout-panel-heading" onPointerDown={start} onPointerMove={event => move(event, false)}
      onPointerUp={event => move(event, true)} onPointerCancel={cancel} onLostPointerCapture={cancel}>
      <h2 title={name}>{name}</h2>
      <div className="layout-panel-heading-actions">
        {actions}
        <button type="button" className="layout-icon-button" title={moveLabel} aria-label={moveLabel}
          data-help={`Dock this panel on the ${destination} side of Layout.`}
          onClick={() => onMove(destination)}><MoveIcon size={15}/></button>
        <button type="button" className="layout-icon-button" title={floatLabel} aria-label={floatLabel}
          data-help={floating ? `Return this panel to the ${side} dock.` : 'Pin this panel to the canvas so it moves and scales with the artwork. Drag its header to reposition it.'}
          onClick={floating ? () => onMove(side) : onFloat}>{floating ? <DockIcon size={15}/> : <AppWindow size={15}/>}</button>
        <button type="button" className="layout-icon-button" title={closeLabel} aria-label={closeLabel}
          data-help="Hide this panel. Use its button above the canvas to reopen it at the saved position."
          onClick={onClose}><X size={15}/></button>
      </div>
    </div>
    {children}
  </aside>;
}
