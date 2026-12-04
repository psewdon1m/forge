import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Film, Image as ImageIcon } from 'lucide-react';
import { comparisonCamera, comparisonFit, comparisonModes as modes, ComparisonStage, type ComparisonCamera, type ComparisonMode, type ComparisonFile } from './comparison-stage';
import { videoFormat } from './video-player';
import type { MediaView } from './media-view-tools';
import type { AnalysisTarget } from './project-api';

type MediaInput = { linkId: string; source: string; editorId?: string };
type CatalogFile = ComparisonFile & { id: string };
export const ComparisonSources = createContext<ReadonlyMap<string, MediaInput[]>>(new Map());
const fileBatch = 96;
const viewUpdates = new EventTarget();

type FileView = { id: string; tools: MediaView };
type View = { a?: string; b?: string; viewA?: FileView; viewB?: FileView;
  mode: ComparisonMode; horizontal: number; vertical: number; opacity: number; camera: ComparisonCamera };
const defaultView: View = { mode: 'sideBySide', horizontal: 50, vertical: 50, opacity: 50, camera: comparisonFit };

function readView(key: string): View {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<View>;
    const percentage = (n: number | undefined) => typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 50;
    return { a: value.a, b: value.b, viewA: value.viewA, viewB: value.viewB,
      mode: modes.find(([mode]) => mode === value.mode)?.[0] ?? defaultView.mode,
      horizontal: percentage(value.horizontal), vertical: percentage(value.vertical), opacity: percentage(value.opacity),
      camera: value.camera ? comparisonCamera(value.camera.scale, value.camera.x, value.camera.y) : comparisonFit };
  } catch {
    return defaultView;
  }
}

function useMediaCatalog(projectId: string, targetId: string) {
  const key = JSON.stringify(useContext(ComparisonSources).get(targetId) ?? []);
  const [generation, setGeneration] = useState(0);
  const revision = key + ':' + generation;
  const [catalog, setCatalog] = useState<{ revision: string; files: CatalogFile[]; unavailable: boolean }>();
  useEffect(() => {
    const inputs: MediaInput[] = JSON.parse(key);
    if (!inputs.some(input => input.editorId)) return;
    return window.forge?.project.onLiveEditorChanged((project, node) => {
      if (project === projectId && inputs.some(input => input.editorId === node)) setGeneration(current => current + 1);
    });
  }, [key, projectId]);
  useEffect(() => {
    const api = window.forge?.project;
    const inputs: MediaInput[] = JSON.parse(key);
    if (!api || !inputs.length) return;
    let active = true;
    async function load() {
      const files = new Map<string, CatalogFile>();
      let unavailable = false;
      for (const { linkId, editorId } of inputs) {
        try {
          const input = { projectId, targetId, linkId };
          const reply = await api!.comparisonMedia(input);
          if (!active) return;
          if (reply.ok) {
            const { sourceRevision, items } = reply.value;
            for (const { name, versionId, format } of items) {
              const id = editorId ? 'editor:' + linkId : versionId;
              if (!files.has(id)) files.set(id, { id, name: editorId ? name + ' (Editor)' : name, kind: videoFormat(format) ? 'video' : 'image',
                selection: { ...input, sourceRevision, versionId, format } });
            }
          } else if (reply.error.code !== 'LINK_INCOMPATIBLE') unavailable = true;
        } catch {
          unavailable = true;
        }
        if (!active) return;
      }
      setCatalog({ revision, files: [...files.values()], unavailable });
    }
    void load();
    return () => { active = false; };
  }, [key, projectId, targetId, revision]);
  return { current: catalog?.revision === revision ? catalog : undefined, connected: key !== '[]' };
}

function selectedPair(files: CatalogFile[], aId?: string, bId?: string): [CatalogFile | undefined, CatalogFile | undefined] {
  const a = files.find(file => file.id === aId);
  const b = files.find(file => file.id === bId);
  const other = (file: CatalogFile) => files.find(item => item !== file && item.kind === file.kind)
    ?? files.find(item => item !== file);
  if (a && b) return [a, b];
  if (a) return [a, other(a)];
  if (b) return [other(b), b];
  const images = files.filter(file => file.kind === 'image');
  const videos = files.filter(file => file.kind === 'video');
  const first = files.find(file => file.kind === 'image' ? images.length > 1 : videos.length > 1);
  return first ? [first, other(first)] : [files[0], files[1]];
}

