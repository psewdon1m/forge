import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Play } from 'lucide-react';
import type { AssetRef } from './project-api';
import { loadVideoPoster, videoFormat } from './video-player';
import { visualPreview } from './vector-preview';

export type GalleryCatalog = {
  sourceRevision: string;
  items: AssetRef[];
  imageDimensions: Record<string, [number, number]>;
};

function serialReads() {
  let pending: Promise<unknown> = Promise.resolve();
  return <T,>(read: () => Promise<T>) => {
    const request = pending.then(read);
    pending = request.catch(() => {});
    return request;
  };
}

export const galleryReads = serialReads();
const posterReads = serialReads();
const plainThumbnailLimit = 160;

type Tile = { asset: AssetRef; ratio: number };

function mosaicRows(tiles: Tile[], width: number, interactive: boolean) {
  if (!tiles.length) return [];
  let remainingRatio = tiles.reduce((sum, tile) => sum + tile.ratio, 0);
  const idealHeight = Math.min(224, Math.max(144, width / 5));
  const idealRows = interactive ? remainingRatio * idealHeight / width : Math.sqrt(remainingRatio * 10 / 16);
  const rowCount = Math.max(1, Math.min(tiles.length, Math.round(idealRows)));
  const rows = [];
  let start = 0;
  for (let remainingRows = rowCount; remainingRows > 0; remainingRows--) {
    const target = remainingRatio / remainingRows;
    const limit = tiles.length - remainingRows + 1;
    let end = start + 1;
    let ratio = tiles[start].ratio;
    while (end < limit && (remainingRows === 1 ||
      Math.abs(ratio + tiles[end].ratio - target) <= Math.abs(ratio - target))) {
      ratio += tiles[end++].ratio;
    }
    rows.push({ tiles: tiles.slice(start, end), ratio });
    start = end;
    remainingRatio -= ratio;
  }
  return rows;
}

type Props = {
  projectId: string;
  nodeId: string;
  catalog: GalleryCatalog;
  active: boolean;
  interactive: boolean;
  busy?: boolean;
  onOpen?: (asset: AssetRef, trigger: HTMLButtonElement, poster: string | null | undefined) => void;
  onMenu?: (event: MouseEvent<HTMLButtonElement>, asset: AssetRef) => void;
};

