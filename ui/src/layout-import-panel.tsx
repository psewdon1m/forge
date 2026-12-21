import { useEffect, useState } from 'react';
import { FolderOpen, ImagePlus, Scan } from 'lucide-react';
import { layoutLinkedKey, layoutLocalKey, layoutMediaFormats, layoutImageFormats } from '../../apps/desktop/layout-media-source.mjs';
import type { AssetFormat, AssetRef, DataLink } from './project-api';

type Media = Pick<AssetRef, 'assetId' | 'name' | 'versionId' | 'format'>;
export type LayoutInput = { link: DataLink; label: string; asset?: AssetRef };
export type LayoutSource = { id: string; asset: Media; label: string; origin: 'linked' | 'imported'; nodeId: string;
  via?: { linkId: string; sourceRevision: string } };

export function importedLayoutSource(nodeId: string, asset: AssetRef): LayoutSource {
  return { id: layoutLocalKey(asset.assetId), nodeId, asset, label: 'Framework', origin: 'imported' };
}

export function useLayoutImports(projectId: string, nodeId: string, inputs: LayoutInput[], importRevision: string,
  inputRevision: DataLink[] | string, directoryEpoch: number, active = true, requiredSources?: ReadonlySet<string>) {
  const key = JSON.stringify(inputs);
  const [catalog, setCatalog] = useState<LayoutSource[]>([]);
  const [issues, setIssues] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !active) return;
    let current = true;
    const linked: LayoutInput[] = JSON.parse(key);
    const warnings: string[] = [];
    const imported = async () => {
      const required = requiredSources && [...requiredSources].filter(id => id.startsWith(layoutLocalKey('')));
      if (required?.length === 0) return [];
      const items: LayoutSource[] = [];
      let offset: number | null = 0;
      let sourceRevision: string | undefined;
      do {
        const reply = await api.galleryPage({ projectId, nodeId, offset, limit: 100, sourceRevision });
        if (!reply.ok) throw new Error(reply.error.message);
        for (const asset of reply.value.items) {
          if (!requiredSources || requiredSources.has(layoutLocalKey(asset.assetId))) items.push(importedLayoutSource(nodeId, asset));
        }
        ({ nextOffset: offset, sourceRevision } = reply.value);
      } while (offset !== null && current && (!required || items.length < required.length));
      return items;
    };
    const sources = async (input: LayoutInput): Promise<LayoutSource[]> => {
      const { link, label, asset } = input;
      const owner = link.source.nodeId;
      if (asset) return (!requiredSources || requiredSources.has(owner)) && layoutMediaFormats.includes(asset.format)
        ? [{ id: owner, nodeId: owner, label, asset, origin: 'linked' }] : [];
      const prefix = layoutLinkedKey(owner, '', false);
      const required = requiredSources && [...requiredSources].filter(id => id.startsWith(prefix));
      if (required?.length === 0) return [];
      const items: LayoutSource[] = [];
      let offset: number | null = 0;
      let sourceRevision: string | undefined;
      do {
        const reply = await api.linkedAssets({ projectId, targetId: nodeId, linkId: link.id, offset, limit: 100, sourceRevision });
        if (!reply.ok) throw new Error(reply.error.message);
        const revision = reply.value.sourceRevision;
        for (const asset of reply.value.items) {
          if (!asset.format || !layoutMediaFormats.includes(asset.format)) continue;
          const id = layoutLinkedKey(owner, asset.assetId, false);
          if (requiredSources && !requiredSources.has(id)) continue;
          items.push({ id, nodeId, asset: { ...asset, format: asset.format as AssetFormat },
            label, origin: 'linked', via: { linkId: link.id, sourceRevision: revision } });
        }
        ({ nextOffset: offset, sourceRevision } = reply.value);
      } while (offset !== null && current && (!required || items.length < required.length));
      return items;
    };
    const fallback = (label: string) => (error: unknown): LayoutSource[] => {
      warnings.push(label + ' · ' + (error instanceof Error ? error.message : 'Artwork is unavailable.'));
      return [];
    };
    setLoading(true);
    void (async () => {
      const items = await imported().catch(fallback('Imported'));
      for (const input of linked) {
        if (!current) return;
        items.push(...await sources(input).catch(fallback(input.label)));
      }
      if (!current) return;
      setCatalog([...new Map(items.map(item => [item.id, item])).values()]);
      setIssues(warnings);
      setLoading(false);
    })();
    return () => { current = false; };
  }, [key, importRevision, nodeId, projectId, inputRevision, directoryEpoch, active, requiredSources]);
  return { catalog, issues, loading };
}

export function LayoutImportPanel({ disabled, catalog, issues, loading, importing, selected, onImport, onPlace,
  masking, maskStatus, onMask }: {
  disabled: boolean; catalog: LayoutSource[]; issues: string[]; loading: boolean; importing: boolean;
  selected: string; onImport: () => void; onPlace: (source: string) => void;
  masking?: string; maskStatus?: string; onMask: (source: LayoutSource) => void;
}) {
  return <>
    <div className="layout-export-actions">
      <button type="button" disabled={disabled || importing} onClick={onImport}
        data-help="Add raster or vector images to this Framework’s library and place them as layers. You can also drop files on the canvas."><FolderOpen size={14}/> Import images…</button>
    </div>
    <div className="layout-import-catalog" aria-busy={loading || importing}>
      {maskStatus && <p className="layout-mask-status" role="status">{maskStatus}</p>}
      {(['linked', 'imported'] as const).map(origin => {
        const items = catalog.filter(entry => entry.origin === origin);
        const title = origin === 'linked' ? 'From inputs' : 'Imported';
        return <section key={origin} aria-label={title}>
          <h3>{title} <span>{items.length}</span></h3>
          {!items.length && <p>{loading ? 'Loading…' : origin === 'linked' ? 'Connect an image or file collection.' : 'Import images or drop them on the canvas.'}</p>}
          {items.length > 0 && <ul>{items.map(item => <li key={item.id} className="layout-import-item">
            <button type="button" title={`Place ${item.asset.name}`} aria-pressed={selected === item.id}
              data-help="Select this source, then click or drag on the canvas to place it."
              disabled={disabled || importing} onClick={() => onPlace(item.id)}>
              <ImagePlus size={15}/><span><strong>{item.asset.name}</strong>
                <small>{item.asset.format.toUpperCase()}{origin === 'linked' && item.label !== item.asset.name ? ` · ${item.label}` : ''}</small></span>
            </button>
            {origin === 'imported' && layoutImageFormats.includes(item.asset.format) && <button
              className="layout-auto-mask" type="button" title="Auto Mask with BiRefNet v2"
              aria-label={'Auto Mask ' + item.asset.name} disabled={disabled || importing || !!masking}
              data-help="Create a foreground PNG with transparency and keep the original in Imported. If the selected layer uses this image, switch it to the new PNG."
              onClick={() => onMask(item)}><Scan size={15} aria-hidden /></button>}
          </li>)}</ul>}
        </section>;
      })}
      {issues.map((issue, index) => <p role="status" className="workflow-status" data-state="error" key={index}>{issue}</p>)}
    </div>
  </>;
}
