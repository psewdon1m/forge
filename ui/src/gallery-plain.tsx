import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Trash2, X } from 'lucide-react';
import { SpaceCommandMenu } from './space-navigation';
import type { Command } from './project-chrome';
import type { AssetRef, GalleryItem } from './project-api';
import { GalleryMosaic, galleryReads, type GalleryCatalog } from './gallery-mosaic';
import { VideoPlayer, videoFormat } from './video-player';
import { vectorFormat, visualPreview } from './vector-preview';

export const galleryType = 'forge.gallery';
const catalogBatchSize = 100;
type GalleryScope = { projectId: string; nodeId: string };
type GallerySource = GalleryScope & { items: GalleryItem[]; active: boolean };

function useGalleryCatalog({ projectId, nodeId, items, active }: GallerySource) {
  const members = useMemo(() => items.map(item => item.versionId).join(','), [items]);
  const scope = projectId + ':' + nodeId;
  const key = scope + ':' + members;
  const [loaded, setLoaded] = useState<{ scope: string; key: string; catalog: GalleryCatalog }>();
  const [problem, setProblem] = useState<{ key: string; text: string }>();
  const catalog = members && loaded?.scope === scope ? loaded.catalog : undefined;
  const current = loaded?.key === key;
  const error = problem?.key === key ? problem.text : '';

  useEffect(() => {
    const api = window.forge?.project;
    if (!active || !members || !api || current) return;
    const controller = new AbortController();
    const { signal } = controller;
    setProblem(undefined);

    async function readCatalog() {
      const assets: AssetRef[] = [];
      const imageDimensions: GalleryCatalog['imageDimensions'] = {};
      let sourceRevision: string | undefined;
      let offset: number | null = 0;
      while (!signal.aborted && offset !== null) {
        const cursor: number = offset;
        const reply = await galleryReads(() => signal.aborted ? Promise.resolve(undefined) : api!.galleryPage({
          projectId, nodeId, sourceRevision, offset: cursor, limit: catalogBatchSize, includeImageDimensions: true,
        }));
        if (!reply || signal.aborted) return;
        if (!reply.ok) { setProblem({ key, text: reply.error.message }); return; }
        sourceRevision = reply.value.sourceRevision;
        assets.push(...reply.value.items);
        Object.assign(imageDimensions, reply.value.imageDimensions);
        offset = reply.value.nextOffset;
      }
      if (!signal.aborted && sourceRevision) {
        setLoaded({ scope, key, catalog: { sourceRevision, items: assets, imageDimensions } });
      }
    }
    void readCatalog().catch(() => {
      if (!signal.aborted) setProblem({ key, text: 'The gallery could not be read.' });
    });
    return () => controller.abort();
  }, [active, current, key, projectId, nodeId, members, scope]);

  return { catalog, current, error };
}

export function GalleryCardPreview(props: GallerySource) {
  const { catalog, current } = useGalleryCatalog(props);
  if (!props.items.length) return null;
  return <div className="gallery-mosaic-preview" aria-hidden="true">
    {catalog && <GalleryMosaic projectId={props.projectId} nodeId={props.nodeId} catalog={catalog}
      active={props.active && current} interactive={false} />}
  </div>;
}

type ViewerSource = GalleryScope & { asset: AssetRef; sourceRevision: string };

function GalleryOriginal({ asset, projectId, nodeId, sourceRevision }: ViewerSource) {
  const [src, setSrc] = useState<string>();
  const [error, setError] = useState('');
  useEffect(() => {
    const api = window.forge?.project;
    if (!api) return;
    if (vectorFormat(asset.format)) {
      const controller = new AbortController();
      const { signal } = controller;
      void api.galleryPreview({ projectId, nodeId, sourceRevision, versionId: asset.versionId, thumbnailEdge: 1536 })
        .then(async reply => {
          if (signal.aborted) return;
          if (!reply.ok) { setError(reply.error.message); return; }
          const image = await visualPreview(reply.value, signal, 1536);
          if (signal.aborted) return;
          if (image) setSrc(image);
          else setError(asset.format === 'eps' ? 'EPS preview needs Ghostscript or embedded TIFF artwork.' : 'The artwork preview is unavailable.');
        }).catch(() => { if (!signal.aborted) setError('The artwork could not be displayed.'); });
      return () => controller.abort();
    }
    let active = true;
    let lease: string | undefined;
    void api.galleryOpenImage({ projectId, nodeId, sourceRevision, versionId: asset.versionId, format: asset.format })
      .then(reply => {
        if (!reply.ok) { if (active) setError(reply.error.message); return; }
        lease = reply.value.src;
        if (active) setSrc(lease);
        else void api.releaseImage(lease).catch(() => {});
      }).catch(() => { if (active) setError('The image could not be opened.'); });
    return () => {
      active = false;
      if (lease) void api.releaseImage(lease).catch(() => {});
    };
  }, [asset.format, asset.versionId, projectId, nodeId, sourceRevision]);
  if (error) return <p role="alert">{error}</p>;
  if (!src) return <p role="status">Opening image…</p>;
  return <img className="gallery-original" src={src} alt={asset.name} onError={() => setError('The image could not be displayed.')} />;
}

