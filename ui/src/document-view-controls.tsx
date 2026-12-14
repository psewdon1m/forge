import { ChevronLeft, ChevronRight, Maximize, Minus, Plus } from 'lucide-react';
import { limitPdfZoom, maximumPdfZoom, minimumPdfZoom, pdfZoomStep } from './document-zoom';

export function PageControls({ page, total, onPage, disabled }: {
  page: number; total: number; onPage: (page: number) => void; disabled?: boolean;
}) {
  return <div className="file-viewer-pages" role="group" aria-label="Page navigation">
    <button type="button" aria-label="Previous page" disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft size={16} /></button>
    <span aria-live="polite">{page} / {total}</span>
    <button type="button" aria-label="Next page" disabled={disabled || page >= total} onClick={() => onPage(page + 1)}><ChevronRight size={16} /></button>
  </div>;
}

export function PdfZoomControls({ zoom, onZoom, onFit }: { zoom: number; onZoom: (zoom: number) => void; onFit: () => void }) {
  return <div className="pdf-zoom-controls" role="group" aria-label="PDF zoom">
    <div className="pdf-zoom-stepper">
      <button type="button" aria-label="Zoom out" title="Zoom out" disabled={zoom <= minimumPdfZoom}
        onClick={() => onZoom(limitPdfZoom(zoom / pdfZoomStep))}><Minus size={15} /></button>
      <output aria-label="PDF zoom level">{Math.round(zoom * 100)}%</output>
      <button type="button" aria-label="Zoom in" title="Zoom in" disabled={zoom >= maximumPdfZoom}
        onClick={() => onZoom(limitPdfZoom(zoom * pdfZoomStep))}><Plus size={15} /></button>
    </div>
    <button type="button" aria-label="Reset PDF zoom" title="Fit all (Space × 2)" onClick={onFit}><Maximize size={15} /></button>
  </div>;
}
