import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { formatBytes } from './byte-size';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { AudioPlayer, audioFormats } from './audio-player';
import { AnimatedPicture } from './animated-picture';
import { imageFormat } from './data-links';
import { modelFormat } from './model-format';
import { PhotoViewer } from './photo-viewer';
import type { AssetSelection, MetadataPreview, SourceFile } from './project-api';
import { VideoPlayer, videoFormat } from './video-player';

const ModelViewer = lazy(() => import('./model-viewer'));

type Props = Omit<AssetSelection, 'versionId'> & {
  asset: SourceFile; sourceRevision?: string; poster?: string | null; onClose: () => void;
};

export function PageControls({ page, total, onPage }: { page: number; total: number; onPage: (page: number) => void }) {
  return <div className="file-viewer-pages">
    <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft size={16} /></button>
    <span aria-live="polite">{page} / {total}</span>
    <button type="button" aria-label="Next page" disabled={page >= total} onClick={() => onPage(page + 1)}><ChevronRight size={16} /></button>
  </div>;
}

const textPageSize = 64 * 1024;

function FileContents({ asset, sourceRevision, projectId, nodeId, poster }: Omit<Props, 'onClose'>) {
  const [src, setSrc] = useState<string>();
  const [officePdfSize, setOfficePdfSize] = useState(0);
  const [preview, setPreview] = useState<MetadataPreview | { kind: 'document' }>();
  const [text, setText] = useState<string>();
  const [pages, setPages] = useState<string[]>();
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const { format, versionId, name, bytes } = asset;
  const video = format !== null && videoFormat(format);
  const model = modelFormat(format);
  const pdf = format === 'pdf' || format === 'ai';
  const audio = format !== null && audioFormats.includes(format);
  const image = format !== null && imageFormat(format);
  const textFile = format === 'txt' || format === 'md' || format === 'json';
  const office = format === 'pptx' || format === 'docx' || format === 'odt';
  const canvas = useRef<HTMLCanvasElement>(null);
  const pdfDocument = useRef<import('pdfjs-dist').PDFDocumentProxy>(null);
  const [pdfPages, setPdfPages] = useState(0);

  useEffect(() => {
    const api = window.forge?.project;
    if (!api || video || model) return;
    const input = { projectId, nodeId, versionId };
    const controller = new AbortController();
    const { signal } = controller;
    let lease: { src: string; media: boolean } | undefined;
    const release = (value: { src: string; media: boolean }) =>
      (value.media ? api.videoRelease(value.src) : api.releaseImage(value.src)).catch(() => {});
    async function load() {
      if (pdf || image || textFile) {
        const reply = await api!.viewerAsset(input);
        if (!reply.ok) throw new Error(reply.error.message);
        if (signal.aborted) { await release(reply.value); return; }
        lease = reply.value;
        setSrc(reply.value.src);
      } else if (office) {
        const rendered = await api!.viewerAsset(input).catch(() => undefined);
        if (rendered?.ok && rendered.value.pdf) {
          if (signal.aborted) { await release(rendered.value); return; }
          lease = rendered.value;
          setOfficePdfSize(rendered.value.bytes);
          setSrc(rendered.value.src);
          return;
        }
        if (signal.aborted) return;
        const reply = await api!.officePages(input);
        if (!reply.ok) throw new Error(reply.error.message);
        if (!signal.aborted) setPages(reply.value);
      } else {
        const reply = await api!.viewerExcerpt(input);
        if (!reply.ok) {
          if (audio) return;
          throw new Error(reply.error.message);
        }
        if (!signal.aborted) setPreview(reply.value ?? { kind: 'document' });
      }
    }
    void load().catch(error => { if (!signal.aborted) setError(error.message || 'Could not read this file.'); });
    return () => { controller.abort(); if (lease) void release(lease); };
  }, [projectId, nodeId, versionId, video, model, pdf, image, audio, office, textFile]);

  useEffect(() => {
    if (!textFile || !src) return;
    const controller = new AbortController();
    const start = (page - 1) * textPageSize;
    const end = Math.min(bytes, start + textPageSize);
    const continuation = (value: number | undefined) => value !== undefined && (value & 0xc0) === 0x80;
    setText(undefined);
    void fetch(src, { signal: controller.signal, headers: { Range: 'bytes=' + start + '-' + (Math.min(bytes, end + 3) - 1) } })
      .then(async response => {
        if (response.status !== 206) throw new Error('Could not read text.');
        const chunk = new Uint8Array(await response.arrayBuffer());
        let from = 0;
        let to = end - start;
        while (continuation(chunk[from])) from++;
        while (continuation(chunk[to])) to++;
        if (!controller.signal.aborted) setText(new TextDecoder().decode(chunk.subarray(from, to)));
      }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [textFile, src, bytes, page]);

  useEffect(() => {
    const size = officePdfSize || (pdf ? bytes : 0);
    if (!size || !src) return;
    const controller = new AbortController();
    let close: (() => void) | undefined;
    void import('./file-viewer-pdf').then(({ openViewerPdf }) => {
      if (controller.signal.aborted) return;
      close = openViewerPdf(src, size, controller.signal, document => {
        pdfDocument.current = document;
        setPdfPages(document.numPages);
      }, setError);
    }).catch(() => { if (!controller.signal.aborted) setError('Could not open this PDF.'); });
    return () => { controller.abort(); close?.(); pdfDocument.current = null; };
  }, [src, pdf, bytes, officePdfSize]);

  useEffect(() => {
    const element = canvas.current;
    const document = pdfDocument.current;
    if (!element || !document) return;
    let task: import('pdfjs-dist').RenderTask | undefined;
    let observer: ResizeObserver | undefined;
    let active = true;
    void document.getPage(page).then(sheet => {
      if (!active) return;
      const base = sheet.getViewport({ scale: 1 });
      const pane = element.parentElement;
      if (!pane) return;
      const draw = () => {
        if (!active || !pane.clientWidth || !pane.clientHeight) return;
        const fit = Math.min(pane.clientWidth / base.width, pane.clientHeight / base.height);
        const scale = Math.min(fit * window.devicePixelRatio, Math.sqrt(24_000_000 / (base.width * base.height)),
          8192 / Math.max(base.width, base.height));
        const viewport = sheet.getViewport({ scale });
        task?.cancel();
        element.width = Math.ceil(viewport.width);
        element.height = Math.ceil(viewport.height);
        element.style.width = Math.round(base.width * fit) + 'px';
        element.style.height = Math.round(base.height * fit) + 'px';
        task = sheet.render({ canvas: element, viewport, background: '#fff' });
        void task.promise.catch(problem => {
          if (active && problem.name !== 'RenderingCancelledException') setError('Could not render this page.');
        });
      };
      observer = new ResizeObserver(draw);
      observer.observe(pane);
      draw();
    }).catch(() => { if (active) setError('Could not render this page.'); });
    return () => { active = false; observer?.disconnect(); task?.cancel(); };
  }, [page, pdfPages]);

  if (error) return <p role="alert">{error}</p>;
  if (model) return <Suspense fallback={<p role="status">Opening 3D scene…</p>}><ModelViewer
    projectId={projectId} nodeId={nodeId} versionId={versionId} format={format} name={name} /></Suspense>;
  if (video) return <VideoPlayer viewer projectId={projectId} nodeId={nodeId} versionId={versionId}
    sourceRevision={sourceRevision} format={format} name={name} poster={poster} onClose={() => {}} />;
  if (pdfPages) return <>
    <div className="file-viewer-picture"><canvas ref={canvas} aria-label={'Page ' + page} /></div>
    <PageControls page={page} total={pdfPages} onPage={setPage} />
  </>;
  if (image && src) return format === 'gif' || format === 'webp' ? <AnimatedPicture src={src} name={name} format={format} />
    : <PhotoViewer src={src} name={name} onError={() => setError('Could not display this image.')} />;
  if (audio) return <AudioPlayer viewer name={name} projectId={projectId} nodeId={nodeId} versionId={versionId}
    cover={preview?.kind === 'image' ? preview.src : undefined} />;
  if (text !== undefined) return <>
    <div className="file-viewer-document"><pre>{text}</pre></div>
    {bytes > textPageSize && <PageControls page={page} total={Math.ceil(bytes / textPageSize)} onPage={setPage} />}
  </>;
  if (pages) return pages.length ? <>
    <div className="file-viewer-document"><pre>{pages[page - 1] || 'No readable text on this page'}</pre></div>
    <PageControls page={page} total={pages.length} onPage={setPage} />
  </> : <p>No readable pages.</p>;
  if (preview?.kind === 'image' || preview?.kind === 'svg') return <PhotoViewer
    src={preview.kind === 'image' ? preview.src : 'data:image/svg+xml;base64,' + preview.base64} name={name} />;
  if (preview?.kind === 'text') return <div className="file-viewer-document"><pre>{preview.text}</pre></div>;
  if (preview?.kind === 'table') return <div className="file-viewer-document"><table><tbody>
    {preview.rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column}>{cell}</td>)}</tr>)}
  </tbody></table></div>;
  if (preview) return <p>{format?.toUpperCase() ?? 'File'} · {formatBytes(bytes)}</p>;
  return <p role="status">Opening file…</p>;
}

export function FileViewer({ onClose, ...props }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    void window.forge?.setGalleryImageFullscreen(true).catch(() => {});
    const wheel = (event: WheelEvent) => {
      if (!event.altKey || !event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      close.current();
    };
    element.addEventListener('wheel', wheel, { capture: true, passive: false });
    return () => {
      element.removeEventListener('wheel', wheel, true);
      element.close();
      void window.forge?.setGalleryImageFullscreen(false).catch(() => {});
    };
  }, []);
  return createPortal(<dialog ref={dialog} className="file-viewer" aria-label={props.asset.name}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); onClose(); } }}>
    <section className="file-viewer-layout">
      <header>{props.asset.name}</header>
      <FileContents key={props.asset.versionId} {...props} />
    </section>
  </dialog>, document.body);
}
