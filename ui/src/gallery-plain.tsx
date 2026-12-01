import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Trash2 } from 'lucide-react';
import { SpaceCommandMenu } from './space-navigation';
import type { Command } from './project-chrome';
import type { AssetRef, GalleryItem } from './project-api';
import { GalleryMosaic, galleryReads, type GalleryCatalog } from './gallery-mosaic';
import { FileViewer } from './file-viewer';
import { videoFormat } from './video-player';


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

type Props = GalleryScope & {
  items: GalleryItem[]; busy: boolean; visible: boolean;
  onImport: () => void; onChange: (items: GalleryItem[]) => void;
};

export function GalleryPlain({ projectId, nodeId, items, busy, visible, onImport, onChange }: Props) {
  const section = useRef<HTMLElement>(null);
  const [viewer, setViewer] = useState<{ asset: AssetRef; sourceRevision: string; poster?: string | null }>();
  const [menu, setMenu] = useState<{ asset: AssetRef; screen: { x: number; y: number }; trigger: HTMLButtonElement }>();
  const { catalog, current, error } = useGalleryCatalog({ projectId, nodeId, items, active: visible && !busy });

  function tile(versionId: string) {
    return section.current?.querySelector<HTMLButtonElement>('.gallery-tile[data-version="' + CSS.escape(versionId) + '"]');
  }

  function navigateViewer(step: -1 | 1) {
    if (!viewer || !catalog || !current || busy) return false;
    const index = catalog.items.findIndex(asset => asset.versionId === viewer.asset.versionId);
    if (index < 0) return false;
    const asset = catalog.items[index + step];
    if (!asset) return false;
    const poster = videoFormat(asset.format) ? tile(asset.versionId)?.querySelector('img')?.getAttribute('src') : undefined;
    setViewer({ asset, sourceRevision: catalog.sourceRevision, poster });
    return true;
  }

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
      onOpen={(asset, poster) => setViewer({ asset, sourceRevision: catalog.sourceRevision, poster })} onMenu={openMenu} />}
    {menu && menuCommands.length > 0 && createPortal(<SpaceCommandMenu title="Gallery actions" screen={menu.screen} commands={menuCommands}
      onClose={focus => { if (focus) menu.trigger.focus({ preventScroll: true }); setMenu(undefined); }}
      onSelect={command => { section.current?.focus({ preventScroll: true }); setMenu(undefined); command.run?.(); }} />, document.body)}
    {viewer && <FileViewer asset={viewer.asset} sourceRevision={viewer.sourceRevision} projectId={projectId} nodeId={nodeId}
      poster={viewer.poster} onNavigate={navigateViewer} onClose={() => {
        setViewer(undefined);
        requestAnimationFrame(() => {
          const selected = tile(viewer.asset.versionId);
          selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          (selected ?? section.current)?.focus({ preventScroll: true });
        });
      }} />}
  </section>;
}
