import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { formatBytes } from './byte-size';
import { createPortal } from 'react-dom';
import { AudioPlayer, audioFormats } from './audio-player';
import { AnimatedPicture } from './animated-picture';
import { HtmlAssetPreview } from './html-asset-preview';
import { imageFormat } from './data-links';
import { limitPdfZoom, useDocumentZoomWheel, useDoubleSpaceFit } from './document-zoom';
import { PageControls } from './document-view-controls';
import { MediaPlayerSlot } from './media-playback';
import { modelFormat } from './model-format';
import { PhotoViewer } from './photo-viewer';
import type { AssetSelection, MetadataPreview, SourceFile } from './project-api';
import { VideoPlayer, videoFormat } from './video-player';

const ModelViewer = lazy(() => import('./model-viewer'));
const TableViewer = lazy(() => import('./file-viewer-table'));
const DocxViewer = lazy(() => import('./file-viewer-docx'));

type FileProps = Omit<AssetSelection, 'versionId'> & {
  asset: SourceFile; sourceRevision?: string; poster?: string | null;
};
type Props = FileProps & { onClose: () => void; onNavigate?: (step: -1 | 1) => boolean; embedded?: boolean };

const textPageSize = 64 * 1024;

function FileContents({ asset, sourceRevision, projectId, nodeId, poster }: FileProps) {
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
  const textFile = format === 'txt' || format === 'py' || format === 'md' || format === 'json';
  const docx = format === 'docx';
  const office = format === 'pptx' || format === 'odt';
  const table = format === 'xlsx' || format === 'csv' || format === 'tsv';
  const canvas = useRef<HTMLCanvasElement>(null);
  const pdfViewport = useRef<HTMLDivElement>(null);
  const pdfDocument = useRef<import('pdfjs-dist').PDFDocumentProxy>(null);
  const [pdfPages, setPdfPages] = useState(0);
  const [pdfZoom, setPdfZoom] = useState(1);
  useDocumentZoomWheel(pdfViewport, factor => setPdfZoom(current => limitPdfZoom(current * factor)), pdfPages > 0 && !error);
  useDoubleSpaceFit(pdfViewport, () => { setPdfZoom(1); pdfViewport.current?.scrollTo(0, 0); }, pdfPages > 0 && !error, true);

  useEffect(() => {
    const api = window.forge?.project;
    if (!api || video || model || table || format === 'html') return;
    const input = { projectId, nodeId, versionId };
    const controller = new AbortController();
    const { signal } = controller;
    let lease: { src: string; media: boolean } | undefined;
    const release = (value: { src: string; media: boolean }) =>
      (value.media ? api.videoRelease(value.src) : api.releaseImage(value.src)).catch(() => {});
    async function load() {
      if (docx || pdf || image || textFile) {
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
  }, [projectId, nodeId, versionId, format, video, model, pdf, image, audio, docx, office, textFile, table]);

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
      const pane = pdfViewport.current;
      if (!pane) return;
      const draw = () => {
        if (!active || !pane.clientWidth || !pane.clientHeight) return;
        const displayScale = pdfZoom * Math.min(pane.clientWidth / base.width, pane.clientHeight / base.height);
        const scale = Math.min(displayScale * window.devicePixelRatio, Math.sqrt(24_000_000 / (base.width * base.height)),
          8192 / Math.max(base.width, base.height));
        const viewport = sheet.getViewport({ scale });
        task?.cancel();
        element.style.width = Math.round(base.width * displayScale) + 'px';
        element.style.height = Math.round(base.height * displayScale) + 'px';
        const bitmap = window.document.createElement('canvas');
        bitmap.width = Math.ceil(viewport.width);
        bitmap.height = Math.ceil(viewport.height);
        const next = sheet.render({ canvas: bitmap, viewport, background: '#fff' });
        task = next;
        void next.promise.then(() => {
          if (!active || task !== next) return;
          element.width = bitmap.width;
          element.height = bitmap.height;
          element.getContext('2d')?.drawImage(bitmap, 0, 0);
        }).catch(problem => {
          if (active && problem.name !== 'RenderingCancelledException') setError('Could not render this page.');
        });
      };
      observer = new ResizeObserver(draw);
      observer.observe(pane);
    }).catch(() => { if (active) setError('Could not render this page.'); });
    return () => { active = false; observer?.disconnect(); task?.cancel(); };
  }, [page, pdfPages, pdfZoom]);

  if (error) return <p role="alert">{error}</p>;
  if (format === 'html') return <HtmlAssetPreview key={versionId} projectId={projectId} nodeId={nodeId}
    versionId={versionId} name={name} expanded />;
  const playbackId = projectId + ':' + nodeId + ':' + versionId + ':viewer';
  if (model) return <Suspense fallback={<p role="status">Opening 3D scene…</p>}><ModelViewer
    projectId={projectId} nodeId={nodeId} versionId={versionId} format={format} name={name} /></Suspense>;
  if (table) return <Suspense fallback={<p role="status">Opening table…</p>}><TableViewer
    projectId={projectId} nodeId={nodeId} versionId={versionId} /></Suspense>;
  if (docx) {
    const loading = <p role="status">Opening document…</p>;
    return src ? <Suspense fallback={loading}><DocxViewer src={src} /></Suspense> : loading;
  }
  if (video) return <MediaPlayerSlot id={playbackId}><VideoPlayer viewer projectId={projectId} nodeId={nodeId} versionId={versionId}
    sourceRevision={sourceRevision} format={format} name={name} poster={poster} onClose={() => {}} /></MediaPlayerSlot>;
  if (pdfPages) return <>
    <div className="file-viewer-pdf-scroll" ref={pdfViewport} tabIndex={0} aria-label="PDF view">
      <div><canvas ref={canvas} aria-label={'Page ' + page} /></div>
    </div>
    <PageControls page={page} total={pdfPages} onPage={next => {
      pdfViewport.current?.scrollTo(0, 0);
      setPage(next);
    }} />
  </>;
  if (image && src) return format === 'gif' || format === 'webp' ? <AnimatedPicture src={src} name={name} format={format} />
    : <PhotoViewer src={src} name={name} onError={() => setError('Could not display this image.')} />;
  if (audio) return <MediaPlayerSlot id={playbackId}><AudioPlayer viewer name={name} projectId={projectId} nodeId={nodeId} versionId={versionId}
    cover={preview?.kind === 'image' ? preview.src : undefined} /></MediaPlayerSlot>;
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

