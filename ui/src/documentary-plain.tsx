
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { File, FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo, type LucideIcon } from 'lucide-react';
import { fileThumbnail, type FileThumbnail } from './file-thumbnail';
import { formatBytes } from './byte-size';
import { galleryReads } from './gallery-mosaic';
import { FileViewer } from './file-viewer';
import type { AnalysisTarget, AssetFormat, DocumentationSummary, DocumentaryPage, SourceFile } from './project-api';
import { imageFormat } from './data-links';
import { vectorFormat } from './vector-preview';
import { videoFormat } from './video-player';
import { defaultDocumentaryFolder, RevisionStatus, WorkflowControls, type WorkflowConfig, type WorkflowStatus } from './workflow-controls';

const batchSize = 100;
const archives = new Set<AssetFormat>(['zip', '7z', 'rar']);
const executables = new Set<AssetFormat>(['dll', 'exe']);
const documents = new Set<AssetFormat>(['txt', 'md', 'pdf', 'docx', 'odt', 'pptx']);
const audio = new Set<AssetFormat>(['mp3', 'flac', 'wav', 'aac', 'm4a']);

function fileIcon(format: AssetFormat | null): LucideIcon {
  if (!format) return File;
  if (archives.has(format)) return FileArchive;
  if (executables.has(format) || format === 'json') return FileCode;
  if (documents.has(format)) return FileText;
  if (audio.has(format)) return FileAudio;
  if (videoFormat(format)) return FileVideo;
  if (imageFormat(format) || vectorFormat(format)) return FileImage;
  if (['csv', 'tsv', 'xlsx'].includes(format)) return FileSpreadsheet;
  return File;
}

function ThumbnailContents({ thumbnail }: { thumbnail: FileThumbnail }) {
  if (thumbnail.kind === 'image') return <img src={thumbnail.src} alt={thumbnail.label} draggable={false} />;
  if (thumbnail.kind === 'text') return <pre className="documentary-text">{thumbnail.text}</pre>;
  return <div className="documentary-table"><table><tbody>
    {thumbnail.rows.map((row, i) => <tr key={i}>{row.map((value, j) => <td key={j}>{value}</td>)}</tr>)}
  </tbody></table></div>;
}

function DocumentaryTile({ file, projectId, nodeId, detail, icon: Icon, thumbnail }: {
  file: SourceFile; projectId: string; nodeId: string; detail: string; icon: LucideIcon; thumbnail?: ReactNode;
}) {
  const name = file.name;
  const trigger = useRef<HTMLButtonElement>(null);
  const [opened, setOpened] = useState(false);
  function close() {
    setOpened(false);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }

  return <>
    <article className="documentary-tile" title={name}>
      <div className="documentary-media" aria-hidden>{thumbnail ?? <Icon size={28} />}</div>
      <div className="documentary-caption">
        <button type="button" ref={trigger} onClick={() => setOpened(true)} aria-haspopup="dialog">{name}</button>
        <span>{detail}</span>
      </div>
    </article>
    {opened && <FileViewer asset={file} projectId={projectId} nodeId={nodeId} onClose={close} />}
  </>;
}

export function DocumentaryFile({ file, projectId, targetId, sourceRevision }: AnalysisTarget & {
  file: SourceFile; sourceRevision?: string;
}) {
  const tile = useRef<HTMLDivElement>(null);
  const [thumbnail, setThumbnail] = useState<FileThumbnail>();
  const { format, versionId } = file;

  useEffect(() => {
    const element = tile.current;
    const api = window.forge?.project;
    if (!element || !api?.documentaryPreview || !format || archives.has(format) || executables.has(format)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void galleryReads(async () => {
        if (signal.aborted) return;
        const reply = await (sourceRevision ? api.documentaryPreview({ projectId, targetId, sourceRevision, versionId })
          : api.viewerExcerpt({ projectId, nodeId: targetId, versionId }));
        if (signal.aborted || !reply.ok || !reply.value) return;
        const preview = await fileThumbnail(reply.value, signal);
        if (!signal.aborted) setThumbnail(preview);
      }).catch(() => {});
    });
    observer.observe(element);
    return () => { observer.disconnect(); controller.abort(); };
  }, [format, projectId, targetId, versionId, sourceRevision]);

  return <div ref={tile} className="documentary-file">
    <DocumentaryTile file={file} projectId={projectId} nodeId={targetId} detail={[format?.toUpperCase() ?? 'File', formatBytes(file.bytes)].join(' · ')}
      icon={fileIcon(format)} thumbnail={thumbnail && <ThumbnailContents thumbnail={thumbnail} />} />
  </div>;
}

export function DocumentaryPlain({ projectId, targetId, outputVersion, settings, status, disabled, onSave, onDirty }: AnalysisTarget & {
  outputVersion?: string; settings: WorkflowConfig; status?: WorkflowStatus; disabled: boolean;
  onSave: (settings: WorkflowConfig) => Promise<boolean>; onDirty: (dirty: boolean) => void;
}) {
  const [summary, setSummary] = useState<DocumentationSummary>();
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    setSummary(undefined);
    void window.forge?.project.documentationSummary({ projectId, targetId }).then(reply => {
      if (current && reply.ok) setSummary(reply.value);
    }).catch(() => {});
    return () => { current = false; };
  }, [projectId, targetId, outputVersion, settings.folder, reload]);
  const [revision, setRevision] = useState<Omit<DocumentaryPage, 'nextOffset'>>();
  const [error, setError] = useState('');

  useEffect(() => {
    const api = window.forge?.project;
    if (!api) return;
    let current = true;
    setRevision(undefined);
    setError('');

    const loadRevision = async () => {
      let offset: number | null = 0;
      let saved: Omit<DocumentaryPage, 'nextOffset'> | undefined;
      while (offset !== null && current) {
        const reply = await api.documentaryFiles({
          projectId, targetId, offset, sourceRevision: saved?.sourceRevision, limit: batchSize,
        });
        if (!current) return;
        if (!reply.ok) {
          setError(reply.error.message);
          return;
        }
        const { nextOffset, ...batch } = reply.value;
        if (saved) saved.items.push(...batch.items);
        else saved = batch;
        offset = nextOffset;
      }
      if (current) setRevision(saved);
    };

    void loadRevision().catch(() => { if (current) setError('Could not read the revision.'); });
    return () => { current = false; };
  }, [reload, projectId, targetId, outputVersion]);

  return <section className="documentary-plain" aria-label="Documentation revision files">
    <WorkflowControls kind="documents" summary={summary} settings={{ ...settings, folder: settings.folder || defaultDocumentaryFolder }}
      disabled={disabled} onSave={onSave} onDirty={onDirty} />
    {status && <RevisionStatus status={status} />}
    {error ? <div className="documentary-error">
      <span role="alert">{error}</span>
      <button type="button" onClick={() => setReload(value => value + 1)}>Reload revision</button>
    </div> : !revision ? <p role="status">Loading revision…</p> : <>
      {revision.total > 0 || revision.archiveName ? <header className="documentary-revision">
        <span>Latest revision</span>
        {revision.archiveName ? <strong>{revision.archiveName}</strong> : revision.savedAt &&
          <time dateTime={revision.savedAt}>{new Date(revision.savedAt).toLocaleString()}</time>}
      </header> : <p>No revision yet.</p>}
      {revision.items.map(file => <DocumentaryFile key={file.versionId}
        {...{ projectId, targetId, file }} sourceRevision={revision.sourceRevision} />)}
    </>}
  </section>;
}
