import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { EditorRenderProgress, type WorkflowStatus } from './workflow-controls';
import { MediaEditor } from './live-editor-media';
import { DatasetPlain } from './dataset-plain';
import { requestPlaybackSource } from './media-playback';
import type { AssetRef, AssetSelection, DatasetWorkbook, DatasetWorkbookEdit } from './project-api';
import './live-editor.css';

const PdfEditor = lazy(() => import('./live-editor-pdf'));
const DocxEditor = lazy(() => import('./live-editor-docx'));

export type AudioClip = { start: number; end: number; at: number; track?: 1 | 2; muted?: boolean; volume?: number };
export type TimelineClip = { start: number; end: number; at?: number; muted?: boolean; track?: 1 | 2 | 3;
  adjustments?: MediaAdjustments; audio?: AudioClip | false; videoHidden?: boolean };
export type MediaAdjustments = Partial<Record<
  'top' | 'right' | 'bottom' | 'left' | 'rotation' | 'decay' | 'exposure' | 'contrast' | 'saturation' | 'temperature' |
  'tint' | 'highlights' | 'shadows' | 'vignette' | 'sharpen' | 'grain' | 'grainThreshold' | 'grainSize' | 'volume' | 'blur' | 'vignetteDarkness' | 'vignetteCoverage' | 'distortion' | 'squeeze' |
  'curvatureX' | 'curvatureY' | 'letterbox' | 'pillarbox', number> &
  Record<'highlightColor' | 'shadowColor' | 'letterboxColor' | 'pillarboxColor', string> &
  Record<'flipX' | 'flipY' | 'grainColored' | 'letterboxTop' | 'letterboxBottom' | 'pillarboxLeft' | 'pillarboxRight', boolean>>;
export type MediaRecipe = MediaAdjustments & Partial<Record<'start' | 'end' | 'cutStart' | 'cutEnd', number>> &
  { clips?: TimelineClip[] };
export type EditorChange =
  | { kind: 'text'; text: string }
  | { kind: 'media'; recipe: MediaRecipe }
  | { kind: 'renderVideo' }
  | { kind: 'selectClip'; index: number }
  | { kind: 'document'; bytes: Uint8Array }
  | { kind: 'table'; edit: DatasetWorkbookEdit };
export type EditorState = { asset: AssetRef; sourceId: string; src?: string; text?: string; recipe?: MediaRecipe; preview?: string; photoRecipe?: MediaRecipe; workbook?: DatasetWorkbook };
export type EditorChangeResult = { asset: AssetRef; workbook?: DatasetWorkbook; preview?: string };
export type PublishEditor = (change: EditorChange) => Promise<EditorChangeResult | undefined>;
export type DocumentUpdate =
  | { kind: 'beginDocument'; token: string }
  | { kind: 'endDocument'; token: string; error?: string };
export type PublishDocument = (build: () => Promise<Uint8Array<ArrayBufferLike> | undefined>) => Promise<void>;
const PythonEditor = lazy(() => import('./python-editor'));
const ignoreDirty = () => {};

export default function LiveEditor({ projectId, nodeId, source, renderStatus, onDirty }: {
  onDirty: (dirty: boolean) => void;
  projectId: string; nodeId: string; source?: AssetRef; renderStatus?: WorkflowStatus;
}) {
  if (!source) return <p role="status" className="live-editor-empty">Connect one supported file to Editor.</p>;
  return <ConnectedEditor onDirty={onDirty} key={source.versionId} projectId={projectId} nodeId={nodeId} versionId={source.versionId} renderStatus={renderStatus} />;
}

