import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Check, Eye, FileText, Image as ImageIcon, Maximize, Play, RotateCw, ScanFace, ScanText, Search, Settings2, SquareDashed, Undo2, Redo2, X } from 'lucide-react';
import { PageControls, PdfZoomControls } from './document-view-controls';
import { fittedPhotoView, limitPdfZoom, useDocumentZoomWheel, useDoubleSpaceFit, usePhotoZoomWheel, zoomPhotoView } from './document-zoom';
import { MediaGuides, MediaViewControls, mediaFlip, type MediaView } from './media-view-tools';
import { imageFormat } from './data-links';
import type { RedactionCopyDestination, RedactionDraft, RedactionDraftAction, RedactionInput, RedactionMaskSearch, RedactionPreview, RedactionRegion, RedactionSuggestions, Reply } from './project-api';
import type { WorkflowStatus } from './workflow-controls';
import './redaction-plain.css';

type Point = { x: number; y: number };
type Mode = 'edit' | 'final' | 'difference';
type Rotation = 0 | 90 | 180 | 270;
type SearchPage = { result: RedactionSuggestions | null; pixelSha256?: string; textLayerOnly?: boolean };
type SearchResult = { source: string; search: RedactionMaskSearch; pages: Record<number, SearchPage>; total: number; quick?: boolean };

const pngSource = (preview: RedactionPreview) => `data:image/png;base64,${preview.png}`;
const pageKey = (sourceVersion: string, page?: number) => `${sourceVersion}:${page ?? 0}`;
const sameRegion = (a: RedactionRegion, b: RedactionRegion) => a.x0 === b.x0 && a.x1 === b.x1 && a.y0 === b.y0 && a.y1 === b.y1;
const intersects = (a: RedactionRegion, b: RedactionRegion) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const contains = (a: RedactionRegion, b: RedactionRegion) => a.x0 <= b.x0 && a.x1 >= b.x1 && a.y0 <= b.y0 && a.y1 >= b.y1;
const previewCacheBytes = 48 * 1024 * 1024;

