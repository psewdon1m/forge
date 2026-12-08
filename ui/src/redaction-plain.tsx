import { useEffect, useEffectEvent, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { RedactionCopyDestination, RedactionDraft, RedactionDraftAction, RedactionInput, RedactionMaskSearch, RedactionPreview, RedactionRegion, RedactionSuggestions, RedactionThumbnails } from './project-api';
import type { WorkflowStatus } from './workflow-controls';
import './redaction-plain.css';

type Point = { x: number; y: number };
type Mode = 'edit' | 'final' | 'difference';
type Rotation = 0 | 90 | 180 | 270;

const pngSource = (preview: RedactionPreview) => `data:image/png;base64,${preview.png}`;
const pageKey = (sourceVersion: string, page?: number) => `${sourceVersion}:${page ?? 0}`;
const sameRegion = (a: RedactionRegion, b: RedactionRegion) => a.x0 === b.x0 && a.x1 === b.x1 && a.y0 === b.y0 && a.y1 === b.y1;
const intersects = (a: RedactionRegion, b: RedactionRegion) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const contains = (a: RedactionRegion, b: RedactionRegion) => a.x0 <= b.x0 && a.x1 >= b.x1 && a.y0 <= b.y0 && a.y1 >= b.y1;
const sourceComplete = (input: RedactionInput) => input.paginated
  ? !!input.pageCount && input.reviewedPages?.length === input.pageCount : input.regions !== null;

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
  const [inputs, setInputs] = useState<{ revision: string; files: RedactionInput[]; unavailable: number; keepDrafts: boolean }>();
  const [picked, setPicked] = useState<string>();
  const [pickedPage, setPickedPage] = useState(1);
  const [failure, setFailure] = useState('');
  const [changingRetention, setChangingRetention] = useState(false);
  const [reviewJobBusy, setReviewJobBusy] = useState(false);
  const [retentionError, setRetentionError] = useState('');
  const [outdated, setOutdated] = useState<string[]>([]);
  const [previewPages, setPreviewPages] = useState<{ key: string; source: string; images: Record<number, string> }>();
  const [thumbnailNotice, setThumbnailNotice] = useState<{ key: string; message: string }>();
  const [loadingThumbnails, setLoadingThumbnails] = useState(false);
  const [previewGeneration, setPreviewGeneration] = useState(0);
  const thumbnailOperation = useRef<string | undefined>(undefined);
  const api = window.forge?.project;
  const failedRun = status?.state === 'error' ? status.pulse : undefined;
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
  useEffect(() => () => {
    const operationId = thumbnailOperation.current;
    if (api && operationId) void api.redactionCancelThumbnails({ projectId, targetId, operationId }).catch(() => {});
  }, [api, projectId, targetId, inputRevision]);

  if (failure) return <p role="alert">{failure}</p>;
  if (!api || !inputs || inputs.revision !== inputRevision) return <p role="status">Reading connected files…</p>;
  const { files, unavailable } = inputs;
  const file = files.find(input => input.sourceVersion === picked) ?? files[0];
  const page = file?.paginated ? pickedPage : undefined;
  const thumbnailKey = `${inputRevision}:${file?.sourceVersion}`;
  const thumbnails = previewPages?.key === thumbnailKey ? previewPages : undefined;
  const pages = Array.from({ length: file?.pageCount ?? 0 }, (_, index) => index + 1);
  const missingThumbnails = pages.filter(number => !thumbnails?.images[number]);
  const locked = disabled || changingRetention || reviewJobBusy || loadingThumbnails;
  const pageOutdated = (input: RedactionInput, number: number) => input.outdatedPages?.includes(number)
    || outdated.includes(pageKey(input.sourceVersion, number));
  const sourceOutdated = (input: RedactionInput) => !!input.outdatedPages?.length
    || outdated.some(id => id.startsWith(`${input.sourceVersion}:`));
  const allApproved = files.length > 0 && !unavailable && files.every(input =>
    input.supported && sourceComplete(input) && !sourceOutdated(input));
  async function setRetention(keep: boolean) {
    if (!api || changingRetention) return;
    setChangingRetention(true);
    setRetentionError('');
    try {
      const reply = await api.redactionDraftRetention({ projectId, targetId, keep });
      if (reply.ok) setInputs(previous => previous && ({ ...previous, keepDrafts: keep }));
      else setRetentionError(reply.error.message);
    } catch { setRetentionError('Could not change how the project keeps mask drafts.'); }
    finally { setChangingRetention(false); }
  }
  function rememberThumbnails(result: RedactionThumbnails) {
    setPreviewPages(previous => {
      const images = previous?.key === thumbnailKey && previous.source === result.source ? { ...previous.images } : {};
      for (const item of result.thumbnails) images[item.page] = item.png;
      return { key: thumbnailKey, source: result.source, images };
    });
  }
  async function loadThumbnails() {
    if (!api || !file || !thumbnails || !missingThumbnails.length || locked || thumbnailOperation.current) return;
    const operationId = crypto.randomUUID();
    thumbnailOperation.current = operationId;
    setLoadingThumbnails(true);
    setThumbnailNotice(undefined);
    try {
      const reply = await api.redactionThumbnails({ projectId, targetId, sourceVersion: file.sourceVersion,
        source: thumbnails.source, pages: missingThumbnails, operationId });
      if (reply.ok) {
        rememberThumbnails(reply.value);
        if (reply.value.stopped) {
          setThumbnailNotice({ key: thumbnailKey, message: reply.value.stopped === 'limit'
            ? 'Preview loading reached its pixel limit.' : 'A page or frame could not be rendered.' });
        }
      } else if (reply.error.code !== 'CANCELLED') {
        setThumbnailNotice({ key: thumbnailKey, message: reply.error.message });
        if (reply.error.code === 'SOURCE_CHANGED') {
          setPreviewPages(undefined);
          setPreviewGeneration(value => value + 1);
        }
      }
    } catch { setThumbnailNotice({ key: thumbnailKey, message: 'Could not prepare page previews.' }); }
    finally {
      thumbnailOperation.current = undefined;
      setLoadingThumbnails(false);
    }
  }
  return <section className="redaction-plain" aria-label="Content Redaction review">
    <aside className="redaction-sources" aria-label="Source files">
      {files.map((input, index) => <button key={input.sourceVersion} type="button" disabled={locked}
        aria-pressed={file?.sourceVersion === input.sourceVersion} onClick={() => { setPicked(input.sourceVersion); setPickedPage(1); }}>
        <strong>Source {index + 1}{input.format ? ` · ${input.format.toUpperCase()}` : ''}</strong>
        <span>{!input.supported ? 'Unsupported' : sourceOutdated(input) ? 'Outdated'
          : sourceComplete(input) ? 'Approved' : input.pageCount ? `${input.reviewedPages?.length ?? 0} of ${input.pageCount} ${input.animated ? 'states' : 'pages'} approved` : 'Needs review'}</span>
      </button>)}
      {file && page !== undefined && pages.length > 0 && <>
        <nav aria-label={file.animated ? 'Animation states' : 'Document pages'} className="redaction-pages">
          {pages.map(number => <button key={number} type="button" disabled={locked} aria-pressed={number === page} onClick={() => setPickedPage(number)}>
            {thumbnails?.images[number] && <img className="redaction-thumbnail" alt="" data-testid="redaction-page-thumbnail"
              src={`data:image/png;base64,${thumbnails.images[number]}`} />}
            <strong>{file.animated ? 'State' : 'Page'} {number}</strong>
            <span>{pageOutdated(file, number) ? 'Outdated'
              : file.reviewedPages?.includes(number) ? 'Approved' : 'Needs review'}</span>
          </button>)}
        </nav>
        <p role="status">{loadingThumbnails ? 'Preparing thumbnails…'
          : `${pages.length - missingThumbnails.length} of ${pages.length} thumbnails ready`}</p>
        {loadingThumbnails ? <button type="button" onClick={() => {
          const operationId = thumbnailOperation.current;
          if (operationId) void api.redactionCancelThumbnails({ projectId, targetId, operationId }).catch(() => {});
        }}>Cancel thumbnail loading</button> : missingThumbnails.length > 0 && <button type="button"
          disabled={locked || !thumbnails} onClick={() => void loadThumbnails()}>Load thumbnails</button>}
        {thumbnailNotice?.key === thumbnailKey && <p role="alert">{thumbnailNotice.message}</p>}
      </>}
      {unavailable > 0 && <p role="alert">{unavailable} connected files are unavailable.</p>}
      {!files.length && <p>Connect a supported image, PDF, office document or text file to review it.</p>}
      {files.some(input => input.paginated && (input.format === 'gif' || input.format === 'png' || input.format === 'webp'))
        && <label><input type="checkbox" checked={preserveAnimation} disabled={locked}
          onChange={event => void onPreserveAnimation(event.currentTarget.checked)} /> Preserve animation</label>}
      <label><input type="checkbox" checked={inputs.keepDrafts} disabled={locked}
        onChange={event => void setRetention(event.currentTarget.checked)} /> Keep mask drafts in this project</label>
      {retentionError && <p role="alert">{retentionError}</p>}
      <button type="button" disabled={locked || !allApproved} onClick={onRun}>Run verified redaction</button>
      {status?.state === 'running' && <progress aria-label="Verifying redaction" max={1} value={status.redaction?.fraction} />}
      {status?.detail && <p role={status.state === 'error' ? 'alert' : 'status'}>{status.detail}</p>}
    </aside>
    {file && (file.supported ? <RedactionReview key={`${previewGeneration}:${inputRevision}:${pageKey(file.sourceVersion, page)}`} input={file} page={page}
      projectId={projectId} targetId={targetId} disabled={disabled || changingRetention || loadingThumbnails} preserveAnimation={preserveAnimation}
      pageApprovalOutdated={page !== undefined && pageOutdated(file, page)}
      onPageReady={preview => {
        if (page !== undefined && preview.thumbnail) rememberThumbnails({
          source: preview.thumbnail.source, thumbnails: [{ page, png: preview.thumbnail.png }],
        });
        if (preview.pageCount) setInputs(previous => previous && ({ ...previous, files: previous.files.map(value =>
          value.sourceVersion === file.sourceVersion ? { ...value, pageCount: preview.pageCount, animated: preview.animated,
            outdatedPages: preview.outdatedPages,
            reviewedPages: value.reviewedPages?.filter(number => !preview.outdatedPages?.includes(number)) } : value) }));
      }}
      onOutdated={setOutdated} onReviewBusy={setReviewJobBusy} onCopied={changedPages => {
        if (!changedPages.length) return;
        setInputs(previous => previous && ({ ...previous, files: previous.files.map(value =>
          value.sourceVersion === file.sourceVersion
            ? { ...value, reviewedPages: value.reviewedPages?.filter(number => !changedPages.includes(number)) }
            : value) }));
        onApprovalChanged();
      }} onApproval={regions => {
        setOutdated(previous => previous.filter(key => key !== pageKey(file.sourceVersion, page)));
        setInputs(previous => previous && ({ ...previous,
          files: previous.files.map(value => {
            if (value.sourceVersion !== file.sourceVersion) return value;
            if (page === undefined) return { ...value, regions };
            const reviewedPages = (value.reviewedPages ?? []).filter(number => number !== page);
            if (regions !== null) reviewedPages.push(page);
            return { ...value, reviewedPages, outdatedPages: value.outdatedPages?.filter(number => number !== page) };
          }),
        }));
        onApprovalChanged();
      }} /> : <p role="status">This format requires another rendering profile before it can be reviewed.</p>)}
  </section>;
}

