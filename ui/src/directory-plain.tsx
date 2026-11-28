import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, ClipboardPaste, Copy, Crosshair, FilePlus, FolderCheck, FolderOpen, FolderPlus, FolderX, Maximize, Pencil, RefreshCw, Scan, Scissors, Trash2 } from 'lucide-react';
import { ProjectDialog, type Command } from './project-chrome';
import { SpaceCommandMenu } from './space-navigation';
import {
  DirectoryIcon, directoryPathKey, isDirectoryExcluded, notifyDirectoryRefresh, readDirectoryFolder, readDirectoryView, rootFolder,
  samePath, saveDirectoryView, useDirectoryListing, type DirectoryCard, type DirectoryScope, type DirectoryView,
} from './directory-preview';
import type { DirectoryChange, DirectoryEntry, DirectorySelection, ProjectPosition } from './project-api';

export const directoryType = 'forge.directory';

type Props = DirectoryCard & {
  revision: number;
  scope: DirectoryScope;
  busy: boolean;
  visible: boolean;
  onSelectFolder: (folder: string[]) => Promise<boolean>;
  onSetExcluded: (folder: string[], excluded: boolean) => Promise<boolean>;
};
type Target = { parent: string[]; entry?: DirectoryEntry };
type NameForm = { kind: 'createFolder' | 'createFile'; folder: string[] } | { kind: 'rename'; entry: DirectorySelection };
type Tree = {
  card: DirectoryCard;
  view: DirectoryView;
  previewFolder: string[];
  excluded: ReadonlySet<string>;
  pending: boolean;
  visible: boolean;
  toggle: (folder: string[]) => void;
  menu: (event: MouseEvent<HTMLElement>, target: Target) => void;
};
let clipboard: { projectId: string; mode: 'copy' | 'cut'; entry: DirectorySelection } | undefined;

function beneath(path: string[], parent: string[]) {
  return path.length >= parent.length && parent.every((name, index) => path[index] === name);
}

function showPath(expanded: string[][], folder: string[]) {
  const next = expanded.slice();
  for (let length = 1; length <= folder.length; length++) {
    const path = folder.slice(0, length);
    if (!next.some(entry => samePath(entry, path))) next.push(path);
  }
  return next;
}

