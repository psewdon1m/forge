import { lazy, Suspense, useEffect, useState } from 'react';
import { Archive, FileText } from 'lucide-react';
import { AudioPlayer, audioFormats } from './audio-player';
import { imageFormat } from './data-links';
import { fileThumbnail, type FileThumbnail } from './file-thumbnail';
import { galleryReads } from './gallery-mosaic';
import { MediaPlayerSlot } from './media-playback';
import { MediaGuides, MediaViewControls, mediaFlip, type MediaView } from './media-view-tools';
import { modelFormat } from './model-format';
import type { AssetRef } from './project-api';
import { VideoPlayer, videoFormat } from './video-player';
import { vectorFormat } from './vector-preview';
import { HtmlAssetPreview } from './html-asset-preview';

const ModelViewer = lazy(() => import('./model-viewer'));

export function CanvasFilePreview({ projectId, nodeId, asset, active, player }: {
  projectId: string; nodeId: string; asset: AssetRef; active: boolean;
  player?: { visible: boolean; near: boolean };
}) {
  const { format, versionId } = asset;
  const binary = format === 'exe' || format === 'dll' || format === 'opaque';
  const model = modelFormat(format);
  const [preview, setPreview] = useState<FileThumbnail | null>();

  useEffect(() => {
    const api = window.forge?.project;
    if (!active || !api || binary || model || format === 'html' || preview !== undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    let backoff = 150;
    const input = { projectId, nodeId, versionId };
    const standard = imageFormat(format) || vectorFormat(format) || format === 'txt' || format === 'py' || format === 'md';

    async function load() {
      try {
        const reply = format === 'docx' ? await api!.viewerExcerpt({ ...input, docxPage: true }) : await galleryReads(async () => {
          if (signal.aborted) return;
          return standard ? api!.previewAsset(input) : api!.viewerExcerpt(input);
        });
        if (signal.aborted || !reply) return;
        if (!reply.ok && ['CORE_BUSY', 'PROJECT_BUSY'].includes(reply.error.code)) {
          timer = window.setTimeout(load, backoff);
          backoff = Math.min(2_000, backoff * 2);
          return;
        }
        const thumbnail = reply.ok && reply.value && reply.value.kind !== 'document'
          ? await fileThumbnail(reply.value, signal) : null;
        if (!signal.aborted) setPreview(thumbnail ?? null);
      } catch {
        if (!signal.aborted) setPreview(null);
      }
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [active, binary, format, model, nodeId, preview, projectId, versionId]);

  if (format === 'html') return active ? <HtmlAssetPreview key={versionId} projectId={projectId} nodeId={nodeId}
    versionId={versionId} name={asset.name} /> : null;
  if (model && active) return <Suspense fallback={null}><ModelViewer thumbnail format={format}
    name={asset.name} projectId={projectId} nodeId={nodeId} versionId={versionId} /></Suspense>;
  const playbackId = projectId + ':' + nodeId + ':' + versionId + ':preview';
  if (player && videoFormat(format)) return player.visible ? <MediaPlayerSlot id={playbackId}><VideoPlayer card active={player.near}
    projectId={projectId} nodeId={nodeId} versionId={versionId} format={format} name={asset.name}
    poster={preview?.kind === 'image' ? preview.src : undefined} /></MediaPlayerSlot> : null;
  if (player && audioFormats.includes(format)) return player.visible ? <MediaPlayerSlot id={playbackId}><AudioPlayer active={player.near}
    projectId={projectId} nodeId={nodeId} versionId={versionId} name={asset.name}
    cover={preview?.kind === 'image' ? preview.src : undefined} /></MediaPlayerSlot> : null;
  if (player && preview?.kind === 'image' && (imageFormat(format) || vectorFormat(format))) {
    return <CanvasPhoto src={preview.src} name={asset.name} />;
  }
  return <CanvasThumbnail format={format} thumbnail={preview} />;
}

function CanvasPhoto({ src, name }: { src: string; name: string }) {
  const [view, setView] = useState<MediaView>({});
  return <div className="canvas-media-view">
    <div>
      <img className="asset-card-preview" src={src} alt={name} draggable={false} style={{ transform: mediaFlip(view) }} />
      <MediaGuides value={view} />
    </div>
    <MediaViewControls value={view} onChange={key => setView(current => ({ ...current, [key]: !current[key] }))} />
  </div>;
}

export function CanvasThumbnail({ format, thumbnail: preview }: { format: AssetRef['format']; thumbnail?: FileThumbnail | null }) {
  const archive = format === 'zip' || format === '7z' || format === 'rar';
  const binary = format === 'exe' || format === 'dll' || format === 'opaque';
  if (preview?.kind === 'image') return <img className="asset-card-preview" src={preview.src}
    alt={format === 'docx' ? 'First page preview' : ''} draggable={false} />;
  if (preview?.kind === 'text') {
    const { text } = preview;
    return <p className="asset-card-text">{text.length > 360 ? text.slice(0, 360) + '…' : text}</p>;
  }
  if (preview?.kind === 'table') return <table className="asset-card-table" aria-label="Table preview"><tbody>
    {preview.rows.slice(0, 4).map((row, index) => <tr key={index}>
      {row.slice(0, 5).map((value, column) => <td key={column} title={value}>{value}</td>)}
    </tr>)}
  </tbody></table>;
  if (archive || binary || preview === null) {
    const Icon = archive ? Archive : FileText;
    return <div className="asset-card-fallback" role="img" aria-label={archive ? 'Archive' : binary ? format.toUpperCase() + ' file' : 'Preview unavailable'}>
      <Icon size={22} aria-hidden />
    </div>;
  }
  return null;
}
