import { useRef, useState, type PointerEvent } from 'react';
import type { ProjectNodeSize } from './project-api';

export function useCardResize(
  minWidth: number, getZoom: () => number, onResize: (size: ProjectNodeSize) => Promise<boolean>, widthOnly: boolean,
  grid: number | undefined, originX: number, originY: number,
) {
  const card = useRef<HTMLElement>(null);
  const drag = useRef<{
    pointer: number; startX: number; startY: number; zoom: number; size: ProjectNodeSize;
    grid?: number; originX: number; originY: number;
  }>(undefined);
  const [preview, setPreview] = useState<ProjectNodeSize>();
  const [saving, setSaving] = useState(false);

  function dimensions() {
    return { width: card.current?.offsetWidth ?? minWidth, height: card.current?.offsetHeight ?? 1 };
  }

  function sizeAt(event: PointerEvent) {
    const start = drag.current!;
    const dx = (event.clientX - start.startX) / start.zoom;
    const dy = (event.clientY - start.startY) / start.zoom;
    return {
      width: dx === 0 ? start.size.width : resizeDimension(start.size.width + dx, minWidth, start.originX, start.grid),
      height: widthOnly || dy === 0 ? start.size.height : resizeDimension(start.size.height + dy, 1, start.originY, start.grid),
    };
  }

  async function finish(size: ProjectNodeSize) {
    setPreview(size);
    setSaving(true);
    try { await onResize(size); }
    finally { setSaving(false); setPreview(undefined); }
  }

  return {
    card,
    preview,
    saving,
    handle: {
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (event.button !== 0 || !event.isPrimary) return;
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          pointer: event.pointerId, startX: event.clientX, startY: event.clientY,
          zoom: getZoom(), size: dimensions(), grid, originX, originY,
        };
      },
      onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        if (drag.current?.pointer !== event.pointerId) return;
        event.stopPropagation();
        setPreview(sizeAt(event));
      },
      onPointerUp(event: PointerEvent<HTMLButtonElement>) {
        if (drag.current?.pointer !== event.pointerId) return;
        event.stopPropagation();
        const size = sizeAt(event);
        const start = drag.current;
        drag.current = undefined;
        if (size.width !== start.size.width || size.height !== start.size.height) void finish(size);
        else setPreview(undefined);
      },
      onLostPointerCapture(event: PointerEvent<HTMLButtonElement>) {
        if (drag.current?.pointer !== event.pointerId) return;
        drag.current = undefined;
        setPreview(undefined);
      },
      onClick(event: React.MouseEvent) { event.stopPropagation(); },
      onDoubleClick(event: React.MouseEvent) { event.stopPropagation(); },
      onKeyDown(event: React.KeyboardEvent) {
        const step = event.shiftKey ? 32 : grid ?? 8;
        const current = dimensions();
        const directions: Record<string, [number, number]> = {
          ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
        };
        const direction = directions[event.key];
        if (!direction || (widthOnly && direction[0] === 0)) return;
        event.preventDefault();
        event.stopPropagation();
        void finish({
          width: direction[0] ? resizeDimension(current.width + direction[0], minWidth, originX, grid) : current.width,
          height: direction[1] ? resizeDimension(current.height + direction[1], 1, originY, grid) : current.height,
        });
      },
    },
  };
}

export function resizeDimension(size: number, minimum: number, origin: number, grid?: number) {
  if (!grid) return Math.max(minimum, Math.round(size));
  const edge = Math.round((origin + size) / grid);
  const minimumEdge = Math.ceil((origin + minimum) / grid);
  return Math.max(edge, minimumEdge) * grid - origin;
}