export function FileViewer({ onClose, onNavigate, embedded = false, ...props }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const layout = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  const navigate = useRef(onNavigate);
  close.current = onClose;
  navigate.current = onNavigate;
  useEffect(() => {
    const modal = dialog.current;
    const element = modal ?? layout.current;
    if (!element) return;
    if (modal) {
      modal.showModal();
      void window.forge?.setGalleryImageFullscreen(true).catch(() => {});
    }
    const wheel = (event: WheelEvent) => {
      if (!event.altKey || !event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      close.current();
    };
    const playback = (event: KeyboardEvent) => {
      if (modal?.open === false || event.defaultPrevented || event.code !== 'Space' || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target;
      if (target instanceof Node && target !== element.ownerDocument.body && !element.contains(target)) return;
      const toggle = element.querySelector<HTMLButtonElement>('button[data-media-play-toggle]:enabled');
      if (!toggle) return;
      const control = target instanceof Element && target.closest(
        'button, [role="button"], a[href], input:not([type="range"]), select, textarea, [contenteditable]:not([contenteditable="false"])');
      if (control && control !== toggle) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) toggle.click();
    };
    const arrow = (event: KeyboardEvent) => {
      const move = navigate.current;
      if (!move || modal?.open === false || event.defaultPrevented ||
        (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      // Keep native control navigation and table scrolling inside the viewer.
      if (event.target instanceof HTMLElement &&
        (event.target.isContentEditable || event.target.closest('input, textarea, select, .file-table-scroll'))) return;
      event.preventDefault();
      event.stopPropagation();
      if (move(event.key === 'ArrowLeft' ? -1 : 1)) {
        element.querySelector<HTMLMediaElement>('audio, video')?.pause();
      }
    };
    element.addEventListener('wheel', wheel, { capture: true, passive: false });
    element.ownerDocument.addEventListener('keydown', playback, true);
    element.ownerDocument.addEventListener('keydown', arrow, true);
    return () => {
      element.removeEventListener('wheel', wheel, true);
      element.ownerDocument.removeEventListener('keydown', playback, true);
      element.ownerDocument.removeEventListener('keydown', arrow, true);
      if (modal) {
        modal.close();
        void window.forge?.setGalleryImageFullscreen(false).catch(() => {});
      }
    };
  }, [embedded]);
  useEffect(() => {
    layout.current?.focus({ preventScroll: true });
  }, [props.asset.versionId]);
  const content = <FileContents key={props.asset.versionId} {...props} />;
  if (embedded) return <section className="file-viewer file-viewer-layout file-viewer-embedded" ref={layout}
    tabIndex={-1} role="dialog" aria-label={props.asset.name} onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); onClose(); }
    }}>{content}</section>;
  return createPortal(<dialog ref={dialog} className="file-viewer" aria-label={props.asset.name}
    onCancel={event => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      onClose();
    }}
    onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); onClose(); } }}>
    <section className="file-viewer-layout" ref={layout} tabIndex={-1}>
      <header>{props.asset.name}</header>
      {content}
    </section>
  </dialog>, document.body);
}
