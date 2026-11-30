import { useEffect, useRef, useState } from 'react';

const fit = { scale: 1, x: 0, y: 0 };

export function PhotoViewer({ src, name, onError }: { src: string; name: string; onError?: () => void }) {
  const picture = useRef<HTMLDivElement>(null);
  const lastSpace = useRef(0);
  const drag = useRef<{ x: number; y: number }>(undefined);
  const [view, setView] = useState(fit);
  useEffect(() => {
    const element = picture.current;
    if (!element) return;
    const dialog = element.closest('dialog');
    const zoom = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const x = event.clientX - box.x - box.width / 2;
      const y = event.clientY - box.y - box.height / 2;
      setView(previous => {
        const scale = Math.min(16, Math.max(.15, previous.scale * Math.exp(-event.deltaY * .0018)));
        const ratio = scale / previous.scale;
        return { scale, x: x - (x - previous.x) * ratio, y: y - (y - previous.y) * ratio };
      });
    };
    const reset = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat) return;
      event.preventDefault();
      const now = performance.now();
      if (lastSpace.current && now - lastSpace.current < 400) {
        lastSpace.current = 0;
        setView(fit);
      } else lastSpace.current = now;
    };
    element.addEventListener('wheel', zoom, { passive: false });
    dialog?.addEventListener('keydown', reset);
    return () => { element.removeEventListener('wheel', zoom); dialog?.removeEventListener('keydown', reset); };
  }, []);
  return <div ref={picture} className="file-viewer-picture file-viewer-photo" data-zoomed={view.scale !== 1}
    onPointerDown={event => {
      if (event.button !== 0 || view.scale === 1) return;
      drag.current = { x: event.clientX, y: event.clientY };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      const previous = drag.current;
      if (!previous) return;
      const x = event.clientX - previous.x;
      const y = event.clientY - previous.y;
      drag.current = { x: event.clientX, y: event.clientY };
      setView(current => ({ ...current, x: current.x + x, y: current.y + y }));
    }}
    onLostPointerCapture={() => { drag.current = undefined; }}>
    <img src={src} alt={name} draggable={false} onError={onError}
      style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }} />
  </div>;
}