function pastedName(name: string, entries: DirectoryEntry[]) {
  const used = new Set(entries.map(entry => entry.name.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  const period = name.lastIndexOf('.');
  const extension = period > 0 && name.length - period <= 24 ? name.slice(period) : '';
  const title = extension ? name.slice(0, period) : name;
  for (let index = 1; ; index++) {
    const suffix = index === 1 ? ' (copy)' : ' (copy ' + index + ')';
    const stem = title.slice(0, 240 - suffix.length - extension.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
    const candidate = stem + suffix + extension;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

function DirectoryBranch({ tree, parent, entry }: { tree: Tree; parent: string[]; entry?: DirectoryEntry }) {
  const folder = !entry || entry.kind === 'folder';
  const path = useMemo(() => entry ? [...parent, entry.name] : parent, [parent, entry?.name]);
  const open = !entry || (folder && tree.view.expanded.some(item => samePath(item, path)));
  const preview = folder && directoryPathKey(tree.previewFolder) === directoryPathKey(path);
  const excluded = folder && isDirectoryExcluded(path, tree.excluded);
  const label = entry?.name ?? 'Project root';
  const { listing, error } = useDirectoryListing(tree.card, path, open && tree.visible) ?? {};

  return <li className="directory-branch">
    <button className="directory-entry" type="button" aria-label={label} title={label}
      aria-expanded={entry?.kind === 'folder' ? open : undefined}
      aria-description={excluded ? 'Excluded from indexing' : preview ? 'Selected for preview and outputs' : undefined}
      data-preview={preview || undefined} data-excluded={excluded || undefined}
      aria-haspopup="menu" onContextMenu={event => tree.menu(event, { parent, entry })}
      onClick={entry?.kind === 'folder' && !tree.pending ? () => tree.toggle(path) : undefined}>
      {entry?.kind === 'folder' && (open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />)}
      {entry ? <DirectoryIcon card={tree.card} parent={parent} entry={entry} open={open} /> : <FolderOpen size={15} aria-hidden />}
      <span className="directory-entry-name">{label}</span>
      {excluded && <span className="directory-excluded-marker" aria-hidden="true">Excluded</span>}
      {preview && <span className="directory-preview-marker" aria-hidden="true">Preview</span>}
    </button>
    {open && <ul className="directory-children">
      {listing?.entries.map(child => <DirectoryBranch key={child.name} tree={tree} parent={path} entry={child} />)}
      {error && <li className="directory-branch-status" role="alert">{error}</li>}
      {!error && !listing && <li className="directory-branch-status" role="status">Reading folder…</li>}
      {listing?.entries.length === 0 && <li className="directory-branch-status">Empty folder</li>}
    </ul>}
  </li>;
}

export function DirectoryPlain({ projectId, nodeId, revision, scope, busy, visible, onSelectFolder, onSetExcluded }: Props) {
  const card = { projectId, nodeId };
  const { folder: previewFolder, excludedFolders } = scope;
  const excluded = useMemo(() => new Set(excludedFolders.map(directoryPathKey)), [excludedFolders]);
  const [view, setView] = useState(() => readDirectoryView(card));
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [menu, setMenu] = useState<{ screen: ProjectPosition; target: Target }>();
  const [form, setForm] = useState<NameForm>();
  const [name, setName] = useState('');
  const working = useRef(false);
  const menuTrigger = useRef<HTMLElement | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const treeElement = useRef<HTMLUListElement>(null);
  const zoomTree = useCallback((zoom: number, anchor?: ProjectPosition) => {
    const pane = viewport.current;
    const tree = treeElement.current;
    if (!pane || !tree) return;
    const previous = Number(tree.style.zoom) || 1;
    const ratio = zoom / previous;
    const left = anchor ? (pane.scrollLeft + anchor.x) * ratio - anchor.x : 0;
    const top = anchor ? (pane.scrollTop + anchor.y) * ratio - anchor.y : 0;
    tree.style.zoom = String(zoom);
    pane.scrollTo(left, top);
  }, []);
  useEffect(() => {
    const pane = viewport.current;
    if (!pane || !visible) return;
    const wheel = (event: WheelEvent) => {
      const tree = treeElement.current;
      if (!tree || !event.ctrlKey || event.altKey || event.metaKey || !event.deltaY) return;
      event.preventDefault();
      const previous = Number(tree.style.zoom) || 1;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? pane.clientHeight : 1;
      const zoom = Math.max(Math.min(0.01, previous), Math.min(4, previous * Math.exp(-event.deltaY * unit * 0.002)));
      const bounds = pane.getBoundingClientRect();
      zoomTree(zoom, { x: event.clientX - bounds.left, y: event.clientY - bounds.top });
    };
    pane.addEventListener('wheel', wheel, { passive: false });
    return () => pane.removeEventListener('wheel', wheel);
  }, [visible, zoomTree]);

  function fitAll() {
    const pane = viewport.current;
    const tree = treeElement.current;
    if (!pane || !tree || !pane.clientWidth || !pane.clientHeight) return;
    const size = tree.getBoundingClientRect();
    if (!size.width || !size.height) return;
    const previous = Number(tree.style.zoom) || 1;
    zoomTree(Math.min(1, previous * pane.clientWidth / size.width, previous * pane.clientHeight / size.height));
  }
  const closeMenu = useCallback((focus: boolean) => {
    if (focus) menuTrigger.current?.focus({ preventScroll: true });
    setMenu(undefined);
  }, []);

  function update(next: DirectoryView) {
    setView(next);
    saveDirectoryView(card, next);
  }

  function reload() {
    notifyDirectoryRefresh(projectId);
  }

  function folderStateAfter(action: DirectoryChange) {
    let expanded = view.expanded;
    let preview: string[] | undefined = previewFolder;
    if (action.kind === 'rename' || action.kind === 'move' || action.kind === 'delete') {
      const source = [...action.parent, action.name];
      const next = action.kind === 'rename' ? [...action.parent, action.newName]
        : action.kind === 'move' ? [...action.destination, action.name] : undefined;
      const translate = (folder: string[]) => !beneath(folder, source) ? folder
        : next ? [...next, ...folder.slice(source.length)] : undefined;
      expanded = expanded.flatMap(folder => { const path = translate(folder); return path ? [path] : []; });
      preview = translate(previewFolder);
    }
    if (action.kind === 'createFile' || action.kind === 'createFolder') expanded = showPath(expanded, action.parent);
    if (action.kind === 'copy' || action.kind === 'move') expanded = showPath(expanded, action.destination);
    return { expanded, preview };
  }

  async function change(action: DirectoryChange | (() => Promise<DirectoryChange | undefined>)) {
    const api = window.forge?.project;
    if (!api || working.current || busy) return;
    working.current = true;
    setPending(true);
    setNotice(undefined);
    try {
      const resolved = typeof action === 'function' ? await action() : action;
      if (!resolved) return;
      const result = await api.changeDirectory({ ...card, baseRevision: revision, change: resolved });
      if (!result.ok) { setNotice({ text: result.error.message, error: true }); return; }
      if (!result.value) { setNotice({ text: 'Delete canceled' }); return; }
      if (resolved.kind === 'move') clipboard = undefined;
      const { expanded, preview } = folderStateAfter(resolved);
      update({ expanded });
      setForm(undefined);
      reload();
      if (!preview) {
        setNotice({ text: 'Entry deleted. Choose a folder for the preview and outputs.' });
        return;
      }
      if (!samePath(preview, previewFolder) && !(await onSelectFolder(preview))) {
        setNotice({ text: 'The entry changed. Select the Directory folder again to update the preview and outputs.', error: true });
        return;
      }
      const completed = { createFolder: 'Folder created', createFile: 'File created', rename: 'Entry renamed', move: 'Entry moved',
        copy: 'Entry copied', delete: 'Entry deleted' };
      setNotice({ text: completed[resolved.kind] });
    } catch {
      setNotice({ text: 'Could not confirm the Directory change. Refresh the tree to check.', error: true });
    } finally {
      working.current = false;
      setPending(false);
    }
  }

  async function readDestination(folder: string[]) {
    const result = await readDirectoryFolder(card, folder);
    if (result?.ok) return result.value;
    setNotice({ text: result?.error.message ?? 'Could not read the destination.', error: true });
  }

  async function checkedSelection(entry: DirectorySelection) {
    const result = await window.forge?.project.directorySelectionVersion({ ...card, entry });
    if (result?.ok) return { ...entry, version: result.value };
    setNotice({ text: result?.error.message ?? 'Could not verify this entry.', error: true });
  }

  async function prepareSelection(entry: DirectorySelection, use: (selection: DirectorySelection) => void) {
    if (working.current || busy) return;
    working.current = true;
    setPending(true);
    setNotice(undefined);
    try {
      const selected = await checkedSelection(entry);
      if (selected) use(selected);
    } catch {
      setNotice({ text: 'Could not verify this entry.', error: true });
    } finally {
      working.current = false;
      setPending(false);
    }
  }

  function submit() {
    if (!form || !name.trim()) return;
    if (form.kind === 'rename') {
      if (form.entry.name !== name) void change({ kind: 'rename', ...form.entry, newName: name });
      return;
    }
    const { folder, kind } = form;
    void change(async () => {
      const listing = await readDestination(folder);
      return listing && { kind, parent: folder, folderVersion: listing.folderVersion, name };
    });
  }

  function paste(folder: string[]) {
    const source = clipboard;
    if (!source || source.projectId !== projectId) return;
    void change(async () => {
      const listing = await readDestination(folder);
      if (!listing) return;
      const target = { destination: folder, destinationVersion: listing.folderVersion };
      return source.mode === 'cut' ? { kind: 'move', ...source.entry, ...target }
        : { kind: 'copy', entry: source.entry, ...target, newName: pastedName(source.entry.name, listing.entries) };
    });
  }

  function commands(target: Target): Command[] {
    const { entry, parent } = target;
    const folder = !entry ? rootFolder : entry.kind === 'folder' ? [...parent, entry.name] : undefined;
    const explicitlyExcluded = !!folder && excluded.has(directoryPathKey(folder));
    const inheritedExclusion = !!folder?.length && isDirectoryExcluded(parent, excluded);
    const folderExcluded = !!folder && (explicitlyExcluded || inheritedExclusion);
    const selection = entry?.version ? { parent, name: entry.name, version: entry.version } : undefined;
    function create(kind: 'createFile' | 'createFolder', path: string[]) {
      setName('');
      setForm({ kind, folder: path });
    }
    function copy(mode: 'copy' | 'cut', source: DirectorySelection) {
      clipboard = { projectId, mode, entry: source };
      setNotice({ text: mode === 'copy' ? 'Copied ' + source.name : 'Cut ' + source.name });
    }
    const available = clipboard?.projectId === projectId ? clipboard : undefined;
    return [
      ...(folder ? [
        { label: 'New file…', icon: <FilePlus size={14} />, run: () => create('createFile', folder) },
        { label: 'New folder…', icon: <FolderPlus size={14} />, run: () => create('createFolder', folder) },
      ] : []),
      ...(selection ? [
        { label: 'Copy', icon: <Copy size={14} />, run: () => { void prepareSelection(selection, entry => copy('copy', entry)); } },
        { label: 'Cut', icon: <Scissors size={14} />, run: () => { void prepareSelection(selection, entry => copy('cut', entry)); } },
      ] : []),
      ...(folder ? [
        { label: 'Paste', icon: <ClipboardPaste size={14} />, disabled: !available ||
          (available.mode === 'cut' && samePath(folder, available.entry.parent)) ||
          beneath(folder, [...available.entry.parent, available.entry.name]),
        run: () => paste(folder) },
        { label: 'Use for preview and outputs', icon: <Scan size={14} />, disabled: folderExcluded ||
          directoryPathKey(folder) === directoryPathKey(previewFolder), run: () => {
          setNotice(undefined);
          void onSelectFolder(folder);
        } },
        { label: folderExcluded ? 'Include in indexing' : 'Exclude from indexing',
          icon: folderExcluded ? <FolderCheck size={14} /> : <FolderX size={14} />,
          disabled: inheritedExclusion && !explicitlyExcluded,
          run: () => { setNotice(undefined); void onSetExcluded(folder, !explicitlyExcluded); } },
      ] : []),
      ...(selection ? [
        { label: 'Rename…', icon: <Pencil size={14} />, run: () => {
          void prepareSelection(selection, entry => { setName(entry.name); setForm({ kind: 'rename', entry }); });
        } },
        { label: 'Delete…', icon: <Trash2 size={14} />, run: () => {
          void change(async () => {
            const entry = await checkedSelection(selection);
            return entry && { kind: 'delete', ...entry };
          });
        } },
      ] : []),
      { label: 'Refresh tree', icon: <RefreshCw size={14} />, run: () => { setNotice(undefined); reload(); } },
    ];
  }

  function openMenu(event: MouseEvent<HTMLElement>, target: Target) {
    event.preventDefault();
    event.stopPropagation();
    if (pending || busy || form) return;
    const trigger = event.currentTarget;
    const bounds = trigger.getBoundingClientRect();
    const screen = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: bounds.left, y: bounds.bottom };
    menuTrigger.current = trigger;
    setMenu({ screen, target });
  }

  const tree: Tree = { card, view, previewFolder, excluded, pending: pending || busy, visible, menu: openMenu, toggle: folder => {
    const open = view.expanded.some(item => samePath(item, folder));
    update({ ...view, expanded: open ? view.expanded.filter(item => !samePath(item, folder)) : [...view.expanded, folder] });
  } };
  const dialogTitle = form?.kind === 'rename' ? 'Rename entry' : form?.kind === 'createFolder' ? 'New folder' : 'New file';
  const submitLabel = form?.kind === 'rename' ? 'Save name' : form?.kind === 'createFolder' ? 'Create folder' : 'Create file';

  return <section className="directory-plain" aria-label="Project Directory" onContextMenu={event => openMenu(event, { parent: rootFolder })}>
    {notice && !form && <p className="directory-notice" role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    <div ref={viewport} className="directory-viewport">
      <ul ref={treeElement} className="directory-tree" aria-label="Directory tree"><DirectoryBranch tree={tree} parent={rootFolder} /></ul>
    </div>
    <div className="tools directory-tools" role="group" aria-label="Directory view controls">
      <button type="button" aria-label="Fit all" title="Fit all" onClick={fitAll}><Maximize size={15} aria-hidden /></button>
      <button type="button" aria-label="Reset view" title="Reset view" onClick={() => zoomTree(1)}><Crosshair size={15} aria-hidden /></button>
    </div>
    {menu && createPortal(<div className="directory-menu-layer">
      <SpaceCommandMenu title="Directory actions" screen={menu.screen} commands={commands(menu.target)} onClose={closeMenu}
        onSelect={command => { closeMenu(true); command.run?.(); }} />
    </div>, document.body)}
    {form && <ProjectDialog title={dialogTitle} onClose={() => { if (!pending) setForm(undefined); }}>
      <form onSubmit={event => { event.preventDefault(); submit(); }}
        onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}>
        <label>{form.kind === 'rename' ? 'New name' : form.kind === 'createFolder' ? 'Folder name' : 'File name'}
          <input autoFocus maxLength={240} value={name} readOnly={pending} onChange={event => setName(event.currentTarget.value)} />
        </label>
        {notice?.error && <p role="alert">{notice.text}</p>}
        <div className="dialog-actions">
          <button type="button" disabled={pending} onClick={() => setForm(undefined)}>Cancel</button>
          <button className="primary" disabled={pending || !name.trim() || (form.kind === 'rename' && name === form.entry.name)}>{submitLabel}</button>
        </div>
      </form>
    </ProjectDialog>}
  </section>;
}