export function GalleryMosaic({ projectId, nodeId, catalog, active, interactive, busy = false, onOpen, onMenu }: Props) {
  const mosaic = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1024);
  const [decodedRatios, setDecodedRatios] = useState<Record<string, number>>({});
  const cache = useRef(new Map<string, string | null>());
  const [previews, setPreviews] = useState<Record<string, string | null>>({});
  const { items, imageDimensions, sourceRevision } = catalog;
  const edge = interactive ? 512 : Math.min(512, Math.max(24, Math.ceil(1800 / Math.sqrt(items.length))));
  const thumbnails = useMemo(() => new Map(items.map(asset => [asset.versionId, asset])), [items]);
  const rows = useMemo(() => mosaicRows(items.map(asset => {
    const dimensions = imageDimensions[asset.versionId];
    const ratio = dimensions ? dimensions[0] / dimensions[1] : decodedRatios[asset.versionId] ?? (videoFormat(asset.format) ? 16 / 9 : 1);
    return { asset, ratio: Math.min(16, Math.max(1 / 8, ratio)) };
  }), width, interactive), [items, imageDimensions, decodedRatios, width, interactive]);

  useEffect(() => {
    if (!interactive || !mosaic.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(mosaic.current);
    return () => observer.disconnect();
  }, [interactive]);

  useEffect(() => {
    const api = window.forge?.project;
    const element = mosaic.current;
    if (!api || !element || !active) return;
    const controller = new AbortController();
    const { signal } = controller;
    const nearby = new Set<string>();
    const pending = new Set<string>();
    const cached = cache.current;
    const key = (version: string) => version + ':' + edge;
    const currentKeys = new Set(items.map(asset => key(asset.versionId)));
    let frame: number | undefined;
    function publish() {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        setPreviews(Object.fromEntries(cached));
      });
    }
    for (const id of cached.keys()) if (!currentKeys.has(id)) cached.delete(id);
    publish();

    function request(asset: AssetRef) {
      const id = key(asset.versionId);
      if (signal.aborted || cached.has(id) || pending.has(id)) return;
      pending.add(id);
      const input = { projectId, nodeId, sourceRevision, versionId: asset.versionId };
      const format = asset.format;
      const wanted = () => !signal.aborted && nearby.has(id);
      const read = videoFormat(format)
        ? posterReads(() => wanted()
          ? loadVideoPoster({ ...input, format }, signal, Math.min(360, edge)) : Promise.resolve(undefined))
        : galleryReads(async () => {
          if (!wanted()) return undefined;
          const reply = await api!.galleryPreview({ ...input, thumbnailEdge: edge });
          return reply.ok && wanted() ? await visualPreview(reply.value, signal, edge) ?? null : null;
        });
      void read.catch(() => null).then(src => {
        pending.delete(id);
        if (!wanted()) return;
        if (src === undefined) { request(asset); return; }
        cached.set(id, src);
        if (interactive && cached.size > plainThumbnailLimit) {
          for (const previous of cached.keys()) {
            if (!nearby.has(previous)) cached.delete(previous);
            if (cached.size <= plainThumbnailLimit) break;
          }
        }
        publish();
      });
    }

    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const asset = thumbnails.get((entry.target as HTMLElement).dataset.version ?? '');
        if (!asset) continue;
        const id = key(asset.versionId);
        if (entry.isIntersecting) { nearby.add(id); request(asset); }
        else nearby.delete(id);
      }
    }, { rootMargin: interactive ? '300px 0px' : '100px' });
    element.querySelectorAll<HTMLElement>('.gallery-tile[data-version]').forEach(tile => observer.observe(tile));
    return () => {
      controller.abort();
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [active, edge, interactive, items, nodeId, projectId, rows, sourceRevision, thumbnails]);

  return <div ref={mosaic} className="gallery-mosaic" role={interactive ? 'list' : undefined}
    aria-label={interactive ? 'Gallery items' : undefined}>
    {rows.map(row => <div key={row.tiles[0].asset.assetId} className="gallery-row" role={interactive ? 'presentation' : undefined}
      style={{ aspectRatio: row.ratio, gridTemplateColumns: row.tiles.map(tile => `minmax(0, ${tile.ratio}fr)`).join(' ') }}>
      {row.tiles.map(({ asset }) => {
        const src = previews[asset.versionId + ':' + edge];
        const video = videoFormat(asset.format);
        const artwork = <>
          {src ? <img src={src} alt={interactive ? (video ? 'Poster for ' + asset.name : asset.name) : ''} draggable={false}
            onLoad={event => {
              if (imageDimensions[asset.versionId]) return;
              const { naturalWidth, naturalHeight } = event.currentTarget;
              if (!naturalHeight) return;
              const ratio = naturalWidth / naturalHeight;
              setDecodedRatios(current => current[asset.versionId] === ratio ? current : { ...current, [asset.versionId]: ratio });
            }} /> : interactive && src === null && <span className="gallery-media-status">Preview unavailable</span>}
          {interactive && video && <Play className="gallery-play-icon" size={18} aria-hidden />}
        </>;
        return interactive
          ? <div key={asset.assetId} role="listitem" className="gallery-cell">
            <button className="gallery-tile" data-version={asset.versionId} aria-label={(video ? 'Open video ' : 'Open image ') + asset.name}
              aria-haspopup="dialog" disabled={busy} onClick={event => onOpen?.(asset, event.currentTarget, src)}
              onContextMenu={event => onMenu?.(event, asset)}>
              {artwork}
            </button>
          </div>
          : <div key={asset.assetId} className="gallery-tile" data-version={asset.versionId}>{artwork}</div>;
      })}
    </div>)}
  </div>;
}
