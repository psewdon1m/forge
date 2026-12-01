import { useEffect, useEffectEvent, type RefObject } from 'react';
import type { Editor } from '@docx-editor.dev/core';

export const minimumPdfZoom = .5;
export const maximumPdfZoom = 4;
export const limitPdfZoom = (zoom: number) => Math.max(minimumPdfZoom, Math.min(maximumPdfZoom, zoom));

export function zoomWordDocument(editor: Editor | null | undefined, factor: number) {
  if (!editor) return;
  const current = editor.getZoom();
  const zoom = Math.max(.1, Math.min(5, current * factor));
  if (zoom !== current) editor.setZoom(zoom);
}

export function useDocumentZoomWheel(ref: RefObject<HTMLElement | null>, adjust: (factor: number) => void, enabled = true) {
  const zoom = useEffectEvent(adjust);
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.altKey || event.metaKey || !event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
      const delta = Math.max(-500, Math.min(500, unit * event.deltaY));
      zoom(Math.exp(-delta * .002));
    };
    element.addEventListener('wheel', wheel, { capture: true, passive: false });
    return () => element.removeEventListener('wheel', wheel, true);
  }, [enabled, ref]);
}
