import { Minus, Plus } from 'lucide-react';

export function CanvasZoom({ zoom, onZoomOut, onZoomIn }: {
  zoom: number; onZoomOut: () => void; onZoomIn: () => void;
}) {
  return <div className="zoom">
    <button type="button" aria-label="Zoom out" onClick={onZoomOut}><Minus size={14} /></button>
    <output aria-label="Zoom level">{Math.round(zoom * 100)}%</output>
    <button type="button" aria-label="Zoom in" onClick={onZoomIn}><Plus size={14} /></button>
  </div>;
}

export function CanvasStatusBar({ canvas, objects, links, zoom, onZoomOut, onZoomIn }: {
  canvas: 'Space' | 'Scheme' | 'Schematic' | 'Pipeline'; objects: number; links: number; zoom: number;
  onZoomOut: () => void; onZoomIn: () => void;
}) {
  return <footer className="statusbar" aria-label={canvas + ' status'}>
    <span>{objects} objects · {links} links</span>
    <CanvasZoom zoom={zoom} onZoomOut={onZoomOut} onZoomIn={onZoomIn} />
  </footer>;
}