function FileList({ files, pair, slot, onSlot, onPick }: {
  files: CatalogFile[]; pair: ReturnType<typeof selectedPair>; slot: 0 | 1;
  onSlot: (slot: 0 | 1) => void; onPick: (file: CatalogFile) => void;
}) {
  const sidebar = useRef<HTMLElement>(null);
  const end = useRef<HTMLLIElement>(null);
  const [limit, setLimit] = useState(fileBatch);
  useEffect(() => {
    if (!sidebar.current || !end.current) return;
    const watcher = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) setLimit(Math.min(files.length, limit + fileBatch));
    }, { root: sidebar.current });
    watcher.observe(end.current);
    return () => watcher.disconnect();
  }, [files.length, limit]);
  return <nav ref={sidebar} className="metadata-sidebar comparison-sidebar" aria-label="Comparison files">
    <div className="comparison-file-toolbar">
      <div role="group" aria-label="File to replace">
        <button type="button" aria-pressed={slot === 0} aria-label="Choose file A" onClick={() => onSlot(0)}>Set A</button>
        <button type="button" aria-pressed={slot === 1} aria-label="Choose file B" onClick={() => onSlot(1)}>Set B</button>
      </div>
      <h3>{files.length} {files.length === 1 ? 'file' : 'files'}</h3>
    </div>
    <ul>{files.slice(0, limit).map(file => {
      const positions = [file === pair[0] ? 'A' : '', file === pair[1] ? 'B' : ''].filter(Boolean);
      const Icon = file.kind === 'video' ? Film : ImageIcon;
      return <li key={file.id}><button type="button" aria-label={file.name} aria-pressed={positions.length > 0}
        data-slots={positions.join(' ') || undefined} title={file.name} onClick={() => onPick(file)}>
        <Icon size={14} aria-hidden /><span>{file.name}</span>
        {positions.length > 0 && <small aria-hidden>{positions.map(position => <span key={position} data-slot={position}>{position}</span>)}</small>}
      </button></li>;
    })}{limit < files.length && <li className="comparison-list-end" ref={end} aria-hidden />}</ul>
  </nav>;
}

