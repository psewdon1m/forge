import { useEffect, useMemo, useRef, useState } from 'react';
import type { LayoutAsset } from '../../apps/desktop/layout-artwork.mjs';
import type { LayoutSource } from './layout-import-panel';
import { visualPreview } from './vector-preview';
import { videoFormat } from './video-player';

type Preview = { version: string; image: LayoutAsset };

export async function loadLayoutArtwork(projectId: string, nodeId: string, entry: LayoutSource, signal: AbortSignal, edge = 2048) {
  const api = window.forge?.project;
  if (!api || signal.aborted) return;
  const { asset, via } = entry;
  const reply = via ? await api.previewLayoutInput({ projectId, targetId: nodeId, ...via,
    format: asset.format, versionId: asset.versionId })
    : await api.previewAsset({ projectId, nodeId: entry.nodeId, versionId: asset.versionId, videoFrame: videoFormat(asset.format) });
  if (!reply.ok || signal.aborted) return;
  const src = await visualPreview(reply.value, signal, edge);
  if (!src) return;
  const picture = new Image();
  picture.src = src;
  await picture.decode();
  if (signal.aborted) return;
  return { src, width: picture.naturalWidth, height: picture.naturalHeight };
}

export function useLayoutArtworkMedia(projectId: string, nodeId: string, sources: LayoutSource[], active = true, edge = 2048) {
  const key = JSON.stringify(sources);
  const cache = useRef(new Map<string, Preview>());
  const [previews, setPreviews] = useState(new Map<string, Preview>());
  const entries = useMemo(() => JSON.parse(key) as LayoutSource[], [key]);
  const images = useMemo(() => new Map(entries.flatMap(({ id, asset }) => {
    const preview = previews.get(id);
    return preview?.version === asset.versionId ? [[id, preview.image] as const] : [];
  })), [entries, previews]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    const available = new Map(entries.flatMap(({ id, asset }) => {
      const preview = cache.current.get(id);
      return preview?.version === asset.versionId ? [[id, preview] as const] : [];
    }));
    cache.current = available;
    setPreviews(new Map(available));
    void (async () => {
      for (const entry of entries) {
        if (signal.aborted) break;
        if (available.has(entry.id)) continue;
        const image = await loadLayoutArtwork(projectId, nodeId, entry, signal, edge).catch(() => undefined);
        if (!image || signal.aborted) continue;
        available.set(entry.id, { version: entry.asset.versionId, image });
        setPreviews(new Map(available));
      }
    })();
    return () => controller.abort();
  }, [entries, projectId, nodeId, active, edge]);

  return { images, cache };
}