function GalleryViewer({ asset, projectId, nodeId, sourceRevision, poster, onClose }: ViewerSource & {
  poster?: string | null; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const format = asset.format;
  const isVideo = videoFormat(format);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    const setFullscreen = window.forge?.setGalleryImageFullscreen;
    if (isVideo || !setFullscreen) return;
    void setFullscreen(true).catch(() => {});
    return () => { void setFullscreen(false).catch(() => {}); };
  }, [isVideo]);
  return <dialog ref={dialog} className="gallery-viewer" aria-label={asset.name}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape' && !event.repeat) { event.preventDefault(); onClose(); }
    }}>
    {isVideo
      ? <VideoPlayer projectId={projectId} nodeId={nodeId} sourceRevision={sourceRevision} versionId={asset.versionId}
          format={format} name={asset.name} poster={poster} onClose={onClose} />
      : <>
        <GalleryOriginal asset={asset} projectId={projectId} nodeId={nodeId} sourceRevision={sourceRevision} />
        <button type="button" className="gallery-close-image" autoFocus aria-label="Close image" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </>}
  </dialog>;
}

type Props = GalleryScope & {
  items: GalleryItem[]; busy: boolean; visible: boolean;
  onImport: () => void; onChange: (items: GalleryItem[]) => void;
};

export function GalleryPlain({ projectId, nodeId, items, busy, visible, onImport, onChange }: Props) {
  const section = useRef<HTMLElement>(null);
  const [viewer, setViewer] = useState<{ asset: AssetRef; sourceRevision: string; trigger: HTMLButtonElement; poster?: string | null }>();
  const [menu, setMenu] = useState<{ asset: AssetRef; screen: { x: number; y: number }; trigger: HTMLButtonElement }>();
  const { catalog, current, error } = useGalleryCatalog({ projectId, nodeId, items, active: visible && !busy });

  function move(index: number, delta: number) {
    const next = [...items];
    const target = index + delta;
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  }

  function openMenu(event: MouseEvent<HTMLButtonElement>, asset: AssetRef) {
    event.preventDefault();
    if (busy) return;
    const trigger = event.currentTarget;
    const bounds = trigger.getBoundingClientRect();
    const screen = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: bounds.left, y: bounds.bottom };
    setMenu({ asset, screen, trigger });
  }

  const menuIndex = menu ? items.findIndex(item => item.assetId === menu.asset.assetId) : -1;
  const menuCommands: Command[] = menu && menuIndex >= 0 ? [
    { label: videoFormat(menu.asset.format) ? 'Delete video' : 'Delete photo', icon: <Trash2 size={15} />,
      run: () => onChange(items.filter(item => item.assetId !== menu.asset.assetId)) },
    { label: 'Move earlier', disabled: menuIndex === 0, run: () => move(menuIndex, -1) },
    { label: 'Move later', disabled: menuIndex === items.length - 1, run: () => move(menuIndex, 1) },
  ] : [];

  return <section ref={section} className="gallery-plain" aria-label="Gallery media" tabIndex={-1}>
    <div className="gallery-toolbar">
      <button className="primary" disabled={busy} onClick={onImport}>Import media</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {!items.length && <p>Drop images, vector artwork or videos here.</p>}
    {!!items.length && !catalog && !busy && !error && <p role="status">Reading Gallery…</p>}
    {catalog && <GalleryMosaic projectId={projectId} nodeId={nodeId} catalog={catalog}
      active={visible && !busy && current} interactive busy={busy || !current}
      onOpen={(asset, trigger, poster) => setViewer({ asset, sourceRevision: catalog.sourceRevision, trigger, poster })} onMenu={openMenu} />}
    {menu && menuCommands.length > 0 && createPortal(<SpaceCommandMenu title="Gallery actions" screen={menu.screen} commands={menuCommands}
      onClose={focus => { if (focus) menu.trigger.focus({ preventScroll: true }); setMenu(undefined); }}
      onSelect={command => { section.current?.focus({ preventScroll: true }); setMenu(undefined); command.run?.(); }} />, document.body)}
    {viewer && <GalleryViewer asset={viewer.asset} sourceRevision={viewer.sourceRevision} projectId={projectId} nodeId={nodeId}
      poster={viewer.poster} onClose={() => {
        setViewer(undefined);
        requestAnimationFrame(() => (viewer.trigger.isConnected ? viewer.trigger : section.current)?.focus({ preventScroll: true }));
      }} />}
  </section>;
}