export function RedactionPlain({ projectId, targetId, inputRevision, status, disabled, preserveAnimation, onPreserveAnimation, onApprovalChanged, onRun }: {
  projectId: string;
  targetId: string;
  inputRevision: string;
  status?: WorkflowStatus;
  disabled: boolean;
  preserveAnimation: boolean;
  onPreserveAnimation: (preserve: boolean) => Promise<boolean>;
  onApprovalChanged: () => void;
  onRun: () => void;
}) {
  const [inputs, setInputs] = useState<{ revision: string; files: RedactionInput[]; unavailable: number }>();
  const [picked, setPicked] = useState<string>();
  const [pickedPage, setPickedPage] = useState(1);
  const [failure, setFailure] = useState('');
  const [reviewJobBusy, setReviewJobBusy] = useState(false);
  const [search, setSearch] = useState<{ key: string; result: SearchResult }>();
  const [draw, setDraw] = useState(false);
  const pageList = useRef<HTMLElement>(null);
  const cache = useRef(new Map<string, RedactionPreview>());
  const pending = useRef(new Map<string, { operationId: string; reply: Promise<Reply<RedactionPreview>> }>());
  const [ready, setReady] = useState('');
  const api = window.forge?.project;
  const failedRun = status?.state === 'error' ? status.pulse : undefined;
  const files = inputs?.files ?? [];
  const unavailable = inputs?.unavailable ?? 0;
  const file = files.find(input => input.sourceVersion === picked) ?? files[0];
  const page = file?.paginated ? Math.min(pickedPage, file.pageCount ?? 1) : undefined;
  const keyFor = (version: string, number?: number) => `${inputRevision}:${failedRun ?? ''}:${pageKey(version, number)}`;
  const selectedKey = file ? keyFor(file.sourceVersion, page) : '';
  const locked = disabled || reviewJobBusy;
  const prefetchState = useRef({ selectedKey, locked });
  useLayoutEffect(() => { prefetchState.current = { selectedKey, locked }; }, [selectedKey, locked]);

  function forgetPreview(key: string) {
    cache.current.delete(key);
    const job = pending.current.get(key);
    if (!job) return;
    pending.current.delete(key);
    void api?.redactionCancelPreview({ projectId, targetId, operationId: job.operationId }).catch(() => {});
  }

  function loadPreview(version: string, number: number | undefined, foreground: boolean) {
    const key = keyFor(version, number);
    const saved = cache.current.get(key);
    if (saved) {
      cache.current.delete(key);
      cache.current.set(key, saved);
      return Promise.resolve({ ok: true, value: saved } as const);
    }
    const existing = pending.current.get(key);
    if (existing) return existing.reply;
    if (foreground) for (const other of pending.current.keys()) forgetPreview(other);
    const operationId = crypto.randomUUID();
    const request = api!.redactionPreview({ projectId, targetId, sourceVersion: version, page: number, regions: [], operationId, background: !foreground });
    const reply = request.then(result => {
      if (result.ok && pending.current.get(key)?.operationId === operationId) {
        cache.current.set(key, result.value);
        let total = [...cache.current.values()].reduce((sum, preview) => sum + preview.png.length, 0);
        while (cache.current.size > 1 && (total > previewCacheBytes || cache.current.size > 12)) {
          const oldest = cache.current.keys().next().value!;
          total -= cache.current.get(oldest)!.png.length;
          cache.current.delete(oldest);
        }
      }
      return result;
    }).finally(() => {
      if (pending.current.get(key)?.operationId === operationId) pending.current.delete(key);
    });
    pending.current.set(key, { operationId, reply });
    return reply;
  }

  useEffect(() => () => {
    for (const job of pending.current.values()) {
      void api?.redactionCancelPreview({ projectId, targetId, operationId: job.operationId }).catch(() => {});
    }
    pending.current.clear();
    cache.current.clear();
  }, [api, inputRevision, projectId, targetId, failedRun]);
  const prefetch = useEffectEvent(async (version: string, number: number, total: number, key: string) => {
    for (const neighbor of [number + 1, number - 1, number + 2]) {
      if (prefetchState.current.selectedKey !== key || prefetchState.current.locked) return;
      if (neighbor >= 1 && neighbor <= total) await loadPreview(version, neighbor, false).catch(() => {});
    }
  });
  useEffect(() => {
    if (!file?.supported || !page || !file.pageCount || ready !== selectedKey || locked) return;
    const { sourceVersion, pageCount } = file;
    const timer = window.setTimeout(() => void prefetch(sourceVersion, page, pageCount, selectedKey), 160);
    return () => window.clearTimeout(timer);
  }, [file?.sourceVersion, file?.supported, file?.pageCount, page, ready, selectedKey, locked]);
  useEffect(() => {
    if (!api) return;
    let current = true;
    setFailure('');
    api.redactionInputs({ projectId, targetId }).then(reply => {
      if (!current) return;
      if (reply.ok) setInputs({ revision: inputRevision, ...reply.value });
      else setFailure(reply.error.message);
    }).catch(() => { if (current) setFailure('Could not read the connected files.'); });
    return () => { current = false; };
  }, [api, projectId, targetId, inputRevision, failedRun]);
  useEffect(() => { pageList.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' }); }, [picked, pickedPage]);

  if (failure) return <p role="alert">{failure}</p>;
  if (!api || !inputs || inputs.revision !== inputRevision) return <p role="status">Reading connected files…</p>;
  const searchKey = `${inputRevision}:${file?.sourceVersion}`;
  const results = search?.key === searchKey ? search.result : undefined;
  const pages = Array.from({ length: file?.pageCount ?? 0 }, (_, index) => index + 1);
  const runBlocked = status?.state === 'running' ? 'Rendering…'
    : locked ? 'Wait for the current operation to finish.'
    : unavailable ? 'Reconnect the unavailable files.'
    : files.some(input => !input.supported) ? 'Remove or replace unsupported files.' : undefined;
  const canPreserveAnimation = files.some(input => input.paginated && (input.format === 'gif' || input.format === 'png' || input.format === 'webp'));
  const options = canPreserveAnimation && <details className="redaction-options">
    <summary title="Redaction settings" aria-label="Redaction settings"><Settings2 size={16} aria-hidden /></summary>
    <div className="redaction-options-panel">
      <label><input type="checkbox" checked={preserveAnimation} disabled={locked}
        onChange={event => void onPreserveAnimation(event.currentTarget.checked)} /> Preserve animation</label>
    </div>
  </details>;
  return <section className="redaction-plain" aria-label="Content Redaction review">
    <aside className="redaction-sources" aria-label="Source files">
      {!!files.length && <h3>{files.length} {files.length === 1 ? 'file' : 'files'}</h3>}
      {files.map((input, index) => {
        const selected = file?.sourceVersion === input.sourceVersion;
        const label = `Source ${index + 1}${input.format ? ` · ${input.format.toUpperCase()}` : ''}`;
        const state = !input.supported ? 'Unsupported' : input.edited ? 'Edited' : undefined;
        return <button className="redaction-source" key={input.sourceVersion} type="button" disabled={locked}
          aria-pressed={selected} aria-label={`${label} · ${input.name || label}${state ? ` · ${state}` : ''}`} title={input.name || label}
          data-hits={selected && !!results?.pages[0]?.result?.suggestions.length || undefined}
          onClick={() => { if (!selected) { setPicked(input.sourceVersion); setPickedPage(1); setDraw(false); } }}>
          {input.format && imageFormat(input.format) ? <ImageIcon size={14} /> : <FileText size={14} />}
          <span>{input.name || label}</span>{input.edited && <Check size={13} />}
        </button>;
      })}
      {file && page !== undefined && pages.length > 0 && <>
        <h3>{pages.length} {file.animated ? 'states' : pages.length === 1 ? 'page' : 'pages'}</h3>
        <nav ref={pageList} aria-label={file.animated ? 'Animation states' : 'Document pages'} className="redaction-pages">
          {pages.map(number => {
            const count = results?.pages[number]?.result?.suggestions.length ?? 0;
            const edited = Boolean(file.editedPages?.includes(number));
            const label = `${file.animated ? 'State' : 'Page'} ${number}`;
            return <button key={number} type="button" disabled={locked} aria-current={number === page ? 'page' : undefined}
              aria-pressed={number === page} aria-label={`${label}${edited ? ' · Edited' : ''}${count ? ` · ${count} ${count === 1 ? 'match' : 'matches'}` : ''}`}
              title={edited ? 'Contains masks' : undefined} data-edited={edited || undefined} data-hits={count > 0 || undefined} onClick={() => setPickedPage(number)}>
              <span>{label}</span>{count > 0 && <span className="redaction-hit-count">{count}</span>}
              {edited && <Check size={13} className="redaction-edited-mark" />}
            </button>;
          })}
        </nav>
      </>}
      {unavailable > 0 && <p role="alert">{unavailable} connected files are unavailable.</p>}
      {!files.length && <p>Connect a supported image, PDF, office document or text file to review it.</p>}
      {status?.state === 'running' && <progress aria-label="Verifying redaction" max={1} value={status.redaction?.fraction} />}
    </aside>
    {file && (file.supported ? <RedactionReview key={selectedKey} input={file} page={page}
      projectId={projectId} targetId={targetId} disabled={disabled} preserveAnimation={preserveAnimation}
      cachedPreview={cache.current.get(selectedKey)}
      loadOriginal={() => loadPreview(file.sourceVersion, page, true)}
      invalidateOriginal={() => { forgetPreview(selectedKey); setReady(''); }}
      results={results} draw={draw} onDraw={setDraw} onPage={setPickedPage}
      onSearch={result => setSearch(result && { key: searchKey, result })}
      actions={<>
        <div className="redaction-actions"><button type="button" className="redaction-render" disabled={Boolean(runBlocked)}
          aria-describedby={runBlocked ? 'redaction-run-status' : undefined} onClick={onRun}><Play size={15} /> Render</button>{options}</div>
        {runBlocked && <p className="redaction-review-status" id="redaction-run-status" role="status">{runBlocked}</p>}
        {status?.detail && <p role={status.state === 'error' ? 'alert' : 'status'}>{status.detail}</p>}
      </>}
      onPageReady={preview => {
        setReady(selectedKey);
        const source = preview.thumbnail?.source ?? preview.draft.binding;
        const pixelSha256 = results?.pages[page ?? 0]?.pixelSha256;
        if (results && (results.source !== source || pixelSha256 && pixelSha256 !== preview.pixelSha256)) setSearch(undefined);
        if (preview.pageCount) setInputs(previous => previous && ({ ...previous, files: previous.files.map(value =>
          value.sourceVersion === file.sourceVersion ? { ...value, pageCount: preview.pageCount, animated: preview.animated } : value) }));
      }}
      onReviewBusy={setReviewJobBusy} onCopied={changedPages => {
        if (!changedPages.length) return;
        changedPages.forEach(number => forgetPreview(keyFor(file.sourceVersion, number)));
        setInputs(previous => previous && ({ ...previous, files: previous.files.map(value =>
          value.sourceVersion === file.sourceVersion
            ? { ...value, edited: true, editedPages: [...new Set([...(value.editedPages ?? []), ...changedPages])] }
            : value) }));
        onApprovalChanged();
      }} onDraftChanged={draft => {
        const cached = cache.current.get(selectedKey);
        if (cached) cache.current.set(selectedKey, { ...cached, draft });
        setInputs(previous => previous && ({ ...previous,
          files: previous.files.map(value => {
            if (value.sourceVersion !== file.sourceVersion) return value;
            if (page === undefined) return { ...value, edited: draft.regions.length > 0 };
            const editedPages = (value.editedPages ?? []).filter(number => number !== page);
            if (draft.regions.length) editedPages.push(page);
            return { ...value, edited: editedPages.length > 0, editedPages };
          }),
        }));
        onApprovalChanged();
      }} /> : <p role="status">This format requires another rendering profile before it can be reviewed.</p>)}
  </section>;
}

function RedactionReview({ input, page, projectId, targetId, disabled, preserveAnimation, cachedPreview, loadOriginal, invalidateOriginal, onPageReady, onDraftChanged, onReviewBusy, onCopied,
  results, draw, onDraw, onPage, onSearch, actions }: {
  input: RedactionInput;
  page?: number;
  projectId: string;
  targetId: string;
  disabled: boolean;
  preserveAnimation: boolean;
  cachedPreview?: RedactionPreview;
  loadOriginal: () => Promise<Reply<RedactionPreview>>;
  invalidateOriginal: () => void;
  onPageReady: (preview: RedactionPreview) => void;
  onDraftChanged: (draft: RedactionDraft) => void;
  onReviewBusy: (busy: boolean) => void;
  onCopied: (pages: number[]) => void;
  results?: SearchResult;
  draw: boolean;
  onDraw: (draw: boolean) => void;
  onPage: (page: number) => void;
  onSearch: (result?: SearchResult) => void;
  actions: ReactNode;
}) {
  const api = window.forge!.project;
  const { sourceVersion } = input;
  const [original, setOriginal] = useState(cachedPreview);
  const [final, setFinal] = useState<RedactionPreview>();
  const [draft, setDraft] = useState(cachedPreview?.draft);
  const [reload, setReload] = useState(0);
  const regions = draft?.regions ?? input.regions ?? [];
  const [mode, setMode] = useState<Mode>('edit');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [copyMask, setCopyMask] = useState<number>();
  const [copyScope, setCopyScope] = useState<'selected' | 'all'>('selected');
  const [copyPages, setCopyPages] = useState<number[]>([]);
  const [copyStatus, setCopyStatus] = useState('');
  const [query, setQuery] = useState(results?.search.kind === 'text' ? results.search.query : '');
  const [suggestedRegion, setSuggestedRegion] = useState<RedactionRegion>();
  const [zoom, setZoom] = useState(1);
  const [photoView, setPhotoView] = useState(fittedPhotoView);
  const [photoTools, setPhotoTools] = useState<MediaView>({});
  const [rotation, setRotation] = useState<Rotation>(0);
  const [fit, setFit] = useState(1);
  const [dragRegion, setDragRegion] = useState<RedactionRegion>();
  const anchor = useRef<{ point: Point; pointerId: number }>(null);
  const pan = useRef<{ pointerId: number; x: number; y: number }>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLDivElement>(null);
  const active = useRef(false);
  const previewOperation = useRef<string | undefined>(undefined);
  const copyOperation = useRef<string | undefined>(undefined);
  const scanOperation = useRef<string | undefined>(undefined);
  const [searchProgress, setSearchProgress] = useState<{ processed: number; total: number }>();
  const copyScopeId = useId();
  const reportPageReady = useEffectEvent(onPageReady);
  const requestOriginal = useEffectEvent(loadOriginal);
  const photo = !input.paginated || Boolean(input.format && imageFormat(input.format));
  const resultSource = original?.thumbnail?.source ?? original?.draft.binding;
  const currentResults = results && results.source === resultSource ? results : undefined;
  const searchPage = currentResults?.pages[page ?? 0];
  const suggestions = searchPage && (!searchPage.pixelSha256 || searchPage.pixelSha256 === original?.pixelSha256) ? searchPage.result : undefined;
  const fitPage = () => { setZoom(1); setPhotoView(fittedPhotoView); viewport.current?.scrollTo(0, 0); };
  useDoubleSpaceFit(viewport, fitPage, Boolean(original));
  useDocumentZoomWheel(viewport, factor => setZoom(value => limitPdfZoom(value * factor)), Boolean(original) && !photo);
  usePhotoZoomWheel(viewport, (factor, x, y) => setPhotoView(view => zoomPhotoView(view, factor, x, y)), Boolean(original) && photo);

  useEffect(() => api.onRedactionSearchProgress(progress => {
    if (progress.operationId === scanOperation.current && progress.projectId === projectId && progress.targetId === targetId) {
      setSearchProgress({ processed: progress.processed, total: progress.total });
    }
  }), [api, projectId, targetId]);

  useEffect(() => () => {
    if (previewOperation.current) {
      void api.redactionCancelPreview({ projectId, targetId, operationId: previewOperation.current }).catch(() => {});
    }
    if (copyOperation.current) {
      void api.redactionCancelCopy({ projectId, targetId, operationId: copyOperation.current }).catch(() => {});
    }
    if (scanOperation.current) {
      void api.redactionCancelScan({ projectId, targetId, operationId: scanOperation.current }).catch(() => {});
    }
  }, [api, projectId, targetId]);

  useEffect(() => {
    active.current = true;
    let current = true;
    requestOriginal().then(reply => {
      if (!current) return;
      if (reply.ok) {
        setOriginal(reply.value);
        reportPageReady(reply.value);
        setDraft(reply.value.draft);
      }
      else setFailure(reply.error.message);
    }).catch(() => { if (current) setFailure('Could not render the source.'); });
    return () => {
      current = false;
      active.current = false;
    };
  }, [reload]);

  useLayoutEffect(() => {
    const view = viewport.current;
    if (!view || !original) return;
    function fitTo(width: number, height: number) {
      if (!original) return;
      const turned = rotation % 180 !== 0;
      setFit(Math.max(0.01, Math.min(width / (turned ? original.height : original.width), height / (turned ? original.width : original.height))));
    }
    fitTo(view.clientWidth, view.clientHeight);
    const observer = new ResizeObserver(([entry]) => fitTo(entry.contentRect.width, entry.contentRect.height));
    observer.observe(view);
    return () => observer.disconnect();
  }, [original, rotation]);

  async function review(nextMode: 'final' | 'difference') {
    if (!draft) return;
    setBusy(true);
    onReviewBusy(true);
    setFailure('');
    const operationId = crypto.randomUUID();
    previewOperation.current = operationId;
    try {
      const reply = await api.redactionPreview({ projectId, targetId, sourceVersion, page, regions, operationId });
      if (!active.current) return;
      if (!reply.ok) { setFailure(reply.error.message); return; }
      if (reply.value.draft.binding !== draft.binding || reply.value.draft.revision !== draft.revision) {
        reloadOriginal('The source preview or mask draft changed. Review the current image.');
        return;
      }
      setFinal(reply.value);
      setMode(nextMode);
    } catch { if (active.current) setFailure('Could not render the final preview.'); }
    finally {
      previewOperation.current = undefined;
      onReviewBusy(false);
      if (active.current) setBusy(false);
    }
  }

  function reloadOriginal(message: string) {
    invalidateOriginal();
    setFailure(message);
    setOriginal(undefined);
    setDraft(undefined);
    setFinal(undefined);
    setMode('edit');
    setCopyMask(undefined);
    onSearch(undefined);
    setSuggestedRegion(undefined);
    setReload(value => value + 1);
  }

  function handleDraftError(error: { code: string; message: string }) {
    if (error.code === 'REDACTION_DRAFT_CHANGED') reloadOriginal(error.message);
    else setFailure(error.message);
  }

  async function editDraft(action: RedactionDraftAction) {
    if (!canEdit || !draft) return;
    setBusy(true);
    onReviewBusy(true);
    setFailure('');
    try {
      const reply = await api.redactionEditDraft({ projectId, targetId, sourceVersion, page,
        binding: draft.binding, revision: draft.revision, action, draftMode: true });
      if (!active.current) return;
      if (reply.ok) {
        setDraft(reply.value);
        setFinal(undefined);
        onDraftChanged(reply.value);
      } else handleDraftError(reply.error);
    } catch { if (active.current) setFailure('Could not update the mask draft.'); }
    finally { onReviewBusy(false); if (active.current) setBusy(false); }
  }

  async function copySelection() {
    if (page === undefined || copyMask === undefined || !draft || busy || disabled
        || (copyScope === 'selected' && !copyPages.length)) return;
    const operationId = crypto.randomUUID();
    copyOperation.current = operationId;
    const destination: RedactionCopyDestination = copyScope === 'all'
      ? { kind: 'all' } : { kind: 'selected', pages: copyPages };
    setBusy(true);
    onReviewBusy(true);
    setFailure('');
    setCopyStatus('');
    try {
      const reply = await api.redactionCopyMask({ projectId, targetId, sourceVersion, operationId, request: {
        page, binding: draft.binding, revision: draft.revision, index: copyMask, destination,
      } });
      if (!active.current) return;
      if (!reply.ok) {
        if (reply.error.code === 'CANCELLED') setCopyStatus(reply.error.message);
        else handleDraftError(reply.error);
        return;
      }
      const { changedPages, unchangedPages } = reply.value;
      onCopied(changedPages);
      setCopyStatus(changedPages.length
        ? `Mask applied to ${changedPages.length} of ${changedPages.length + unchangedPages.length} destinations. Review the changed pages or frames.`
        : 'The selected destinations already have this mask.');
      setCopyMask(undefined);
    } catch { if (active.current) setFailure('Could not copy the mask.'); }
    finally {
      copyOperation.current = undefined;
      onReviewBusy(false);
      if (active.current) setBusy(false);
    }
  }

  async function searchMasks(search: RedactionMaskSearch, fullOcr = false) {
    if (!canSearch || !draft || !resultSource || search.kind === 'text' && !search.query.trim()) return;
    const operationId = crypto.randomUUID();
    scanOperation.current = operationId;
    setSearchProgress(undefined);
    setBusy(true);
    onReviewBusy(true);
    setFailure('');
    onSearch(undefined);
    setSuggestedRegion(undefined);
    try {
      const request = { projectId, targetId, sourceVersion, operationId, ...search };
      if (page !== undefined && original?.thumbnail && (original.pageCount ?? 0) > 1) {
        const reply = await api.redactionFindDocumentMasks({ ...request, documentSource: original.thumbnail.source,
          ...(search.kind === 'text' && quickTextSearch && !fullOcr && { quick: true }) });
        if (!active.current) return;
        if (reply.ok) onSearch({ source: reply.value.source, search, total: reply.value.pageCount, quick: reply.value.quick,
          pages: Object.fromEntries(reply.value.pages.map(({ page, ...result }) => [page, result])) });
        else if (reply.error.code !== 'CANCELLED') handleDraftError(reply.error);
      } else {
        const reply = await api.redactionFindMasks({ ...request, page, binding: draft.binding });
        if (!active.current) return;
        if (reply.ok) onSearch({ source: resultSource, search, total: 1,
          pages: { [page ?? 0]: { result: reply.value, pixelSha256: original?.pixelSha256 } } });
        else if (reply.error.code !== 'CANCELLED') handleDraftError(reply.error);
      }
    } catch { if (active.current) setFailure('The search could not finish.'); }
    finally {
      scanOperation.current = undefined;
      onReviewBusy(false);
      if (active.current) setBusy(false);
    }
  }

  const historyShortcut = useEffectEvent((event: KeyboardEvent) => {
    if ((!event.ctrlKey && !event.metaKey) || event.altKey || event.isComposing || event.defaultPrevented ||
        (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    const kind = key === 'y' || event.shiftKey ? 'redo' : 'undo';
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat && (kind === 'undo' ? draft?.canUndo : draft?.canRedo)) void editDraft({ kind });
  });
  useEffect(() => {
    const pane = viewport.current?.closest('.redaction-plain');
    if (!pane) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.target === document.body || (event.target instanceof Node && pane.contains(event.target))) historyShortcut(event);
    };
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  }, []);

  function pixel(event: PointerEvent): Point | undefined {
    if (!original || !image.current) return;
    const bounds = image.current.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const a = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
    const b = Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height));
    const [x, y] = rotation === 90 ? [b, 1 - a] : rotation === 180 ? [1 - a, 1 - b] : rotation === 270 ? [1 - b, a] : [a, b];
    return { x: (photoTools.flipX ? 1 - x : x) * original.width, y: (photoTools.flipY ? 1 - y : y) * original.height };
  }

  function selection(event: PointerEvent) {
    const to = pixel(event);
    const from = anchor.current?.point;
    if (!to || !from || !original || anchor.current?.pointerId !== event.pointerId ||
        (Math.abs(to.x - from.x) < 0.001 && Math.abs(to.y - from.y) < 0.001)) return;
    const region = {
      x0: Math.floor(Math.min(from.x, to.x)), x1: Math.ceil(Math.max(from.x, to.x)),
      y0: Math.floor(Math.min(from.y, to.y)), y1: Math.ceil(Math.max(from.y, to.y)),
    };
    if (region.x1 > region.x0 && region.y1 > region.y0) return region;
  }

  const copyOpen = copyMask !== undefined;
  const canEdit = mode === 'edit' && !!draft && !busy && !disabled && !copyOpen;
  const canSearch = !!original && !busy && !disabled && !copyOpen;
  const quickTextSearch = (original?.pageCount ?? 0) > 1 &&
    (input.format === 'pdf' || ['md', 'txt', 'csv', 'tsv', 'json'].includes(input.format ?? ''));
  const destinationPages = Array.from({ length: original?.pageCount ?? 0 }, (_, index) => index + 1)
    .filter(number => number !== page);
  const destinationUnit = original?.animated ? 'states' : 'pages';
  const textAtMaskEdge = suggestions?.kind === 'text' && suggestions.suggestions.some(({ region }) =>
    !regions.some(mask => contains(mask, region)) && regions.some(mask => intersects(mask, region)));
  const qrReview = final?.qrReview ?? original?.qrReview;
  const width = (original?.width ?? 0) * fit * (photo ? 1 : zoom);
  const height = (original?.height ?? 0) * fit * (photo ? 1 : zoom);
  const turned = rotation % 180 !== 0;
  const rotate = rotation === 90 ? `translateX(${height}px) rotate(90deg)`
    : rotation === 180 ? `translate(${width}px, ${height}px) rotate(180deg)`
    : rotation === 270 ? `translateY(${width}px) rotate(270deg)` : undefined;
  const flip = mediaFlip(photoTools);
  const transform = [rotate, flip && `translate(${photoTools.flipX ? width : 0}px, ${photoTools.flipY ? height : 0}px) ${flip}`].filter(Boolean).join(' ');
  const photoTransform = photo ? `translate(${photoView.x}px, ${photoView.y}px) scale(${photoView.scale})` : undefined;
  const foundPages = currentResults ? Object.values(currentResults.pages).filter(({ result }) => result?.suggestions.length).length : 0;
  const scannedPages = currentResults ? Object.values(currentResults.pages).filter(({ result, textLayerOnly }) =>
    textLayerOnly || result?.status === 'complete' || result?.status === 'incomplete').length : 0;
  const textOnlyPages = currentResults ? Object.values(currentResults.pages).filter(result => result.textLayerOnly).length : 0;
  const incompletePages = currentResults ? Object.values(currentResults.pages).filter(({ result }) => result?.status === 'incomplete').length : 0;
  function navigate(number: number) {
    if (!busy && !disabled && !copyOpen) onPage(number);
  }
  function regionStyle(region: RedactionRegion) {
    return original ? { left: region.x0 / original.width * 100 + '%', top: region.y0 / original.height * 100 + '%',
      width: (region.x1 - region.x0) / original.width * 100 + '%', height: (region.y1 - region.y0) / original.height * 100 + '%' } : undefined;
  }
  return <>
    <div className="redaction-center">
      <div className="redaction-viewport" ref={viewport} tabIndex={0} aria-label={photo ? 'Photo view' : 'PDF view'}
        data-photo={photo} data-zoomed={photo ? photoView.scale !== 1 : zoom !== 1}
        onPointerDown={event => {
          if (!original || anchor.current || (event.button !== 1 && (event.button !== 0 || canEdit && draw))) return;
          event.currentTarget.focus({ preventScroll: true });
          if (event.button === 1) event.preventDefault();
          if (photo ? photoView.scale === 1 : zoom <= 1) return;
          event.preventDefault();
          pan.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const previous = pan.current;
          if (!previous || previous.pointerId !== event.pointerId) return;
          const x = event.clientX - previous.x, y = event.clientY - previous.y;
          pan.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
          if (photo) setPhotoView(view => ({ ...view, x: view.x + x, y: view.y + y }));
          else event.currentTarget.scrollBy(-x, -y);
        }} onLostPointerCapture={event => { if (pan.current?.pointerId === event.pointerId) pan.current = null; }}>
        {!original && !failure && <p className="redaction-loading" role="status">Preparing preview…</p>}
        {original && <div className="redaction-view-content"><div className="redaction-stage"
          style={{ width: turned ? height : width, height: turned ? width : height, transform: photoTransform }}>
          <div className={'redaction-image' + (canEdit && draw ? ' editable' : '')} ref={image} style={{ width, height, transform }}
            data-testid="redaction-canvas" tabIndex={0} aria-label="Mask canvas"
            onPointerDown={event => {
              if (!canEdit || !draw || anchor.current || !event.isPrimary || event.button !== 0 || regions.length >= 256) return;
              const point = pixel(event);
              if (!point) return;
              event.stopPropagation();
              anchor.current = { point, pointerId: event.pointerId };
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={event => { if (anchor.current?.pointerId === event.pointerId) setDragRegion(selection(event)); }}
            onLostPointerCapture={event => { if (anchor.current?.pointerId === event.pointerId) { anchor.current = null; setDragRegion(undefined); } }}
            onPointerUp={event => {
              if (anchor.current?.pointerId !== event.pointerId) return;
              const region = selection(event);
              anchor.current = null;
              setDragRegion(undefined);
              if (region && canEdit) void editDraft({ kind: 'replace', regions: [...regions, region] });
            }}>
            {(mode !== 'final' || !final) && <img alt="Canonical source preview" src={pngSource(original)} draggable={false} />}
            {mode !== 'edit' && final && <img alt="Final redaction preview" src={pngSource(final)} draggable={false}
              className={mode === 'difference' ? 'redaction-difference' : undefined} />}
            {mode === 'edit' && [...regions, ...(dragRegion ? [dragRegion] : [])].map((region, index) => <div key={index} className="redaction-region"
              style={regionStyle(region)} />)}
            {mode === 'edit' && suggestions?.suggestions.filter(({ region }) => !regions.some(mask => contains(mask, region)))
              .map(({ region }, index) => <div key={index} data-testid="redaction-search-match" className="redaction-region redaction-suggested"
                data-focused={suggestedRegion === region || undefined} style={regionStyle(region)} />)}
            {photo && <MediaGuides value={photoTools} />}
          </div>
        </div></div>}
      </div>
      <div className="document-view-footer redaction-footer">
        {photo ? <div className="redaction-view-tools"><button type="button" className="redaction-icon" aria-label="Fit all" title="Fit all (Space × 2)" onClick={fitPage}><Maximize size={15} /></button>
          <MediaViewControls value={photoTools} onChange={key => setPhotoTools(current => ({ ...current, [key]: !current[key] }))} /></div>
          : <PdfZoomControls zoom={zoom} onZoom={setZoom} onFit={fitPage} />}
        {page !== undefined && !!(original?.pageCount ?? input.pageCount) &&
          <PageControls page={page} total={original?.pageCount ?? input.pageCount ?? 1} onPage={navigate} disabled={busy || disabled || copyOpen} />}
        <div className="redaction-tools" role="group" aria-label="Review display">
          <div className="redaction-history" role="group" aria-label="Mask history">
            <button type="button" className="redaction-icon" aria-label="Undo mask change" title="Undo mask change (Ctrl+Z)"
              disabled={!canEdit || !draft?.canUndo} onClick={() => void editDraft({ kind: 'undo' })}><Undo2 size={15} /></button>
            <button type="button" className="redaction-icon" aria-label="Redo mask change" title="Redo mask change (Ctrl+Shift+Z)"
              disabled={!canEdit || !draft?.canRedo} onClick={() => void editDraft({ kind: 'redo' })}><Redo2 size={15} /></button>
          </div>
          <button type="button" className="redaction-icon" title="Black box" aria-label="Black box"
            disabled={!original || busy || disabled || copyOpen} aria-pressed={mode === 'edit' && draw}
            onClick={() => { onDraw(mode !== 'edit' || !draw); setMode('edit'); }}><SquareDashed size={15} /></button>
          <button type="button" className="redaction-icon" title="Preview final" aria-label="Preview final"
            disabled={!original || busy || disabled || copyOpen} aria-pressed={mode === 'final'} onClick={() => void review('final')}><Eye size={15} /></button>
          <button type="button" className="redaction-icon redaction-difference-button" title="Difference (private)" aria-label="Difference (private)"
            disabled={!original || busy || disabled || copyOpen} aria-pressed={mode === 'difference'} onClick={() => void review('difference')}>Δ</button>
          <button type="button" className="redaction-icon" title="Rotate view" aria-label="Rotate view"
            onClick={() => { fitPage(); setRotation(value => ((value + 90) % 360) as Rotation); }}><RotateCw size={15} /></button>
        </div>
      </div>
      {busy && <p role="status">{copyOperation.current ? 'Checking destination previews…'
        : scanOperation.current ? (searchProgress ? `Searching ${searchProgress.processed} / ${searchProgress.total} pages…` : 'Preparing search…')
        : 'Updating review…'}</p>}
      {failure && <p role="alert">{failure}</p>}
    </div>
    <aside className="redaction-masks" aria-label="Masks and rendering">
      <section className="redaction-suggestions" aria-label="Find mask suggestions">
        <form className="redaction-search" role="search" onSubmit={event => { event.preventDefault(); void searchMasks({ kind: 'text', query }); }}>
          <input type="search" aria-label="Text or keyword" placeholder="Find text" value={query} maxLength={128} disabled={!canSearch}
            onChange={event => setQuery(event.currentTarget.value)} />
          <button type="submit" className="redaction-icon" aria-label="Find text" title={quickTextSearch ? 'Quick text search' : 'Find text'}
            disabled={!canSearch || !query.trim()}><Search size={15} /></button>
          {quickTextSearch && <button type="button" className="redaction-icon" aria-label="Search all pages with full OCR" title="Search all pages with full OCR"
            disabled={!canSearch || !query.trim()} onClick={() => void searchMasks({ kind: 'text', query }, true)}><ScanText size={15} /></button>}
          <button type="button" className="redaction-icon" aria-label="Find faces" title="Find faces" disabled={!canSearch}
            onClick={() => void searchMasks({ kind: 'faces' })}><ScanFace size={17} /></button>
          {(scanOperation.current || currentResults) && <button type="button" className="redaction-icon"
            aria-label={scanOperation.current ? 'Cancel search' : 'Clear search results'} title={scanOperation.current ? 'Cancel search' : 'Clear search results'}
            onClick={() => {
              const operationId = scanOperation.current;
              if (operationId) void api.redactionCancelScan({ projectId, targetId, operationId }).catch(() => {});
              else { onSearch(undefined); setSuggestedRegion(undefined); setQuery(''); }
            }}><X size={15} /></button>}
        </form>
        {currentResults && <>
          {page !== undefined && <p role="status">{foundPages} {foundPages === 1 ? 'page' : 'pages'} with matches</p>}
          {currentResults.quick && <p>{textOnlyPages > 0
            ? `Quick search checked the PDF text layer only on ${textOnlyPages} ${textOnlyPages === 1 ? 'page' : 'pages'}. Use full OCR to check text in images and small print.`
            : 'Quick search used reduced previews on large pages. Use full OCR for small print.'}</p>}
          {page !== undefined && scannedPages < currentResults.total && <p role="status">Search covered {scannedPages} of {currentResults.total} pages.</p>}
          {currentResults.total > 1 && incompletePages > 0 && <p role="status">Incomplete coverage on {incompletePages} {incompletePages === 1 ? 'page' : 'pages'}.</p>}
        </>}
        {suggestions && <div>
          {suggestions.status !== 'complete' && <p role="status">{suggestions.kind === 'text' ? 'OCR' : 'Face detection'} {suggestions.status === 'incomplete'
            ? 'coverage is incomplete.' : 'is unavailable for this preview.'}</p>}
          {suggestions.alternativeText === 'different' && <p role="alert">The document text layer differs from the visible OCR. Review the entire page.</p>}
          {suggestions.alternativeText === 'unchecked' && <p role="status">The document text layer comparison is unavailable.</p>}
          {!suggestions.suggestions.length && <p>No matches {page === undefined ? 'in this image' : 'on this page'}.</p>}
          {!!suggestions.suggestions.length && <ul>
            {suggestions.suggestions.map(({ region, label }, index) => {
              const masked = regions.some(mask => contains(mask, region));
              return <li key={index}>
                <button type="button" disabled={!canEdit || regions.length >= 256 || masked}
                  title={label} onMouseEnter={() => setSuggestedRegion(region)} onMouseLeave={() => setSuggestedRegion(undefined)}
                  onFocus={() => setSuggestedRegion(region)} onBlur={() => setSuggestedRegion(undefined)}
                  onClick={() => { setSuggestedRegion(undefined); void editDraft({ kind: 'replace', regions: [...regions, region] }); }}>
                  {label ? 'Mask line ' + (index + 1) + ' · ' + label : 'Mask face ' + (index + 1)}{masked && <Check size={13} />}
                </button>
              </li>;
            })}
          </ul>}
        </div>}
        {textAtMaskEdge && <p role="alert">A mask edge crosses detected text. Review the entire line.</p>}
      </section>
      <h3>{regions.length} {regions.length === 1 ? 'mask' : 'masks'}</h3>
      {original?.animated && <p>{preserveAnimation ? 'Output: APNG with frame timing.' : 'Output: one PDF page per state.'}</p>}
      {input.format === 'raw' && original && <p>Camera RAW output: SDR PNG.</p>}
      {input.format === 'tiff' && original && <p>TIFF output: 8-bit SDR.</p>}
      {regions.length > 0 && <ol className="redaction-mask-list">{regions.map((region, index) => <li key={index}>
        <span>{region.x1 - region.x0} × {region.y1 - region.y0} px</span>
        <div className="redaction-mask-tools">
          <button type="button" disabled={!canEdit} aria-label={`Remove mask ${index + 1}`}
            onClick={() => void editDraft({ kind: 'replace', regions: regions.filter((_, i) => i !== index) })}>Remove</button>
          {page !== undefined && destinationPages.length > 0 && <button type="button"
            disabled={disabled || busy || mode !== 'edit' || copyOpen} aria-label={`Copy mask ${index + 1}`}
            onClick={() => { setCopyMask(index); setCopyScope('selected'); setCopyPages([]); setCopyStatus(''); setFailure(''); }}>Copy to…</button>}
        </div>
      </li>)}</ol>}
      {copyOpen && <fieldset className="redaction-copy">
        <legend>Copy mask {copyMask + 1}</legend>
        <p>The mask uses the same pixel coordinates on each destination.</p>
        <div>
          <label htmlFor={copyScopeId}>Apply to</label>
          <select id={copyScopeId} value={copyScope} disabled={busy || disabled}
            onChange={event => setCopyScope(event.currentTarget.value === 'all' ? 'all' : 'selected')}>
            <option value="selected">Selected {destinationUnit}</option>
            <option value="all">All other {destinationUnit}</option>
          </select>
        </div>
        {copyScope === 'selected' && <div className="redaction-copy-pages">
          {destinationPages.map(number => <label key={number}>
            <input type="checkbox" checked={copyPages.includes(number)} disabled={busy || disabled}
              onChange={event => {
                const checked = event.currentTarget.checked;
                setCopyPages(previous => checked ? [...previous, number] : previous.filter(value => value !== number));
              }} /> {original?.animated ? 'State' : 'Page'} {number}
          </label>)}
        </div>}
        <div className="redaction-mask-tools">
          <button type="button" disabled={busy || disabled || (copyScope === 'selected' && !copyPages.length)}
            onClick={() => void copySelection()}>Apply mask</button>
          <button type="button" onClick={() => {
            const operationId = copyOperation.current;
            if (operationId) void api.redactionCancelCopy({ projectId, targetId, operationId }).catch(() => {});
            else setCopyMask(undefined);
          }}>Cancel</button>
        </div>
      </fieldset>}
      {copyStatus && <p role="status">{copyStatus}</p>}
      {qrReview?.findings.length ? <section className="redaction-qr" aria-label="QR code suggestions">
        <h4>QR codes</h4>
        <ul>{qrReview.findings.map(({ mask, requiresFullMask }, index) => <li key={index}>
          <button type="button" disabled={!canEdit || regions.length >= 256 || regions.some(region => sameRegion(region, mask))}
            onClick={() => void editDraft({ kind: 'replace', regions: [...regions, mask] })}>Mask full QR code {index + 1}</button>
          {requiresFullMask && <span> Required</span>}
        </li>)}</ul>
      </section> : null}
      {qrReview?.downsampled && <p>QR detection used a reduced image. Review the full raster for small codes.</p>}
      {qrReview?.limited ? <p role="alert">This page exceeds the QR review limit.</p>
        : mode !== 'edit' && qrReview?.blocking && <p role="alert">Cover each selected QR code and its quiet zone. Review matching codes on this page.</p>}
      {mode === 'final' && final?.contextReviewRequired && <p>Inspect the area outside JPEG masks for details left by compression, blur or resizing.</p>}
      {actions}
    </aside>
  </>;
}