function RedactionReview({ input, page, projectId, targetId, disabled, preserveAnimation, pageApprovalOutdated, onPageReady, onOutdated, onApproval, onReviewBusy, onCopied }: {
  input: RedactionInput;
  page?: number;
  projectId: string;
  targetId: string;
  disabled: boolean;
  preserveAnimation: boolean;
  pageApprovalOutdated: boolean;
  onPageReady: (preview: RedactionPreview) => void;
  onOutdated: (update: (versions: string[]) => string[]) => void;
  onApproval: (regions: RedactionRegion[] | null) => void;
  onReviewBusy: (busy: boolean) => void;
  onCopied: (pages: number[]) => void;
}) {
  const api = window.forge!.project;
  const { sourceVersion } = input;
  const approved = page === undefined ? input.regions !== null : Boolean(input.reviewedPages?.includes(page)) && !pageApprovalOutdated;
  const [original, setOriginal] = useState<RedactionPreview>();
  const [final, setFinal] = useState<RedactionPreview>();
  const [loaded, setLoaded] = useState('');
  const [contextReviewed, setContextReviewed] = useState(false);
  const [previewVersion, setPreviewVersion] = useState(0);
  const [draft, setDraft] = useState<RedactionDraft>();
  const [reload, setReload] = useState(0);
  const [expansion, setExpansion] = useState('4');
  const regions = draft?.regions ?? input.regions ?? [];
  const [mode, setMode] = useState<Mode>('edit');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [copyMask, setCopyMask] = useState<number>();
  const [copyScope, setCopyScope] = useState<'selected' | 'all'>('selected');
  const [copyPages, setCopyPages] = useState<number[]>([]);
  const [copyStatus, setCopyStatus] = useState('');
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<RedactionSuggestions>();
  const [suggestedRegion, setSuggestedRegion] = useState<RedactionRegion>();
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState<Rotation>(0);
  const [grid, setGrid] = useState(false);
  const [fit, setFit] = useState(1);
  const [dragRegion, setDragRegion] = useState<RedactionRegion>();
  const anchor = useRef<{ point: Point; pointerId: number }>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLDivElement>(null);
  const active = useRef(false);
  const previewOperation = useRef<string | undefined>(undefined);
  const copyOperation = useRef<string | undefined>(undefined);
  const scanOperation = useRef<string | undefined>(undefined);
  const copyScopeId = useId();
  const reportPageReady = useEffectEvent(onPageReady);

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
    let pending = true;
    const operationId = crypto.randomUUID();
    api.redactionPreview({ projectId, targetId, sourceVersion, page, regions: [], operationId }).then(reply => {
      if (!current) return;
      if (reply.ok) {
        setOriginal(reply.value);
        reportPageReady(reply.value);
        setDraft(reply.value.draft);
        if (reply.value.approvalOutdated) onOutdated(current => [...new Set([...current, pageKey(sourceVersion, page)])]);
      }
      else setFailure(reply.error.message);
    }).catch(() => { if (current) setFailure('Could not render the source.'); }).finally(() => { pending = false; });
    return () => {
      current = false;
      active.current = false;
      if (pending) void api.redactionCancelPreview({ projectId, targetId, operationId }).catch(() => {});
    };
  }, [api, projectId, targetId, sourceVersion, page, onOutdated, reload]);

  useEffect(() => {
    if (!viewport.current || !original) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const turned = rotation % 180 !== 0;
      setFit(Math.max(0.01, Math.min(1, width / (turned ? original.height : original.width), height / (turned ? original.width : original.height))));
    });
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, [original, rotation]);

  async function review(nextMode: 'final' | 'difference') {
    if (!draft) return;
    setBusy(true);
    setFailure('');
    const operationId = crypto.randomUUID();
    previewOperation.current = operationId;
    try {
      const reply = await api.redactionPreview({ projectId, targetId, sourceVersion, page, regions, operationId });
      if (!active.current) return;
      if (!reply.ok) { setFailure(reply.error.message); return; }
      if (reply.value.outdatedPages?.length) reportPageReady(reply.value);
      if (reply.value.approvalOutdated) onOutdated(current => [...new Set([...current, pageKey(sourceVersion, page)])]);
      if (reply.value.draft.binding !== draft.binding || reply.value.draft.revision !== draft.revision) {
        reloadOriginal('The source preview or mask draft changed. Review the current image.');
        return;
      }
      setLoaded('');
      setContextReviewed(false);
      setPreviewVersion(value => value + 1);
      setFinal(reply.value);
      setMode(nextMode);
    } catch { if (active.current) setFailure('Could not render the final preview.'); }
    finally {
      previewOperation.current = undefined;
      if (active.current) setBusy(false);
    }
  }

  const readyToApprove = final && !final.qrReview.blocking && final.approvalToken === loaded && mode === 'final'
    && (!final.contextReviewRequired || contextReviewed);

  async function changeApproval(approve: boolean) {
    if (approve && !readyToApprove) return;
    setBusy(true);
    setFailure('');
    const request = { projectId, targetId, sourceVersion, page };
    try {
      const reply = approve && final ? await api.redactionApprove({ ...request, regions, approvalToken: final.approvalToken, contextReviewed })
        : await api.redactionRevoke(request);
      if (!active.current) return;
      if (!reply.ok) { handleDraftError(reply.error); return; }
      onApproval(approve ? regions : null);
      if (!approve) setMode('edit');
      if ('warning' in reply.value && typeof reply.value.warning === 'string') setFailure(reply.value.warning);
    } catch { if (active.current) setFailure('Could not save the review.'); }
    finally { if (active.current) setBusy(false); }
  }

  function reloadOriginal(message: string) {
    setFailure(message);
    setOriginal(undefined);
    setDraft(undefined);
    setFinal(undefined);
    setMode('edit');
    setCopyMask(undefined);
    setSuggestions(undefined);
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
    setFailure('');
    try {
      const reply = await api.redactionEditDraft({ projectId, targetId, sourceVersion, page,
        binding: draft.binding, revision: draft.revision, action });
      if (!active.current) return;
      if (reply.ok) {
        setDraft(reply.value);
        setFinal(undefined);
      } else handleDraftError(reply.error);
    } catch { if (active.current) setFailure('Could not update the mask draft.'); }
    finally { if (active.current) setBusy(false); }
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

  async function searchMasks(search: RedactionMaskSearch) {
    if (!canEdit || !draft) return;
    const operationId = crypto.randomUUID();
    scanOperation.current = operationId;
    setBusy(true);
    onReviewBusy(true);
    setFailure('');
    setSuggestions(undefined);
    setSuggestedRegion(undefined);
    try {
      const reply = await api.redactionFindMasks({ projectId, targetId, sourceVersion, page, binding: draft.binding, operationId, ...search });
      if (!active.current) return;
      if (reply.ok) setSuggestions(reply.value);
      else if (reply.error.code !== 'CANCELLED') handleDraftError(reply.error);
    } catch { if (active.current) setFailure('Could not search the current preview.'); }
    finally {
      scanOperation.current = undefined;
      onReviewBusy(false);
      if (active.current) setBusy(false);
    }
  }

  function historyShortcut(event: KeyboardEvent) {
    if ((!event.ctrlKey && !event.metaKey) || event.altKey || (event.target instanceof HTMLInputElement)) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void editDraft({ kind: key === 'y' || event.shiftKey ? 'redo' : 'undo' });
  }

  function duplicate(region: RedactionRegion) {
    if (!original || regions.length >= 256) return;
    const offset = (start: number, end: number, size: number) => end < size ? Math.min(12, size - end) : -Math.min(12, start);
    const x = offset(region.x0, region.x1, original.width);
    const y = offset(region.y0, region.y1, original.height);
    if (x || y) void editDraft({ kind: 'replace', regions: [...regions, { x0: region.x0 + x, y0: region.y0 + y, x1: region.x1 + x, y1: region.y1 + y }] });
  }

  function expand(index: number) {
    if (!original) return;
    const padding = Number(expansion);
    if (!Number.isSafeInteger(padding) || padding < 1 || padding > 1024) return;
    const { width, height } = original;
    void editDraft({ kind: 'replace', regions: regions.map((region, i) => i === index ? {
      x0: Math.max(0, region.x0 - padding), y0: Math.max(0, region.y0 - padding),
      x1: Math.min(width, region.x1 + padding), y1: Math.min(height, region.y1 + padding),
    } : region) });
  }

  function pixel(event: PointerEvent): Point | undefined {
    if (!original || !image.current) return;
    const bounds = image.current.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const a = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
    const b = Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height));
    const [x, y] = rotation === 90 ? [b, 1 - a] : rotation === 180 ? [1 - a, 1 - b] : rotation === 270 ? [1 - b, a] : [a, b];
    return { x: x * original.width, y: y * original.height };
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
  const canEdit = mode === 'edit' && !!draft && !busy && !disabled && !approved && !copyOpen;
  const destinationPages = Array.from({ length: original?.pageCount ?? 0 }, (_, index) => index + 1)
    .filter(number => number !== page);
  const destinationUnit = original?.animated ? 'states' : 'pages';
  const textAtMaskEdge = suggestions?.kind === 'text' && suggestions.suggestions.some(({ region }) =>
    !regions.some(mask => contains(mask, region)) && regions.some(mask => intersects(mask, region)));
  const qrReview = final?.qrReview ?? original?.qrReview;
  const width = (original?.width ?? 0) * fit * zoom;
  const height = (original?.height ?? 0) * fit * zoom;
  const turned = rotation % 180 !== 0;
  const transform = rotation === 90 ? `translateX(${height}px) rotate(90deg)`
    : rotation === 180 ? `translate(${width}px, ${height}px) rotate(180deg)`
    : rotation === 270 ? `translateY(${width}px) rotate(270deg)` : undefined;
  return <>
    <div className="redaction-center" onKeyDown={historyShortcut}>
      <div className="redaction-tools" aria-label="Review display">
        <button type="button" disabled={!original || busy} aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>Edit selection</button>
        <button type="button" disabled={!original || busy || disabled || copyOpen} aria-pressed={mode === 'final'} onClick={() => void review('final')}>Preview final</button>
        <button type="button" disabled={!original || busy || disabled || copyOpen} aria-pressed={mode === 'difference'} onClick={() => void review('difference')}>Difference (private)</button>
        <button type="button" onClick={() => setZoom(value => Math.max(0.5, value / 1.25))} aria-label="Zoom out">−</button>
        <button type="button" onClick={() => setZoom(value => Math.min(8, value * 1.25))} aria-label="Zoom in">+</button>
        <button type="button" onClick={() => setRotation(value => ((value + 90) % 360) as Rotation)}>Rotate view</button>
        <button type="button" aria-pressed={grid} onClick={() => setGrid(value => !value)}>Grid</button>
      </div>
      <div className="redaction-viewport" ref={viewport}>
        {original && <div className="redaction-stage" style={{ width: turned ? height : width, height: turned ? width : height }}>
          <div className={'redaction-image' + (canEdit ? ' editable' : '')} ref={image} style={{ width, height, transform }}
            data-testid="redaction-canvas" tabIndex={0} aria-label="Mask canvas"
            onPointerDown={event => {
              if (!canEdit || anchor.current || !event.isPrimary || event.button !== 0 || regions.length >= 256) return;
              const point = pixel(event);
              if (!point) return;
              anchor.current = { point, pointerId: event.pointerId };
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={event => { if (anchor.current?.pointerId === event.pointerId) setDragRegion(selection(event)); }}
            onPointerCancel={event => { if (anchor.current?.pointerId === event.pointerId) { anchor.current = null; setDragRegion(undefined); } }}
            onPointerUp={event => {
              if (anchor.current?.pointerId !== event.pointerId) return;
              const region = selection(event);
              anchor.current = null;
              setDragRegion(undefined);
              if (region && canEdit) void editDraft({ kind: 'replace', regions: [...regions, region] });
            }}>
            {(mode !== 'final' || !final) && <img alt="Canonical source preview" src={pngSource(original)} draggable={false} />}
            {mode !== 'edit' && final && <img key={mode + previewVersion} alt="Final redaction preview" src={pngSource(final)} draggable={false}
              className={mode === 'difference' ? 'redaction-difference' : undefined} onLoad={() => setLoaded(final.approvalToken)} />}
            {mode === 'edit' && [...regions, ...(dragRegion ? [dragRegion] : [])].map((region, index) => <div key={index} className="redaction-region"
              style={{ left: region.x0 / original.width * 100 + '%', top: region.y0 / original.height * 100 + '%',
                width: (region.x1 - region.x0) / original.width * 100 + '%', height: (region.y1 - region.y0) / original.height * 100 + '%' }} />)}
            {mode === 'edit' && suggestedRegion && <div className="redaction-region redaction-suggested"
              style={{ left: suggestedRegion.x0 / original.width * 100 + '%', top: suggestedRegion.y0 / original.height * 100 + '%',
                width: (suggestedRegion.x1 - suggestedRegion.x0) / original.width * 100 + '%',
                height: (suggestedRegion.y1 - suggestedRegion.y0) / original.height * 100 + '%' }} />}
            {grid && mode === 'edit' && <div className="redaction-grid" />}
          </div>
        </div>}
      </div>
      {busy && <p role="status">{copyOperation.current ? 'Checking destination previews…'
        : scanOperation.current ? 'Searching the current preview…' : 'Updating review…'}</p>}
      {failure && <p role="alert">{failure}</p>}
    </div>
    <aside className="redaction-masks" aria-label="Masks and approval" onKeyDown={historyShortcut}>
      <h3>{regions.length} {regions.length === 1 ? 'mask' : 'masks'}</h3>
      {!approved && <p>Draw rectangles over the entire sensitive area. Review surrounding pixels, including blur, reflections and partially visible text or codes.</p>}
      {input.format === 'raw' && original && <p>This preview is developed from the camera sensor data. Large images may be reduced. The redacted result is an SDR PNG.</p>}
      {input.format === 'tiff' && original && <p>The reviewed TIFF pages are published with 8-bit SDR pixels.</p>}
      <div className="redaction-mask-tools">
        <button type="button" disabled={!canEdit || !draft?.canUndo} onClick={() => void editDraft({ kind: 'undo' })}>Undo mask change</button>
        <button type="button" disabled={!canEdit || !draft?.canRedo} onClick={() => void editDraft({ kind: 'redo' })}>Redo mask change</button>
      </div>
      {page !== undefined && (original?.animated ? <p>Review every displayed frame and any separate poster image. {preserveAnimation
        ? 'Verified APNG preserves frame timing and the number of plays. Release requires a Saver policy that allows APNG.'
        : 'The PDF uses one page per state. Animation timing and looping are removed.'}</p>
        : original?.rasterOutput === 'png' ? <p>The approved image will be published as a new PNG.</p>
        : original?.rasterOutput === 'pdf' ? <p>Review every image page before publishing the PDF.</p>
        : input.format === 'pdf' ? <p>Review the default layer view and visible annotation appearances. Each page requires approval.</p>
        : input.format === 'docx' || input.format === 'odt' ? <p>Check every rendered page, including headers and footers.</p>
        : input.format === 'xlsx' ? <p>Review every page of every visible sheet. Formula cells show their stored results.</p>
        : input.format === 'pptx' ? <p>Review each visible slide. Speaker notes are excluded.</p>
        : <p>Text is shown literally. Review each page before approving.</p>)}
      {!approved && regions.length > 0 && <label>Expansion (px) <input type="number" min={1} max={1024} value={expansion}
        disabled={!canEdit} onChange={event => setExpansion(event.currentTarget.value)} /></label>}
      {regions.length > 0 && <ol>{regions.map((region, index) => <li key={index}>
        <span>{region.x1 - region.x0} × {region.y1 - region.y0} px</span>
        {!approved && <div className="redaction-mask-tools">
          <button type="button" disabled={!canEdit} aria-label={`Remove mask ${index + 1}`}
            onClick={() => void editDraft({ kind: 'replace', regions: regions.filter((_, i) => i !== index) })}>Remove</button>
          <button type="button" disabled={!canEdit || regions.length >= 256 || (region.x1 - region.x0 === original?.width && region.y1 - region.y0 === original?.height)}
            aria-label={`Duplicate mask ${index + 1}`} onClick={() => duplicate(region)}>Duplicate</button>
          <button type="button" disabled={!canEdit || !/^[1-9]\d{0,3}$/.test(expansion) || Number(expansion) > 1024}
            aria-label={`Expand mask ${index + 1}`} onClick={() => expand(index)}>Expand</button>
        </div>}
        {page !== undefined && destinationPages.length > 0 && <button type="button"
          disabled={disabled || busy || mode !== 'edit' || copyOpen} aria-label={`Copy mask ${index + 1}`}
          onClick={() => { setCopyMask(index); setCopyScope('selected'); setCopyPages([]); setCopyStatus(''); setFailure(''); }}>Copy to…</button>}
      </li>)}</ol>}
      {copyOpen && <fieldset className="redaction-copy">
        <legend>Copy mask {copyMask + 1}</legend>
        <p>The mask uses the same pixel coordinates on each destination. Review each changed {original?.animated ? 'state' : 'page'} again.</p>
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
      {!approved && <section className="redaction-suggestions" aria-label="Find mask suggestions">
        <h4>Find mask suggestions</h4>
        <label>Text or keyword
          <input type="text" value={query} maxLength={128} disabled={!canEdit} onChange={event => setQuery(event.currentTarget.value)} />
        </label>
        <div className="redaction-mask-tools">
          <button type="button" disabled={!canEdit} onClick={() => void searchMasks({ kind: 'text', query })}>Find text</button>
          <button type="button" disabled={!canEdit} onClick={() => void searchMasks({ kind: 'faces' })}>Find faces</button>
          {scanOperation.current && <button type="button" onClick={() => {
            const operationId = scanOperation.current;
            if (operationId) void api.redactionCancelScan({ projectId, targetId, operationId }).catch(() => {});
          }}>Cancel search</button>}
        </div>
        {suggestions && <div>
          {suggestions.status !== 'complete' && <p role="status">{suggestions.kind === 'text' ? 'OCR' : 'Face detection'} {suggestions.status === 'incomplete'
            ? 'coverage is incomplete.' : 'is unavailable for this preview.'}</p>}
          {suggestions.alternativeText === 'different' && <p role="alert">The document text layer differs from the visible OCR. Review the entire page.</p>}
          {suggestions.alternativeText === 'unchecked' && <p role="status">The document text layer comparison is unavailable.</p>}
          {!suggestions.suggestions.length && <p>No suggestions for this search.</p>}
          {suggestions.suggestions.length > 0 && <ul>
            {suggestions.suggestions.map(({ region, label }, index) => <li key={index}>
              <button type="button" disabled={!canEdit || regions.length >= 256 || regions.some(mask => contains(mask, region))}
                onMouseEnter={() => setSuggestedRegion(region)} onMouseLeave={() => setSuggestedRegion(undefined)}
                onFocus={() => setSuggestedRegion(region)} onBlur={() => setSuggestedRegion(undefined)}
                onClick={() => { setSuggestedRegion(undefined); void editDraft({ kind: 'replace', regions: [...regions, region] }); }}>
                {label ? `Mask line ${index + 1} · ${label}` : `Mask face ${index + 1}`}
              </button>
            </li>)}
          </ul>}
          <p>Inspect the entire preview before approving. Detection can miss text and faces.</p>
        </div>}
        {textAtMaskEdge && <p role="alert">A mask edge crosses detected text. Review the entire line.</p>}
      </section>}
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
      {!approved && mode === 'final' && final?.contextReviewRequired && <div>
        <p>JPEG compression, blur or resizing can leave sensitive details outside a mask. Inspect the surrounding pixels at full size. If detail remains, edit the masks to cover the whole affected line or area.</p>
        <label><input type="checkbox" checked={contextReviewed} disabled={disabled || busy || loaded !== final.approvalToken}
          onChange={event => setContextReviewed(event.currentTarget.checked)} /> I reviewed the visible area outside the masks</label>
      </div>}
      {!approved ? <button type="button" onClick={() => void changeApproval(true)}
        disabled={disabled || busy || !readyToApprove}>Approve final preview</button>
        : <button type="button" disabled={disabled || busy || copyOpen} onClick={() => void changeApproval(false)}>Reopen approval</button>}
    </aside>
  </>;
}
