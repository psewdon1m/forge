import { memo, useId, useMemo } from 'react';
import { layoutCanvasId, paintLayoutFrame, type LayoutAsset, type LayoutFrame } from '../../apps/desktop/layout-artwork.mjs';
import { paintOpacity } from '../../apps/desktop/layout-paint.mjs';

export const LayoutArtworkView = memo(function LayoutArtworkView({ frame, images, edit, labelSize, active }: {
  frame: LayoutFrame; images: ReadonlyMap<string, LayoutAsset>; edit?: boolean; labelSize?: number; active?: boolean;
}) {
  const id = useId().replace(/[^a-z\d-]/gi, '-');
  const markup = useMemo(() => ({ __html: paintLayoutFrame(frame, images, `layout-art-${id}`, edit) }), [frame, images, id, edit]);
  const artwork = <g dangerouslySetInnerHTML={markup}/>;
  if (frame.id === layoutCanvasId) return artwork;
  const name = frame.name || 'Frame';
  return <>
    {labelSize && <text data-frame-label="" className="layout-frame-label" x="0" y={-labelSize} fontSize={labelSize}>{name}</text>}
    <svg width={frame.width} height={frame.height} overflow="hidden" aria-label={name}>{artwork}</svg>
    {!frame.transparent && paintOpacity(frame.fill) > 0 && <rect className="layout-artboard-outline"
      data-active={active} width={frame.width} height={frame.height}/>}
  </>;
});
