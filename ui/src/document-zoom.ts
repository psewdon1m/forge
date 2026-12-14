import { useEffect, useEffectEvent, type RefObject } from 'react';
import type { Editor } from '@docx-editor.dev/core';

export const minimumPdfZoom = .5;
export const maximumPdfZoom = 4;
export const limitPdfZoom = (zoom: number) => Math.max(minimumPdfZoom, Math.min(maximumPdfZoom, zoom));
export const pdfZoomStep = 1.25;

export function useDoubleSpaceFit(ref: RefObject<HTMLElement | null>, fit: () => void, enabled = true, wholeDialog = false) {
  const reset = useEffectEvent(fit);
  useEffect(() => {
    const pane = ref.current;
    const element = wholeDialog ? pane?.closest('dialog') ?? pane : pane;
    if (!element || !enabled) return;
    let lastSpace: number | undefined;
    const keydown = (event: KeyboardEvent) => {
      const target = event.target;
      if (event.defaultPrevented || event.code !== 'Space' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          (target instanceof Element && target.closest('button, [role="button"], a[href], input, select, textarea, [contenteditable]:not([contenteditable="false"])'))) {
        lastSpace = undefined;
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const now = performance.now();
      if (lastSpace !== undefined && now - lastSpace < 400) {
        lastSpace = undefined;
        reset();
      } else lastSpace = now;
    };
    element.addEventListener('keydown', keydown);
    return () => element.removeEventListener('keydown', keydown);
  }, [enabled, ref, wholeDialog]);
}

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

export const fittedPhotoView = { scale: 1, x: 0, y: 0 };

export function usePhotoZoomWheel(ref: RefObject<HTMLElement | null>, adjust: (factor: number, x: number, y: number) => void, enabled = true) {
  const zoom = useEffectEvent(adjust);
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY || event.altKey) return;
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? box.height : 1;
      const delta = Math.max(-500, Math.min(500, unit * event.deltaY));
      zoom(Math.exp(-delta * .0018), event.clientX - box.x - box.width / 2, event.clientY - box.y - box.height / 2);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [ref, enabled]);
}

export function zoomPhotoView(previous: typeof fittedPhotoView, factor: number, x: number, y: number) {
  const scale = Math.min(16, Math.max(.15, previous.scale * factor));
  const ratio = scale / previous.scale;
  return { scale, x: x - (x - previous.x) * ratio, y: y - (y - previous.y) * ratio };
}
