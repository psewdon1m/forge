import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { File, FileAudio, FileImage, FileVideo, Folder, FolderOpen, TriangleAlert } from 'lucide-react';
import { loadVideoPoster } from './video-player';
import type { DirectoryEntry, DirectoryListing } from './project-api';

export type DirectoryCard = { projectId: string; nodeId: string };
export type DirectoryView = { expanded: string[][] };
export type DirectoryScope = { folder: string[]; excludedFolders: string[][] };
export const rootFolder: string[] = [];
export const rootDirectoryScope: DirectoryScope = { folder: rootFolder, excludedFolders: [] };
const viewCache = new Map<string, DirectoryView>();
const refreshEvent = 'forge:directory-refresh';
function serialRequests() {
  let pending: Promise<unknown> = Promise.resolve();
  return function enqueue<T>(request: () => Promise<T>) {
    const result = pending.then(request);
    pending = result.catch(() => {});
    return result;
  };
}
const folderQueue = serialRequests();
const thumbnailQueue = serialRequests();

export function samePath(first: string[], second: string[]) {
  return first.length === second.length && first.every((name, index) => name === second[index]);
}

function viewKey({ projectId, nodeId }: DirectoryCard) {
  return 'forge.directory.v1:' + projectId + ':' + nodeId;
}

function folderPath(input: unknown): input is string[] {
  return Array.isArray(input) && input.length <= 32 &&
    input.every(name => typeof name === 'string' && name.length > 0 && name.length <= 240);
}

export function directoryScope(payload: string): DirectoryScope {
  try {
    const stored: { folder?: unknown; excludedFolders?: unknown } | null = JSON.parse(payload);
    return {
      folder: folderPath(stored?.folder) && stored.folder.length ? stored.folder : rootFolder,
      excludedFolders: Array.isArray(stored?.excludedFolders) ? stored.excludedFolders.filter(folderPath) : [],
    };
  } catch { /* A legacy Directory uses the project root. */ }
  return rootDirectoryScope;
}

export function directoryPathKey(folder: string[]) {
  return folder.map(folderNameKey).join('/');
}

function folderNameKey(name: string) {
  return Array.from(name, character => {
    const upper = character.toUpperCase();
    return [...upper].length === 1 ? upper : character;
  }).join('');
}

export function isDirectoryExcluded(folder: string[], excluded: ReadonlySet<string>) {
  if (excluded.has('')) return true;
  let path = '';
  for (const part of folder) {
    path += (path ? '/' : '') + folderNameKey(part);
    if (excluded.has(path)) return true;
  }
  return false;
}

export function readDirectoryView(card: DirectoryCard): DirectoryView {
  const key = viewKey(card);
  const cached = viewCache.get(key);
  if (cached) return cached;
  const initial: DirectoryView = { expanded: [] };
  try {
    const stored: Partial<DirectoryView> | null = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (Array.isArray(stored?.expanded)) initial.expanded = stored.expanded.filter(folderPath);
  } catch { /* The tree can use in-memory state if profile storage is unavailable. */ }
  viewCache.set(key, initial);
  return initial;
}

export function saveDirectoryView(card: DirectoryCard, view: DirectoryView) {
  const key = viewKey(card);
  viewCache.set(key, view);
  try { localStorage.setItem(key, JSON.stringify(view)); }
  catch { /* The in-memory state still survives closing and reopening the object. */ }
}

export function notifyDirectoryRefresh(projectId: string) {
  window.dispatchEvent(new CustomEvent(refreshEvent, { detail: projectId }));
}

export function readDirectoryFolder(card: DirectoryCard, folder: string[], signal?: AbortSignal) {
  return folderQueue(async () => signal?.aborted ? undefined : window.forge?.project.directoryList({ ...card, folder, metadataOnly: true }));
}

function sameListing(current: DirectoryListing | undefined, next: DirectoryListing) {
  return current?.folderVersion === next.folderVersion && current.entries.length === next.entries.length &&
    current.entries.every((entry, index) => {
      const item = next.entries[index];
      return entry.name === item.name && entry.kind === item.kind && entry.bytes === item.bytes && entry.version === item.version;
    });
}

const fallbackRefresh = 15_000;

export function useDirectoryListing({ projectId, nodeId }: DirectoryCard, folder: string[], active: boolean) {
  const key = JSON.stringify([projectId, nodeId, folder]);
  const [state, setState] = useState<{ key: string; listing?: DirectoryListing; error?: string }>();

  useEffect(() => {
    if (!active || !window.forge?.project) return;
    const abort = new AbortController();
    let reading = false;
    let again = false;
    let timer = 0;

    async function refresh() {
      if (document.hidden || abort.signal.aborted) return;
      if (reading) { again = true; return; }
      window.clearTimeout(timer);
      reading = true;
      let delay = fallbackRefresh;
      try {
        const reply = await readDirectoryFolder({ projectId, nodeId }, folder, abort.signal);
        if (abort.signal.aborted || !reply) return;
        if (reply.ok) {
          setState(current => current?.key === key && sameListing(current.listing, reply.value)
            ? current : { key, listing: reply.value });
        } else if (reply.error.code === 'PROJECT_BUSY') {
          delay = 750;
        } else {
          const error = reply.error.message;
          setState(current => current?.key === key && current.error === error ? current : { key, error });
        }
      } catch {
        if (!abort.signal.aborted) setState({ key, error: 'Could not read this folder.' });
      } finally {
        reading = false;
        if (!abort.signal.aborted) {
          timer = window.setTimeout(refresh, again ? 0 : delay);
          again = false;
        }
      }
    }

    function onChange(event: Event) {
      if ((event as CustomEvent<string>).detail === projectId) void refresh();
    }

    window.addEventListener(refreshEvent, onChange);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    void refresh();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
      window.removeEventListener(refreshEvent, onChange);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, folder, key, nodeId, projectId]);

  return state?.key === key ? state : undefined;
}

