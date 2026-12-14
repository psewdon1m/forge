import { useRef, useState } from 'react';
import { MediaGuides, MediaViewControls, mediaFlip, type MediaView } from './media-view-tools';
import { fittedPhotoView, useDoubleSpaceFit, usePhotoZoomWheel, zoomPhotoView } from './document-zoom';

export function PhotoViewer({ src, name, onError }: { src: string; name: string; onError?: () => void }) {
  const picture = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number }>(undefined);
  const [view, setView] = useState(fittedPhotoView);
  const [tools, setTools] = useState<MediaView>({});
  const [aspect, setAspect] = useState<number>();
  usePhotoZoomWheel(picture, (factor, x, y) => setView(previous => zoomPhotoView(previous, factor, x, y)));
  useDoubleSpaceFit(picture, () => setView(fittedPhotoView), true, true);
  const transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  const flip = mediaFlip(tools);
  return <>
    <MediaViewControls value={tools} onChange={key => setTools(current => ({ ...current, [key]: !current[key] }))} />
    <div ref={picture} className="file-viewer-picture file-viewer-photo" data-zoomed={view.scale !== 1}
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
        onLoad={({ currentTarget: image }) => setAspect(image.naturalWidth / image.naturalHeight)}
        style={{ transform: flip ? transform + ' ' + flip : transform }} />
      {aspect && <MediaGuides value={tools} aspect={aspect} style={{ transform }} />}
    </div>
  </>;
}