function ComparisonView({ projectId, targetId, compact = false, shortcuts = true }: AnalysisTarget & { compact?: boolean; shortcuts?: boolean }) {
  const preferenceKey = `forge.comparison:${projectId}:${targetId}`;
  const [view, update] = useState(() => readView(preferenceKey));
  const panel = useRef<HTMLElement>(null);
  const [slot, setSlot] = useState<0 | 1>(0);
  const { current, connected } = useMediaCatalog(projectId, targetId);
  const files = current?.files ?? [];
  const pair = useMemo(() => selectedPair(files, view.a, view.b), [files, view.a, view.b]);
  const [a, b] = pair;
  const pairKey = a && b ? [a, b].map(item => {
    const { linkId, sourceRevision, versionId } = item.selection;
    return [linkId, sourceRevision, versionId].join(':');
  }).join('/') : '';

  useEffect(() => {
    if (compact) return;
    viewUpdates.dispatchEvent(new CustomEvent<View>(preferenceKey, { detail: view }));
    try { localStorage.setItem(preferenceKey, JSON.stringify(view)); }
    catch { /* The current view still works when browser storage is unavailable. */ }
  }, [compact, preferenceKey, view]);

  useEffect(() => {
    if (!compact) return;
    const syncView = (event: Event) => update((event as CustomEvent<View>).detail);
    viewUpdates.addEventListener(preferenceKey, syncView);
    return () => viewUpdates.removeEventListener(preferenceKey, syncView);
  }, [compact, preferenceKey]);

  const updateCamera = useCallback((change: (previous: ComparisonCamera) => ComparisonCamera) => {
    update(previous => {
      const camera = change(previous.camera);
      return camera === previous.camera ? previous : { ...previous, camera };
    });
  }, []);
  const fitAll = useCallback(() => updateCamera(() => comparisonFit), [updateCamera]);

  useEffect(() => {
    if (compact || !shortcuts || !pairKey) return;
    const boundary = panel.current?.closest<HTMLElement>('.plain-workbench') ?? panel.current;
    if (!boundary) return;
    let lastSpace = -Infinity;
    const reset = () => { lastSpace = -Infinity; };
    const keyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || (event.code !== 'Space' && event.key !== ' ') ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing ||
        !(event.target instanceof Element) || event.target.closest(
          'button, input, select, textarea, a[href], [contenteditable]:not([contenteditable="false"]), [role=slider], [role=menu], dialog',
        )) {
        reset();
        return;
      }
      event.preventDefault();
      if (event.repeat) return;
      if (event.timeStamp - lastSpace <= 320) {
        reset();
        fitAll();
      } else {
        lastSpace = event.timeStamp;
      }
    };
    boundary.addEventListener('keydown', keyDown);
    boundary.addEventListener('pointerdown', reset);
    boundary.addEventListener('focusout', reset);
    window.addEventListener('blur', reset);
    return () => {
      boundary.removeEventListener('keydown', keyDown);
      boundary.removeEventListener('pointerdown', reset);
      boundary.removeEventListener('focusout', reset);
      window.removeEventListener('blur', reset);
    };
  }, [compact, fitAll, pairKey, shortcuts]);

  function choose(file: CatalogFile) {
    update(previous => ({ ...previous, a: slot === 0 ? file.id : a?.id, b: slot === 1 ? file.id : b?.id }));
  }

  const amount = view.mode === 'sideBySide' ? 50 : view[view.mode];
  const setAmount = (value: number) => update({ ...view, [view.mode]: value });
  const stage = a && b ? <ComparisonStage key={pairKey} pair={[a, b]} mode={view.mode}
    amount={amount} onAmount={setAmount} compact={compact} camera={view.camera} onCamera={updateCamera}
    views={[view.viewA?.id === a.id ? view.viewA.tools ?? {} : {}, view.viewB?.id === b.id ? view.viewB.tools ?? {} : {}]}
    onTool={(index, key) => {
      const field = index === 0 ? 'viewA' : 'viewB';
      const id = index === 0 ? a.id : b.id;
      update(previous => {
        const match = previous[field];
        const tools = match?.id === id ? match.tools ?? {} : {};
        return { ...previous, [field]: { id, tools: { ...tools, [key]: !tools[key] } } };
      });
    }} />
    : <p className="comparison-empty" role={compact ? undefined : 'status'}>
      {connected && !current ? 'Loading media…' : current?.unavailable ? 'A connected source is unavailable.' :
        'Connect at least two media sources, such as a file and an Editor output.'}
    </p>;

  if (compact) return <div className="comparison-card-preview" aria-label="Comparison preview">{stage}</div>;
  return <section ref={panel} className="comparison-panel" aria-label="Comparison">
    <FileList files={files} pair={pair} slot={slot} onSlot={setSlot} onPick={choose} />
    <div className="comparison-workbench">
      <div className="comparison-toolbar">
        <div role="group" aria-label="Comparison mode">{modes.map(([mode, label]) =>
          <button type="button" key={mode} aria-pressed={mode === view.mode} onClick={() => update({ ...view, mode })}>{label}</button>)}</div>
        {view.mode === 'opacity' && <label>Opacity
          <input className="comparison-slider" aria-label="Top file opacity" type="range" min={0} max={100} value={amount}
            onChange={event => setAmount(event.currentTarget.valueAsNumber)} />
          <output>{amount}%</output>
        </label>}
        {pairKey && <button type="button" className="comparison-zoom" aria-label="Fit all" title="Fit all (double Space)"
          onClick={fitAll}>{Math.round(view.camera.scale * 100)}%</button>}
      </div>
      {stage}
    </div>
  </section>;
}

export function ComparisonPlain(props: AnalysisTarget & { shortcuts?: boolean }) {
  return <ComparisonView key={props.projectId + ':' + props.targetId} {...props} />;
}

export function ComparisonCardPreview({ active, ...props }: AnalysisTarget & { active: boolean }) {
  return active ? <ComparisonView key={props.projectId + ':' + props.targetId} {...props} compact /> : null;
}
