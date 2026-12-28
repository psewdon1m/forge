import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Square, Type, Undo2 } from 'lucide-react';
import { getDocument, PDFWorker, type PDFDocumentProxy } from 'pdfjs-dist';
import ViewerWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';
import { degrees, PDFDocument } from 'pdf-lib';
import { limitPdfZoom, useDocumentZoomWheel, useDoubleSpaceFit } from './document-zoom';
import { PageControls, PdfZoomControls } from './document-view-controls';
import type { PublishDocument } from './live-editor';

type Position = { x: number; y: number };
type CoverMark = Position & { kind: 'cover'; page: number; w: number; h: number };
type TextMark = Position & { kind: 'text'; page: number; text: string; size: number };
export type Mark = CoverMark | TextMark;
const textLineHeight = 1.2;

function paint(canvas: HTMLCanvasElement, marks: readonly Mark[]) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#000';
  for (const mark of marks) {
    const x = mark.x * canvas.width;
    const y = mark.y * canvas.height;
    if (mark.kind === 'cover') ctx.fillRect(Math.floor(x), Math.floor(y), Math.ceil(mark.w * canvas.width) + 1, Math.ceil(mark.h * canvas.height) + 1);
    else {
      const size = mark.size * canvas.width;
      ctx.font = size + 'px sans-serif';
      ctx.textBaseline = 'top';
      mark.text.split('\n').forEach((line, lineNo) => ctx.fillText(line, x, y + size * textLineHeight * lineNo));
    }
  }
}

async function outputPdf(bytes: ArrayBuffer, source: PDFDocumentProxy, marks: readonly Mark[], signal: AbortSignal) {
  if (!marks.length) return new Uint8Array(bytes);
  const flatten = marks.some(mark => mark.kind === 'cover');
  const result = flatten ? await PDFDocument.create() : await PDFDocument.load(bytes);
  for (let index = 0; index < source.numPages; index++) {
    signal.throwIfAborted();
    const pageMarks = marks.filter(mark => mark.page === index);
    if (!flatten && !pageMarks.length) continue;
    const page = await source.getPage(index + 1);
    const { width, height } = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(2.5, Math.sqrt(16_000_000 / (width * height))) });
    const canvas = window.document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    if (flatten) {
      const render = page.render({ canvas, viewport });
      const cancel = () => render.cancel();
      signal.addEventListener('abort', cancel, { once: true });
      try { await render.promise; } finally { signal.removeEventListener('abort', cancel); }
      paint(canvas, pageMarks);
      const image = await result.embedPng(canvas.toDataURL());
      result.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
    } else {
      paint(canvas, pageMarks);
      const image = await result.embedPng(canvas.toDataURL());
      const [x, y] = viewport.convertToPdfPoint(0, viewport.height);
      const [rightX, rightY] = viewport.convertToPdfPoint(viewport.width, viewport.height);
      const [topX, topY] = viewport.convertToPdfPoint(0, 0);
      result.getPage(index).drawImage(image, { x, y, width: Math.hypot(rightX - x, rightY - y),
        height: Math.hypot(topX - x, topY - y), rotate: degrees(Math.atan2(rightY - y, rightX - x) * 180 / Math.PI) });
    }
  }
  return result.save();
}

export async function editPdf(bytes: ArrayBuffer, marks?: Mark[]) {
  const port = new ViewerWorker();
  const worker = PDFWorker.create({ port });
  const loading = getDocument({ data: new Uint8Array(bytes.slice(0)), worker, enableXfa: false, useWasm: false, useWorkerFetch: false });
  try {
    const doc = await loading.promise;
    if (!marks) {
      const pages = [];
      for (let index = 1; index <= Math.min(20, doc.numPages); index++) {
        const page = await doc.getPage(index);
        const content = await page.getTextContent();
        pages.push(content.items.flatMap(item => 'str' in item ? item.str : []).join(' ').slice(0, 10000));
      }
      return { pages, count: doc.numPages };
    }
    if (!Array.isArray(marks) || !marks.length || marks.length > 100 || marks.some(mark =>
      !Number.isInteger(mark.page) || mark.page < 0 || mark.page >= doc.numPages ||
      ![mark.x, mark.y].every(value => Number.isFinite(value) && value >= 0 && value < 1) ||
      (mark.kind === 'cover' ? !(mark.w > 0 && mark.h > 0 && mark.x + mark.w <= 1 && mark.y + mark.h <= 1)
        : mark.kind !== 'text' || typeof mark.text !== 'string' || !mark.text || mark.text.length > 2000 || !(mark.size > 0 && mark.size <= 1)))) {
      throw new Error('Supply valid marks in page-relative coordinates.');
    }
    return { bytes: await outputPdf(bytes, doc, marks, new AbortController().signal) };
  } finally {
    await loading.destroy().catch(() => {});
    worker.destroy();
    port.terminate();
  }
}