function ConnectedEditor({ projectId, nodeId, versionId, renderStatus, onDirty }: AssetSelection & { onDirty: (dirty: boolean) => void; renderStatus?: WorkflowStatus }) {
  const [state, setState] = useState<EditorState>();
  const [text, setText] = useState<string>();
  const [document, setDocument] = useState<ArrayBuffer>();
  const [status, setStatus] = useState('');
  const [error, report] = useState('');
  const [tableBusy, setTableBusy] = useState(false);
  const sequence = useRef(0);
  const alive = useRef(false);
  useEffect(() => {
    const api = window.forge?.project;
    if (!api) return;
    const stop = new AbortController();
    alive.current = true;
    let url: string | undefined;
    void requestPlaybackSource(() => api.liveEditorOpen({ projectId, nodeId, versionId }), stop.signal).then(async reply => {
      if (!reply) return;
      if (!reply.ok) {
        if (!stop.signal.aborted) report(reply.error.message);
        return;
      }
      url = reply.value.src;
      if (stop.signal.aborted) {
        if (url) void api.videoRelease(url);
        return;
      }
      if (url) {
        const response = await fetch(url, { signal: stop.signal });
        if (!response.ok) throw new Error('Could not read the file.');
        if (['txt', 'md', 'py', 'json'].includes(reply.value.asset.format)) {
          const bytes = await response.arrayBuffer();
          setText(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        } else setDocument(await response.arrayBuffer());
        void api.videoRelease(url);
        url = undefined;
      } else if (reply.value.text !== undefined) setText(reply.value.text);
      if (!stop.signal.aborted) setState(reply.value);
    }).catch(error => { if (!stop.signal.aborted) report(error.message); });
    return () => {
      alive.current = false;
      stop.abort();
      if (url) void api.videoRelease(url);
    };
  }, [nodeId, projectId, versionId]);

  const publish: PublishEditor = async change => {
    if (!alive.current) return;
    if ((change.kind === 'media' || change.kind === 'selectClip') && state && ['mp4', 'mov', 'mkv', 'webm'].includes(state.asset.format)) {
      try {
        const reply = await window.forge?.project.liveEditorUpdate({ projectId, nodeId, versionId, change });
        if (reply?.ok) return reply.value;
        if (alive.current && reply?.error.code !== 'SOURCE_CHANGED') report(reply?.error.message ?? 'Editor is unavailable.');
      } catch { if (alive.current) report('Could not update the video draft.'); }
      return;
    }
    const id = ++sequence.current;
    const latest = () => alive.current && id === sequence.current;
    if (alive.current) { report(''); setStatus('Updating Files…'); }
    try {
      const reply = await window.forge?.project.liveEditorUpdate({ projectId, nodeId, versionId, change });
      if (!reply?.ok) {
        if (latest() && reply?.error.code !== 'SOURCE_CHANGED') report(reply?.error.message ?? 'Editor is unavailable.');
        return;
      }
      if (latest()) setStatus('Files ready');
      return reply.value;
    } catch {
      if (latest()) report('Could not update Files.');
    } finally {
      if (latest()) setStatus(current => current === 'Updating Files…' ? '' : current);
    }
  };
  const commitTable = (edit: DatasetWorkbookEdit, done?: () => void) => {
    if (tableBusy) return;
    setTableBusy(true);
    void publish({ kind: 'table', edit }).then(result => {
      if (!result?.workbook || !alive.current) return;
      setState(current => current && { ...current, workbook: result.workbook });
      done?.();
    }).finally(() => { if (alive.current) setTableBusy(false); });
  };
  const publishDocument: PublishDocument = async build => {
    const api = window.forge?.project;
    if (!api) return;
    const token = crypto.randomUUID();
    const input = { projectId, nodeId, versionId };
    let error: string | undefined;
    try {
      const opened = await api.liveEditorDocument({ ...input, change: { kind: 'beginDocument', token } });
      if (!opened.ok) throw new Error(opened.error.message);
      if (alive.current) setStatus('Updating Files…');
      const bytes = await build();
      if (bytes) await publish({ kind: 'document', bytes });
    } catch (failure) {
      error = failure instanceof Error ? failure.message : 'Could not update the document.';
      if (alive.current) { report(error); setStatus(''); }
    } finally { await api.liveEditorDocument({ ...input, change: { kind: 'endDocument', token, error } }).catch(() => {}); }
  };
  if (!state) return <p role={error ? 'alert' : 'status'} className="live-editor-empty">{error || 'Opening file…'}</p>;
  return <section className="live-editor" aria-label="Editor workbench">
    {error && <p className="live-editor-error" role="alert">{error}</p>}
    {['mp4', 'mov', 'mkv', 'webm'].includes(state.asset.format) &&
      <EditorRenderProgress status={renderStatus} sourceVersion={versionId} showError={!error} />}
    {status && <span className="live-editor-status" role="status">{status}</span>}
    {state.asset.format === 'py' && text !== undefined ? <Suspense fallback="Opening Python…">
      <PythonEditor initial={text} name={state.asset.name} publish={publish} onDirty={onDirty} />
    </Suspense>
    : text !== undefined ? <textarea aria-label="File text" spellCheck={false} value={text} onChange={event => {
      const next = event.currentTarget.value;
      setText(next);
      void publish({ kind: 'text', text: next });
    }} /> : state.workbook ? <DatasetPlain projectId={projectId} nodeId={nodeId} workbook={state.workbook}
      editableSheetCount={state.workbook.sheets.length} busy={tableBusy} onSave={commitTable} onDirty={ignoreDirty}
      embedded={state.asset.format === 'xlsx' ? 'workbook' : 'table'} />
      : document ? <Suspense fallback={<p role="status">Loading document tools…</p>}>
        {state.asset.format === 'pdf' ? <PdfEditor bytes={document} publish={publishDocument} report={report} />
          : <DocxEditor bytes={document} title={state.asset.name} publish={publishDocument} />}
      </Suspense> : <MediaEditor projectId={projectId} nodeId={nodeId} sourceId={state.sourceId} asset={state.asset} recipe={state.recipe}
        preview={state.preview} photoRecipe={state.photoRecipe} publish={publish} report={report} />}
  </section>;
}