function mediaKind(entry: DirectoryEntry) {
  if (entry.kind !== 'file') return undefined;
  const extension = entry.name.split('.').pop()?.toLowerCase();
  if (extension === 'png' || extension === 'apng' || extension === 'jpg' || extension === 'jpeg' || extension === 'webp' || extension === 'gif') return 'image';
  if (extension === 'webm' || extension === 'mp4' || extension === 'mov') return extension;
  if (extension === 'wav') return 'audio';
}

export function DirectoryIcon({ card, parent, entry, open = false }: {
  card: DirectoryCard; parent: string[]; entry: DirectoryEntry; open?: boolean;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string>();
  const media = mediaKind(entry);
  const { projectId, nodeId } = card;
  const { name, version } = entry;

  useEffect(() => {
    setSrc(undefined);
    if (!anchor.current || !version || !media || media === 'audio') return;
    const abort = new AbortController();
    const input = { projectId, nodeId, entry: { parent, name, version } };
    const observer = new IntersectionObserver(([item]) => {
      if (!item?.isIntersecting) return;
      observer.disconnect();
      void thumbnailQueue(async () => {
        if (abort.signal.aborted) return;
        if (media === 'image') {
          const result = await window.forge?.project.directoryPreview(input);
          if (result?.ok && result.value.kind === 'image' && !abort.signal.aborted) setSrc(result.value.src);
        } else {
          const poster = await loadVideoPoster({ ...input, format: media }, abort.signal);
          if (poster && !abort.signal.aborted) setSrc(poster);
        }
      }).catch(() => {});
    });
    observer.observe(anchor.current);
    return () => { observer.disconnect(); abort.abort(); };
  }, [projectId, nodeId, parent, name, version, media]);

  const Icon = entry.kind === 'folder' ? (open ? FolderOpen : Folder) : entry.kind === 'unavailable' ? TriangleAlert
    : media === 'image' ? FileImage : media === 'audio' ? FileAudio : media ? FileVideo : File;
  return <span className={media && media !== 'audio' ? 'directory-icon directory-media' : 'directory-icon'} ref={anchor} aria-hidden="true">
    {src ? <img className="directory-thumbnail" src={src} alt="" draggable={false} /> : <Icon size={15} />}
  </span>;
}

const compactPreviewRows = 8;
const previewRowHeight = 16;
const previewMediaHeight = 28;
const previewRowGap = 4;
const previewRowStyles = {
  '--directory-preview-row': previewRowHeight + 'px',
  '--directory-preview-media-row': previewMediaHeight + 'px',
  '--directory-preview-row-gap': previewRowGap + 'px',
} as CSSProperties;

function previewRowsThatFit(rowHeights: number[], available: number) {
  let used = 0;
  for (const [index, height] of rowHeights.entries()) {
    used += height + (index === 0 ? 0 : previewRowGap);
    const footer = index + 1 < rowHeights.length ? previewRowGap + previewRowHeight : 0;
    if (used + footer > available) return index;
  }
  return rowHeights.length;
}

export function DirectoryCardPreview({ projectId, nodeId, scope, active }: DirectoryCard & { scope: DirectoryScope; active: boolean }) {
  const { folder, excludedFolders } = scope;
  const excluded = useMemo(() => new Set(excludedFolders.map(directoryPathKey)), [excludedFolders]);
  const folderExcluded = isDirectoryExcluded(folder, excluded);
  const view = useDirectoryListing({ projectId, nodeId }, folder, active && !folderExcluded);
  const viewport = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  const listed = view?.listing?.entries;
  const entries = useMemo(() => excluded.size === 0 ? listed :
    listed?.filter(entry => !excluded.has(directoryPathKey([...folder, entry.name]))),
    [listed, excluded, folder]);
  const rowHeights = useMemo(() => entries?.map(entry => {
    const media = mediaKind(entry);
    return media && media !== 'audio' ? previewMediaHeight : previewRowHeight;
  }) ?? [], [entries]);
  const hasEntries = rowHeights.length > 0;

  useLayoutEffect(() => {
    if (!hasEntries || !active || !viewport.current) return;
    const observer = new ResizeObserver(([box]) => setAvailable(box.contentRect.height));
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, [active, hasEntries]);

  const compactRows = rowHeights.slice(0, compactPreviewRows);
  const compactHeight = compactRows.reduce((height, row) => height + row + previewRowGap, -previewRowGap) +
    (rowHeights.length > compactRows.length ? previewRowGap + previewRowHeight : 0);
  const count = previewRowsThatFit(rowHeights, Math.max(compactHeight, available));
  const remaining = rowHeights.length - count;
  const name = folder.length ? folder.join(' / ') : 'Project root';
  return <div className="directory-card-preview" aria-label="Directory preview">
    <span className="directory-preview-path">{name}</span>
    {folderExcluded && <span>Excluded from indexing</span>}
    {!folderExcluded && view?.error && <span title={view.error}>Folder unavailable</span>}
    {!folderExcluded && entries && (hasEntries ? <div className="directory-preview-rows" ref={viewport} style={{ ...previewRowStyles, minHeight: compactHeight }}>
        <ul>{entries.slice(0, count).map(entry => <li key={entry.name}>
          <DirectoryIcon card={{ projectId, nodeId }} parent={folder} entry={entry} />
          <span>{entry.name}</span>
        </li>)}</ul>
        {remaining > 0 && <span className="directory-preview-more">+{remaining} more</span>}
      </div> : <span>Empty folder</span>)}
  </div>;
}