export default function PdfEditor({ bytes, publish, report }: {
  bytes: ArrayBuffer; publish: PublishDocument; report: (message: string) => void;
}) {
  const [doc, setDoc] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(0);
  const [raster, setRaster] = useState<{ page: number; width: number; height: number }>();
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [coverDraft, setCoverDraft] = useState<CoverMark>();
  const [textDraft, setTextDraft] = useState<{ mark: TextMark; index?: number }>();
  const [tool, setTool] = useState<'cover' | 'text'>();
  const [textSize, setTextSize] = useState(.025);
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useDocumentZoomWheel(scroller, factor => setZoom(current => limitPdfZoom(current * factor)), Boolean(raster));
  function fitPage() { setZoom(1); scroller.current?.scrollTo(0, 0); }
  useDoubleSpaceFit(scroller, fitPage, Boolean(raster));
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => setViewport({ width, height }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const start = useRef<Position>(undefined);
  const renderJob = useRef<AbortController>(undefined);
  const reportRef = useRef(report);
  reportRef.current = report;
  const renderZoom = Math.max(1, zoom);
  useEffect(() => {
    const port = new ViewerWorker();
    const worker = PDFWorker.create({ port });
    const loading = getDocument({ data: new Uint8Array(bytes.slice(0)), worker, enableXfa: false, useWasm: false,
      useWorkerFetch: false });
    let alive = true;
    void loading.promise.then(value => { if (alive) setDoc(value); }).catch(error => { if (alive) reportRef.current(error.message); });
    return () => {
      alive = false;
      // A pending output can finish even after leaving the pane.
      const job = renderJob.current;
      const dispose = () => { void loading.destroy().catch(() => {}).finally(() => { worker.destroy(); port.terminate(); }); };
      if (job && !job.signal.aborted) job.signal.addEventListener('abort', dispose, { once: true });
      else dispose();
    };
  }, [bytes]);
  useEffect(() => {
    let alive = true;
    let render: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined;
    void doc?.getPage(page + 1).then(async value => {
      if (!alive || !canvas.current) return;
      const base = value.getViewport({ scale: 1 });
      const baseScale = Math.min(1.8, 1600 / Math.max(base.width, base.height));
      const viewport = value.getViewport({
        scale: Math.min(baseScale * renderZoom, Math.sqrt(16_000_000 / (base.width * base.height))),
      });
      const bitmap = window.document.createElement('canvas');
      bitmap.width = Math.ceil(viewport.width);
      bitmap.height = Math.ceil(viewport.height);
      render = value.render({ canvas: bitmap, viewport, background: '#fff' });
      await render.promise;
      render = undefined;
      const target = canvas.current;
      if (!alive || !target) return;
      target.width = bitmap.width;
      target.height = bitmap.height;
      target.getContext('2d')?.drawImage(bitmap, 0, 0);
      setRaster({ page, width: bitmap.width, height: bitmap.height });
    }).catch(error => { if (alive) reportRef.current(error.message); });
    return () => { alive = false; render?.cancel(); };
  }, [doc, page, renderZoom]);
  useEffect(() => {
    const layer = overlay.current;
    if (!layer) return;
    layer.getContext('2d')?.clearRect(0, 0, layer.width, layer.height);
    const visible = marks.filter((mark, index) => mark.page === page && index !== textDraft?.index);
    paint(layer, coverDraft ? [...visible, coverDraft] : visible);
  }, [coverDraft, marks, page, raster, textDraft?.index]);

  function commit(next: Mark[]) {
    if (!doc) return;
    setMarks(next);
    renderJob.current?.abort();
    const job = new AbortController();
    renderJob.current = job;
    void publish(async () => {
      try { return await outputPdf(bytes, doc, next, job.signal); }
      catch (error) { if (!job.signal.aborted) throw error; }
    }).finally(() => job.abort());
  }

  function point(event: { clientX: number; clientY: number }) {
    const box = canvas.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - box.x) / box.width)),
      y: Math.max(0, Math.min(1, (event.clientY - box.y) / box.height)) };
  }
  function rect(first: Position, last: Position): CoverMark {
    return { kind: 'cover', page, x: Math.min(first.x, last.x), y: Math.min(first.y, last.y),
      w: Math.abs(first.x - last.x), h: Math.abs(first.y - last.y) };
  }

  function textMarkAt(position: Position) {
    const layer = overlay.current;
    const context = layer?.getContext('2d');
    if (!layer || !context) return -1;
    for (let index = marks.length - 1; index >= 0; index--) {
      const mark = marks[index];
      if (mark.kind !== 'text' || mark.page !== page || position.x < mark.x || position.y < mark.y) continue;
      const size = mark.size * layer.width;
      const line = mark.text.split('\n')[Math.floor((position.y - mark.y) * layer.height / (size * textLineHeight))];
      if (!line) continue;
      context.font = size + 'px sans-serif';
      if ((position.x - mark.x) * layer.width <= context.measureText(line).width) return index;
    }
    return -1;
  }

  function finishText() {
    if (!textDraft) return;
    const { mark, index } = textDraft;
    setTextDraft(undefined);
    if (index === undefined) {
      if (mark.text.trim()) commit([...marks, mark]);
      return;
    }
    const previous = marks[index];
    if (previous?.kind !== 'text' || previous.text === mark.text) return;
    commit(mark.text.trim() ? marks.map((item, i) => i === index ? mark : item) : marks.filter((_, i) => i !== index));
  }

  function changePage(next: number) {
    setPage(next);
    scroller.current?.scrollTo(0, 0);
  }

  const ratio = raster ? raster.width / raster.height : undefined;
  const fitWidth = ratio ? Math.min(viewport.width, viewport.height * ratio) : 0;

  return <div className="live-pdf" aria-label="PDF editor">
    <nav className="live-pdf-toolbar" aria-label="PDF tools">
      <button type="button" aria-pressed={tool === 'cover'} onClick={() => setTool(tool === 'cover' ? undefined : 'cover')}
        data-help="Drag to cover a region with black. The result is flattened so covered content cannot be selected.">
        <Square size={14} /> Black box</button>
      <button type="button" aria-pressed={tool === 'text'} onClick={() => setTool(tool === 'text' ? undefined : 'text')}
        data-help="Click the page to add or edit text. Click outside or press Ctrl+Enter to apply. Press Escape to cancel."><Type size={15} /> Add text</button>
      <button type="button" disabled={!marks.length} onClick={() => commit(marks.slice(0, -1))}><Undo2 size={14} /> Undo mark</button>
      {tool === 'text' && <input className="comparison-slider" type="range" aria-label="Text size" min={.01} max={.1} step={.005}
        value={textSize} onChange={event => setTextSize(event.currentTarget.valueAsNumber)} />}
    </nav>
    <div className="live-pdf-stage">
      <div className="live-pdf-scroll" ref={scroller} tabIndex={0} aria-label="PDF view">
        <div className="live-pdf-scroll-inner">
        <div className="live-pdf-page" data-tool={tool} aria-label="PDF page" data-loading={raster?.page !== page || undefined}
          style={{ width: fitWidth ? fitWidth * zoom : undefined, aspectRatio: ratio }}
          onPointerDown={event => {
            if (raster?.page !== page || event.button !== 0) return;
            if (!textDraft) scroller.current?.focus({ preventScroll: true });
            if (!tool) return;
            const position = point(event);
            if (tool === 'text') {
              event.preventDefault();
              if (textDraft) { finishText(); return; }
              const index = textMarkAt(position);
              const mark = marks[index];
              if (mark?.kind === 'text') setTextDraft({ mark, index });
              else setTextDraft({ mark: { kind: 'text', page, size: textSize, text: '',
                x: Math.min(position.x, 1 - textSize),
                y: Math.min(position.y, Math.max(0, 1 - textSize * textLineHeight * raster.width / raster.height)) } });
            } else {
              start.current = position;
              event.currentTarget.setPointerCapture(event.pointerId);
            }
          }}
          onPointerMove={event => { if (start.current) setCoverDraft(rect(start.current, point(event))); }}
          onPointerUp={event => {
            if (!start.current) return;
            const mark = rect(start.current, point(event));
            start.current = undefined;
            setCoverDraft(undefined);
            if (mark.w > .002 && mark.h > .002) commit([...marks, mark]);
          }}
          onPointerCancel={() => { start.current = undefined; setCoverDraft(undefined); }}>
          <canvas ref={canvas} />
          <canvas ref={overlay} width={raster?.width} height={raster?.height} className="live-pdf-overlay" />
          {textDraft && <textarea autoFocus rows={1} wrap="off" spellCheck={false} aria-label="PDF page text"
            className="live-pdf-text" value={textDraft.mark.text} style={{
              '--pdf-text-x': textDraft.mark.x * 100 + '%',
              '--pdf-text-y': textDraft.mark.y * 100 + '%',
              fontSize: textDraft.mark.size * 100 + 'cqw',
              lineHeight: textLineHeight,
            } as CSSProperties}
            onChange={event => setTextDraft({ ...textDraft, mark: { ...textDraft.mark, text: event.currentTarget.value } })}
            onPointerDown={event => event.stopPropagation()} onBlur={finishText}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
                event.preventDefault();
                event.stopPropagation();
                if (event.key === 'Escape') setTextDraft(undefined);
                else finishText();
              }
            }} />}
        </div>
        </div>
      </div>
    </div>
    {doc && <div className="document-view-footer">
      <PdfZoomControls zoom={zoom} onZoom={setZoom} onFit={fitPage} />
      <PageControls page={page + 1} total={doc.numPages} onPage={number => changePage(number - 1)} />
    </div>}
  </div>;
}
