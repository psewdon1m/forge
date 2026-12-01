import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ClipboardPaste, Copy, ExternalLink, FileText, Paperclip, Pencil, Scissors, Trash2, X } from 'lucide-react';
import { imageFormat } from './data-links';
import { cellText, columnName } from './dataset-preview';
import { cellRange, cellsIn, containsCell, fillTarget, fillValues, type CellRange, type Point } from './dataset-selection';
import { SpaceCommandMenu } from './space-navigation';
import type { Command } from './project-chrome';
import type { AssetRef, DatasetAttachment, DatasetAttachmentSource, DatasetCellAddress, DatasetCellEdit, DatasetSheet, DatasetWorkbookEdit, ProjectPosition } from './project-api';

const maxColumns = 256;
const columnBatch = 16;
const rowHeader = 44;
const columnHeader = 28;
const cellPadding = 16;
const cellLine = 20;
const textLimit = 4096;
const cellFont = '13px "Space Grotesk Variable", "Segoe UI", sans-serif';
const datasetClipboard = 'FORGE-DATASET/1';
type CellClipboard = { projectId: string; values: (string | null)[][]; attachments: DatasetAttachment[] };
type CellGesture = { pointer: number; start: Point; x: number; y: number; moved: boolean; source?: CellRange };
type Dimensions = { axis: 'row' | 'column'; index: number; pixels: number };
type Props = {
  projectId: string; nodeId: string; sheetIndex: number; sheet: DatasetSheet; busy: boolean; readOnly: boolean; zoom: number;
  onZoom: (zoom: number) => void;
  selected: Point; onSelect: (point: Point) => void; onDirty: (dirty: boolean) => void;
  onSheetStep: (step: number) => void;
  onEdit: (edit: DatasetWorkbookEdit, done?: () => void) => void;
  onAttach?: (cell: DatasetCellAddress, source?: DatasetAttachmentSource) => void;
  onError: (message: string) => void;
};

function address(point: Point) {
  return columnName(point.column) + (point.row + 1);
}

function offsets(sizes: number[]) {
  const positions = [0];
  for (const size of sizes) positions.push(positions.at(-1)! + size);
  return positions;
}

function rowAt(positions: number[], offset: number) {
  let low = 0;
  let high = positions.length - 1;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (positions[middle] <= offset) low = middle;
    else high = middle;
  }
  return low;
}

function sheetLayout(sheet: DatasetSheet, rows: number) {
  const minWidth = Array<number>(maxColumns).fill(48);
  const minHeight = Array<number>(rows).fill(28);
  const context = document.createElement('canvas').getContext('2d');
  if (context) context.font = cellFont;
  const files = new Map<string, AssetRef[]>();
  const include = (row: number, column: number, text: string) => {
    const lines = text.split(/\r\n|[\r\n]/);
    for (const line of lines) {
      const printable = line.replaceAll('\t', '    ');
      minWidth[column] = Math.max(minWidth[column], Math.ceil(context?.measureText(printable).width ?? printable.length * 8) + cellPadding);
    }
    minHeight[row] = Math.max(minHeight[row], lines.length * cellLine + 8);
  };
  if (sheet.header) sheet.columns.forEach((column, index) => include(0, index, column.name));
  sheet.rows.forEach((record, row) => record.cells.forEach((text, column) => {
    if (text) include(row + Number(sheet.header), column, text);
  }));
  for (const { row, column, asset } of sheet.attachments ?? []) {
    const key = row + ':' + column;
    const items = files.get(key) ?? [];
    items.push(asset);
    files.set(key, items);
    include(row, column, asset.name + '     ');
    minWidth[column] = Math.max(minWidth[column], imageFormat(asset.format) ? 92 : 48);
  }
  for (const [key, assets] of files) {
    const [row, column] = key.split(':').map(Number);
    const text = cellText(sheet, row, column);
    const lineCount = text ? text.split(/\r\n|[\r\n]/).length : 0;
    const height = assets.reduce((sum, asset) => sum + (imageFormat(asset.format) ? 78 : 26), 0);
    minHeight[row] = Math.max(minHeight[row], 8 + lineCount * cellLine + height);
  }
  return { minWidth, minHeight, files };
}

function ResizeGrip({ label, size, minimum, scale, busy, resize, commit, cancel }: {
  label: string; size: number; minimum: number; scale: number; busy: boolean;
  resize: (pixels: number) => void; commit: (pixels: number) => void; cancel: () => void;
}) {
  const drag = useRef<{ start: number; size: number; last: number }>(undefined);
  const vertical = label.startsWith('Row');
  const position = (event: PointerEvent) => vertical ? event.clientY : event.clientX;
  return <span role="separator" aria-label={'Resize ' + label} aria-orientation={vertical ? 'horizontal' : 'vertical'}
    className={'dataset-grip ' + (vertical ? 'row-grip' : 'column-grip')} onDoubleClick={event => event.stopPropagation()}
    onPointerDown={event => {
      if (busy || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      drag.current = { start: position(event), size, last: size };
      event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={event => {
      if (!drag.current) return;
      const pixels = Math.max(minimum, Math.round(drag.current.size + (position(event) - drag.current.start) / scale));
      drag.current.last = pixels;
      resize(pixels);
    }} onPointerUp={event => {
      if (!drag.current) return;
      const { size, last } = drag.current;
      drag.current = undefined;
      event.currentTarget.releasePointerCapture(event.pointerId);
      if (last !== size) commit(last);
      else cancel();
    }} onLostPointerCapture={() => {
      if (!drag.current) return;
      drag.current = undefined;
      cancel();
    }} />;
}

let thumbnailQueue: Promise<unknown> = Promise.resolve();

function openAttachment(projectId: string, cell: DatasetCellAddress, asset: AssetRef, onError: Props['onError']) {
  void window.forge?.project.openDatasetAttachment({ projectId, cell, versionId: asset.versionId, format: asset.format })
    .then(reply => { if (!reply.ok) onError(reply.error.message); })
    .catch(() => onError('Could not open the attachment.'));
}

function Attachment({ asset, cell, projectId, busy, remove, onError }: {
  asset: AssetRef; cell: DatasetCellAddress; projectId: string; busy: boolean; remove: () => void; onError: (message: string) => void;
}) {
  const [thumb, setThumb] = useState<string>();
  const image = imageFormat(asset.format);
  const { nodeId, sheet, row, column } = cell;
  useEffect(() => {
    const api = window.forge?.project;
    if (!image || !api) return;
    let active = true;
    thumbnailQueue = thumbnailQueue.then(async () => {
      if (!active) return;
      const reply = await api.datasetAttachmentPreview({ projectId, cell: { nodeId, sheet, row, column }, versionId: asset.versionId });
      if (active && reply.ok && reply.value.kind === 'image') setThumb(reply.value.src);
    }).catch(() => {});
    return () => { active = false; };
  }, [asset.versionId, column, image, nodeId, projectId, row, sheet]);
  return <div className={'dataset-attachment' + (image ? ' image' : '')}>
    <button type="button" title={asset.name} aria-label={'Open ' + asset.name} tabIndex={-1} disabled={busy}
      onDoubleClick={event => event.stopPropagation()} onClick={event => {
        event.stopPropagation();
        openAttachment(projectId, cell, asset, onError);
      }}>
      {image && (thumb ? <img src={thumb} alt="" draggable={false} /> : <span className="dataset-image-placeholder"><FileText size={14} /></span>)}
      <span>{asset.name}</span>
    </button>
    <button type="button" className="dataset-remove-attachment" aria-label={'Remove ' + asset.name} title="Remove attachment"
      tabIndex={-1} disabled={busy} onDoubleClick={event => event.stopPropagation()}
      onClick={event => { event.stopPropagation(); remove(); }}>
      <X size={12} aria-hidden />
    </button>
  </div>;
}

function quoteTsv(raw: string) {
  return /[\t\r\n"]/.test(raw) ? '"' + raw.replaceAll('"', '""') + '"' : raw;
}

export function DatasetGrid({ projectId, nodeId, sheetIndex, sheet, busy, readOnly, zoom, selected, onZoom, onSelect, onDirty, onSheetStep, onEdit, onAttach, onError }: Props) {
  const usedRows = Math.max(1, sheet.rows.length + Number(sheet.header));
  const rows = readOnly ? Math.max(2001, usedRows) : 2001;
  const grid = useRef<HTMLDivElement>(null);
  const [fontReady, setFontReady] = useState(false);
  const [hover, setHover] = useState<Point>();
  const [anchor, setAnchor] = useState<Point>();
  const [disjoint, setDisjoint] = useState<Map<number, Point>>();
  const [columnCapacity, setColumnCapacity] = useState(32);
  const [fillPreview, setFillPreview] = useState<ReturnType<typeof fillTarget>>();
  const gesture = useRef<CellGesture>(undefined);
  const dragClick = useRef(false);
  const pendingReveal = useRef<Point>(undefined);
  const zoomAnchor = useRef<{ x: number; y: number; left: number; top: number }>(undefined);
  const [draft, setDraft] = useState<{ point: Point; value: string; original: string }>();
  const [drag, setDrag] = useState<Dimensions>();
  const [fileDrop, setFileDrop] = useState<{ point: Point; multiple: boolean }>();
  const [menu, setMenu] = useState<{ point: Point; screen: ProjectPosition }>();
  const [viewport, setViewport] = useState({ top: 0, left: 0, height: 560, width: 900 });
  const usedColumns = Math.max(1, sheet.columns.length);
  const lastResizedColumn = Math.max(0, ...Object.keys(sheet.widths ?? {}).map(Number));
  const columns = Math.min(maxColumns, Math.max(columnCapacity, usedColumns + columnBatch, lastResizedColumn + 1));
  useEffect(() => {
    let active = true;
    void document.fonts.ready.then(() => { if (active) setFontReady(true); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    onDirty(Boolean(draft && draft.value !== draft.original));
  }, [draft, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  function readViewport(element: HTMLDivElement) {
    setViewport({ top: element.scrollTop, left: element.scrollLeft, height: element.clientHeight, width: element.clientWidth });
  }
  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    const observer = new ResizeObserver(() => readViewport(element));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const layout = useMemo(() => sheetLayout(sheet, rows), [sheet, rows, fontReady]);
  const widths = layout.minWidth.slice(0, columns).map((minimum, index) => Math.max(minimum,
    drag?.axis === 'column' && drag.index === index ? drag.pixels : sheet.widths?.[index] ?? 116));
  const rowDrag = drag?.axis === 'row' ? drag : undefined;
  const heights = useMemo(() => layout.minHeight.map((minimum, index) => Math.max(minimum,
    rowDrag?.index === index ? rowDrag.pixels : sheet.heights?.[index] ?? 28)), [layout, rowDrag, sheet.heights]);
  const y = useMemo(() => offsets(heights), [heights]);
  const x = offsets(widths);
  const template = [rowHeader, ...widths].map(size => size + 'px').join(' ');
  function visibleRange(sizes: number[], start: number, length: number, active: number) {
    const begin = Math.max(0, rowAt(sizes, start / zoom) - 4);
    const end = Math.min(sizes.length - 1, rowAt(sizes, (start + length) / zoom) + 5);
    return [...new Set([...Array.from({ length: end - begin }, (_, index) => begin + index), active])].sort((a, b) => a - b);
  }
  const shown = visibleRange(y, viewport.top, viewport.height, selected.row);
  const shownColumns = visibleRange(x, viewport.left, viewport.width, Math.min(columns - 1, selected.column));
  const rectangle = cellRange(anchor ?? selected, selected);
  const sparseBounds = useMemo(() => {
    if (!disjoint?.size) return;
    const limits = { top: Infinity, bottom: -Infinity, left: Infinity, right: -Infinity };
    const rows = new Set<number>();
    const columns = new Set<number>();
    for (const { row, column } of disjoint.values()) {
      limits.top = Math.min(limits.top, row);
      limits.bottom = Math.max(limits.bottom, row);
      limits.left = Math.min(limits.left, column);
      limits.right = Math.max(limits.right, column);
      rows.add(row);
      columns.add(column);
    }
    return { limits, rows, columns };
  }, [disjoint]);
  const bounds = sparseBounds?.limits ?? rectangle;
  const keyOf = ({ row, column }: Point) => row * maxColumns + column;
  const isSelected = (point: Point) => point.row >= 0 && point.row < rows && point.column >= 0 && point.column < columns &&
    (disjoint ? disjoint.has(keyOf(point)) : containsCell(rectangle, point));
  const selectionCount = disjoint?.size ?? (bounds.bottom - bounds.top + 1) * (bounds.right - bounds.left + 1);
  const filesAt = ({ row, column }: Point) => layout.files.get(row + ':' + column) ?? [];
  const cellAddress = (point: Point) => ({ nodeId, sheet: sheetIndex, ...point });
  const closeMenu = useCallback((focus: boolean) => {
    setMenu(undefined);
    if (focus) grid.current?.focus({ preventScroll: true });
  }, []);

  function reveal(point: Point, focus: boolean) {
    const element = grid.current;
    if (!element) return;
    if (focus) element.focus({ preventScroll: true });
    const top = y[point.row] * zoom;
    const bottom = (y[point.row + 1] + columnHeader) * zoom;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (bottom > element.scrollTop + element.clientHeight) element.scrollTop = Math.min(top, bottom - element.clientHeight);
    if (point.column >= columns) {
      pendingReveal.current = point;
      setColumnCapacity(current => Math.min(maxColumns, Math.max(current, point.column + columnBatch)));
      return;
    }
    const left = x[point.column] * zoom;
    const right = (x[point.column + 1] + rowHeader) * zoom;
    if (left < element.scrollLeft) element.scrollLeft = left;
    else if (right > element.scrollLeft + element.clientWidth) element.scrollLeft = Math.min(left, right - element.clientWidth);
  }

  useLayoutEffect(() => {
    if (pendingReveal.current && pendingReveal.current.column < columns) {
      const point = pendingReveal.current;
      pendingReveal.current = undefined;
      reveal(point, false);
    }
  });

  function select(point: Point, extend = false, focus = true) {
    const next = { row: Math.max(0, Math.min(rows - 1, point.row)), column: Math.max(0, Math.min(maxColumns - 1, point.column)) };
    setDisjoint(undefined);
    setAnchor(extend ? anchor ?? selected : undefined);
    onSelect(next);
    reveal(next, focus);
  }

  function toggle(point: Point) {
    const next = new Map(disjoint ?? Array.from(cellsIn(rectangle), cell => [keyOf(cell), cell]));
    const key = keyOf(point);
    if (!next.delete(key)) next.set(key, point);
    const active = next.has(key) || !next.size ? point : next.values().next().value!;
    setDisjoint(next);
    setAnchor(undefined);
    onSelect(active);
    reveal(active, true);
  }

  function handleScroll(element: HTMLDivElement) {
    readViewport(element);
    if (element.scrollLeft > 0 && element.scrollLeft + element.clientWidth * 1.35 >= element.scrollWidth) {
      setColumnCapacity(current => Math.max(current, Math.min(maxColumns, columns + columnBatch)));
    }
  }

  const onWheel = useEffectEvent((event: WheelEvent, element: HTMLDivElement) => {
    if (event.altKey || event.metaKey || event.ctrlKey === event.shiftKey) return;
    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (!delta) return;
    const distance = delta * (event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? element.clientHeight : 1);
    event.preventDefault();
    if (event.shiftKey) {
      if (distance > 0 && element.scrollLeft + element.clientWidth + distance >= element.scrollWidth) {
        setColumnCapacity(current => Math.max(current, Math.min(maxColumns, columns + columnBatch)));
      }
      element.scrollLeft += distance;
      return;
    }
    const next = Math.max(.5, Math.min(2.5, zoom * Math.exp(-distance / 1000)));
    if (next === zoom) return;
    const area = element.getBoundingClientRect();
    const x = event.clientX - area.left;
    const y = event.clientY - area.top;
    zoomAnchor.current = { x, y, left: (element.scrollLeft + x) / zoom, top: (element.scrollTop + y) / zoom };
    onZoom(next);
  });

  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => onWheel(event, element);
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, []);

  useLayoutEffect(() => {
    const pivot = zoomAnchor.current;
    const element = grid.current;
    if (!pivot || !element) return;
    zoomAnchor.current = undefined;
    element.scrollLeft = pivot.left * zoom - pivot.x;
    element.scrollTop = pivot.top * zoom - pivot.y;
    readViewport(element);
  }, [zoom]);

  function startGesture(event: PointerEvent<HTMLDivElement>, point: Point) {
    dragClick.current = false;
    if (event.button !== 0 || draft || busy || event.shiftKey ||
      (event.target instanceof Element && event.target.closest('button, input, textarea'))) return;
    const control = event.ctrlKey || event.metaKey;
    if (control && (readOnly || disjoint || !isSelected(point))) return;
    gesture.current = { pointer: event.pointerId, start: point, x: event.clientX, y: event.clientY,
      moved: false, source: control ? rectangle : undefined };
  }

  function moveGesture(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointer) return;
    const element = event.currentTarget;
    if (!current.moved) {
      if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < 4) return;
      current.moved = true;
      dragClick.current = true;
      element.setPointerCapture(event.pointerId);
      element.focus({ preventScroll: true });
    }
    const area = element.getBoundingClientRect();
    const localX = event.clientX - area.left;
    const localY = event.clientY - area.top;
    if (localX > area.width - 18) element.scrollLeft += 30;
    else if (localX < rowHeader * zoom) element.scrollLeft -= 30;
    if (localY > area.height - 18) element.scrollTop += 30;
    else if (localY < columnHeader * zoom) element.scrollTop -= 30;
    const point = {
      row: rowAt(y, (element.scrollTop + Math.max(columnHeader * zoom, localY)) / zoom - columnHeader),
      column: rowAt(x, (element.scrollLeft + Math.max(rowHeader * zoom, localX)) / zoom - rowHeader),
    };
    if (current.source) setFillPreview(fillTarget(current.source, point));
    else {
      setDisjoint(undefined);
      setAnchor(current.start);
      onSelect(point);
    }
  }

  function finishGesture(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointer) return;
    gesture.current = undefined;
    setFillPreview(undefined);
    if (!current.source || !fillPreview || busy || readOnly) return;
    const { range } = fillPreview;
    const values = fillValues(current.source, fillPreview, point => cellText(sheet, point.row, point.column));
    onEdit({ kind: 'setCells', sheet: sheetIndex, row: range.top, column: range.left, values });
  }

  function openEditor(point: Point, initial?: string) {
    if (busy || readOnly) return;
    const original = cellText(sheet, point.row, point.column);
    select(point);
    setDraft({ point, original, value: initial ?? original });
  }

  function saveDraft(move?: Point) {
    if (!draft || busy || readOnly) return;
    const { point, value, original } = draft;
    const done = () => {
      setDraft(undefined);
      window.requestAnimationFrame(() => select(move ?? point));
    };
    if (value === original) done();
    else if (new TextEncoder().encode(value).length <= textLimit) {
      onEdit({ kind: 'setCells', sheet: sheetIndex, ...point, values: [[value]] }, done);
    } else onError('A cell can contain up to 4,096 UTF-8 bytes.');
  }

  function changeSize(axis: Dimensions['axis'], index: number, pixels: number) {
    if (readOnly) return;
    const minimum = (axis === 'row' ? layout.minHeight : layout.minWidth)[index];
    onEdit({ kind: 'resize', sheet: sheetIndex, axis, index, pixels: Math.max(minimum, pixels) }, () => setDrag(undefined));
    setDrag(undefined);
  }

  function emptySelection(clearAttachments: boolean) {
    if (readOnly) return;
    if (!disjoint) {
      const height = Math.min(bounds.bottom + 1, usedRows) - bounds.top;
      const width = Math.min(bounds.right + 1, usedColumns) - bounds.left;
      if (height > 0 && width > 0) {
        const values = Array.from({ length: height }, () => Array<string>(width).fill(''));
        onEdit({ kind: 'setCells', sheet: sheetIndex, row: bounds.top, column: bounds.left, values, clearAttachments });
      }
      return;
    }
    const cells = Array.from(disjoint.values(), point => ({ ...point, value: '', clearAttachment: clearAttachments }))
      .filter(point => cellText(sheet, point.row, point.column) !== '' || filesAt(point).length);
    if (cells.length) onEdit({ kind: 'patchCells', sheet: sheetIndex, cells });
  }

  function copyData() {
    const attachments: DatasetAttachment[] = [];
    let collisions = false;
    const values = Array.from({ length: bounds.bottom - bounds.top + 1 }, (_, y) =>
      Array.from({ length: bounds.right - bounds.left + 1 }, (_, x) => {
        const row = bounds.top + y;
        const column = bounds.left + x;
        if (!isSelected({ row, column })) return null;
        const [asset, extra] = filesAt({ row, column });
        if (extra) collisions = true;
        if (asset) attachments.push({ row: y, column: x, asset });
        return cellText(sheet, row, column);
      }));
    if (collisions) {
      onError('Remove extra attachments from older cells before copying them.');
      return;
    }
    if (attachments.length || selectionCount < values.length * values[0].length) {
      return datasetClipboard + '\n' + JSON.stringify({ projectId, values, attachments } satisfies CellClipboard);
    }
    if (values.length === 1 && values[0].length === 1 && !/[\r\n\t]/.test(values[0][0] ?? '')) return values[0][0] ?? '';
    return values.map(row => row.map(value => quoteTsv(value ?? '')).join('\t')).join('\r\n');
  }

  function copy(event: ClipboardEvent, cut: boolean) {
    if (draft || busy || cut && readOnly || !selectionCount) return;
    event.preventDefault();
    const text = copyData();
    if (text === undefined) return;
    event.clipboardData.setData('text/plain', text);
    if (cut) emptySelection(true);
  }

  async function copyFromMenu(cut: boolean) {
    const api = window.forge?.project;
    if (!api || !selectionCount) return;
    const text = copyData();
    if (text === undefined) return;
    try {
      const reply = await api.datasetClipboardWrite(projectId, text);
      if (!reply.ok) onError(reply.error.message);
      else if (cut) emptySelection(true);
    } catch { onError('Could not write to the clipboard.'); }
  }

  function pasteText(text: string, point: Point) {
    if (!/^FORGE-DATASET\/1\r?\n/.test(text)) {
      onEdit({ kind: 'paste', sheet: sheetIndex, ...point, text });
    } else {
      try {
        const data: CellClipboard = JSON.parse(text.slice(datasetClipboard.length));
        if (data.attachments.length && data.projectId !== projectId) {
          onError('Cell attachments can be pasted within the same project.');
          return;
        }
        const assets = new Map((onAttach ? data.attachments : []).map(item => [keyOf(item), item.asset]));
        const cells: DatasetCellEdit[] = [];
        data.values.forEach((row, y) => row.forEach((value, x) => {
          if (typeof value !== 'string') return;
          cells.push({ row: point.row + y, column: point.column + x, value, attachment: assets.get(keyOf({ row: y, column: x })) });
        }));
        if (cells.length) onEdit({ kind: 'patchCells', sheet: sheetIndex, cells });
      } catch { onError('The clipboard does not contain valid Dataset cells.'); }
    }
  }

  async function readClipboard(point: Point) {
    if (readOnly) return;
    try {
      const reply = await window.forge?.project.clipboardRead(projectId);
      if (!reply) return;
      if (!reply.ok) onError(reply.error.message);
      else if (reply.value?.kind === 'text') pasteText(reply.value.text, point);
      else if (reply.value) onAttach?.(cellAddress(point), reply.value);
    } catch { onError('Could not read the clipboard.'); }
  }

  function paste(event: ClipboardEvent) {
    if (draft || busy) return;
    event.preventDefault();
    event.stopPropagation();
    if (readOnly) return;
    const text = event.clipboardData.getData('text/plain');
    if (text && !event.clipboardData.types.includes('Files')) pasteText(text, selected);
    else void readClipboard(selected);
  }

  function showMenu(point: Point, screen: ProjectPosition) {
    if (busy || draft) return;
    if (!isSelected(point)) select(point);
    setMenu({ point, screen });
  }

  function menuCommands(point: Point): Command[] {
    const copy: Command = { label: 'Copy', icon: <Copy size={15} />, shortcut: 'Ctrl+C', run: () => void copyFromMenu(false) };
    if (readOnly) return [copy];
    const target = cellAddress(point);
    const attachments = filesAt(point);
    return [
      { label: 'Edit cell', icon: <Pencil size={15} />, shortcut: 'F2', disabled: selectionCount > 1, run: () => openEditor(point) },
      { label: 'Cut', icon: <Scissors size={15} />, shortcut: 'Ctrl+X', run: () => void copyFromMenu(true) },
      copy,
      { label: 'Paste', icon: <ClipboardPaste size={15} />, shortcut: 'Ctrl+V', run: () => void readClipboard(point) },
      { label: 'Clear cells', icon: <Trash2 size={15} />, shortcut: 'Delete', run: () => emptySelection(true) },
      ...(onAttach ? [{ label: attachments.length ? 'Replace attachment…' : 'Attach file…', icon: <Paperclip size={15} />,
        disabled: selectionCount > 1, run: () => onAttach(target) }] : []),
      ...(selectionCount > 1 ? [] : attachments).flatMap(asset => [
        { label: 'Open ' + asset.name, icon: <ExternalLink size={15} />, run: () => openAttachment(projectId, target, asset, onError) },
        { label: 'Remove ' + asset.name, icon: <X size={15} />, run: () => onEdit({ kind: 'removeAttachment', sheet: sheetIndex, ...point, versionId: asset.versionId }) },
      ]),
    ];
  }

  function trackFileDrop(event: DragEvent<HTMLDivElement>, point: Point) {
    if (!onAttach || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    const multiple = Array.from(event.dataTransfer.items).filter(item => item.kind === 'file').length > 1;
    event.dataTransfer.dropEffect = multiple || busy || readOnly || draft ? 'none' : 'copy';
    if (busy || readOnly || draft) return;
    setFileDrop(current => current?.point.row === point.row && current.point.column === point.column &&
      current.multiple === multiple ? current : { point, multiple });
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
    const control = event.ctrlKey || event.metaKey;
    const arrows: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const direction = arrows[event.key];
    let next: Point | undefined;
    if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) {
      const cell = document.getElementById(`dataset-${nodeId}-${address(selected)}`);
      const area = cell?.getBoundingClientRect();
      if (area) showMenu(selected, { x: area.left, y: area.bottom });
    } else if (direction) {
      const [row, column] = direction;
      if (event.altKey) {
        if (!busy) changeSize(row ? 'row' : 'column', row ? selected.row : selected.column,
          (row ? heights[selected.row] + row * 8 : widths[selected.column] + column * 8));
      } else {
        next = {
          row: control && row ? (row < 0 ? 0 : Math.max(usedRows - 1, selected.row)) : selected.row + row,
          column: control && column ? (column < 0 ? 0 : Math.max(usedColumns - 1, selected.column)) : selected.column + column,
        };
      }
    } else if (event.key === 'Home' || event.key === 'End') {
      const end = event.key === 'End';
      next = { row: control ? (end ? usedRows - 1 : 0) : selected.row, column: end ? usedColumns - 1 : 0 };
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      const direction = event.key === 'PageUp' ? -1 : 1;
      if (control) onSheetStep(direction);
      else next = { ...selected, row: rowAt(y, y[selected.row] + direction * (viewport.height - columnHeader)) };
    } else if (event.key === 'Tab') {
      if (event.shiftKey && selected.row === 0 && selected.column === 0 ||
          !event.shiftKey && selected.row === rows - 1 && selected.column === maxColumns - 1) return;
      const index = selected.row * maxColumns + selected.column + (event.shiftKey ? -1 : 1);
      next = { row: Math.floor(index / maxColumns), column: index % maxColumns };
    } else if (control && event.key.toLowerCase() === 'a') {
      setAnchor({ row: 0, column: 0 });
      setDisjoint(undefined);
      onSelect({ row: usedRows - 1, column: usedColumns - 1 });
    } else if (event.key === 'Backspace' || event.key === 'Delete') {
      if (!busy) emptySelection(true);
    } else if (event.key === 'F2' || event.key === 'Enter') {
      openEditor(selected);
    } else if (!control && !event.altKey && event.key.length === 1) {
      openEditor(selected, event.key);
    } else return;
    event.preventDefault();
    event.stopPropagation();
    if (next) select(next, event.shiftKey && event.key !== 'Tab');
  }

  function grip(axis: Dimensions['axis'], index: number, size: number, minimum: number) {
    return <ResizeGrip label={axis === 'row' ? 'Row ' + (index + 1) : 'Column ' + columnName(index)}
      size={size} minimum={minimum} scale={zoom} busy={busy || readOnly} resize={pixels => setDrag({ axis, index, pixels })}
      commit={pixels => changeSize(axis, index, pixels)} cancel={() => setDrag(undefined)} />;
  }

  return <div className="dataset-grid-pane">
    <div className="dataset-address-bar">
      <output aria-label="Selected cell">{disjoint ? selectionCount + ' cells' :
        anchor ? address({ row: bounds.top, column: bounds.left }) + ':' + address({ row: bounds.bottom, column: bounds.right }) : address(selected)}</output>
      {zoom !== 1 && <span aria-label="Table zoom">{Math.round(zoom * 100)}%</span>}
      {hover && (hover.row !== selected.row || hover.column !== selected.column) &&
        <span className="dataset-hover-address" aria-label="Hovered cell">{address(hover)}</span>}
      {fileDrop && <span className="dataset-drop-label" role="status">
        {fileDrop.multiple ? 'Drop one file' : (filesAt(fileDrop.point).length ? 'Replace attachment in ' : 'Attach to ') + address(fileDrop.point)}
      </span>}
    </div>
    <div className="dataset-grid-scroll" ref={grid} role="grid" aria-label="Dataset cells" aria-readonly={readOnly || undefined} tabIndex={0}
      aria-activedescendant={`dataset-${nodeId}-${address(selected)}`} aria-colcount={columns + 1} aria-rowcount={rows + 1}
      onScroll={event => handleScroll(event.currentTarget)} onKeyDown={keyboard}
      onPaste={paste} onCopy={event => copy(event, false)} onCut={event => copy(event, true)}
      onPointerMove={moveGesture} onPointerUp={finishGesture}
      onLostPointerCapture={() => { gesture.current = undefined; setFillPreview(undefined); }}
      onMouseLeave={() => setHover(undefined)}>
      <div className="dataset-grid-content" style={{ width: x.at(-1)! + rowHeader, height: y.at(-1)! + columnHeader, zoom }}>
        <div className="dataset-grid-head" role="row" aria-rowindex={1} style={{ gridTemplateColumns: template }}>
          <div className="dataset-grid-corner" aria-hidden />
          {shownColumns.map(index => <div role="columnheader" key={index} className="dataset-grid-header"
            style={{ gridColumn: index + 2 }} aria-colindex={index + 2}
            data-selected={(disjoint ? sparseBounds?.columns.has(index) : index >= bounds.left && index <= bounds.right) || undefined}
            data-hovered={hover?.column === index || undefined}>{columnName(index)}
            {grip('column', index, widths[index], layout.minWidth[index])}
          </div>)}
        </div>
        {shown.map(row => <div role="row" aria-rowindex={row + 2} className="dataset-grid-row" key={row}
          style={{ gridTemplateColumns: template, top: y[row] + columnHeader, height: heights[row] }}>
          <div role="rowheader" className="dataset-grid-header dataset-row-head"
            data-selected={(disjoint ? sparseBounds?.rows.has(row) : row >= bounds.top && row <= bounds.bottom) || undefined}
            data-hovered={hover?.row === row || undefined}>{row + 1}{grip('row', row, heights[row], layout.minHeight[row])}</div>
          {shownColumns.map(column => {
            const point = { row, column };
            const inRange = isSelected(point);
            const edges = inRange ? [
              !isSelected({ row: row - 1, column }) && 'top',
              !isSelected({ row, column: column + 1 }) && 'right',
              !isSelected({ row: row + 1, column }) && 'bottom',
              !isSelected({ row, column: column - 1 }) && 'left',
            ].filter(Boolean).join(' ') : undefined;
            const isHover = hover?.row === row && hover.column === column;
            const editing = draft?.point.row === row && draft.point.column === column;
            const text = cellText(sheet, row, column);
            const cell = { nodeId, sheet: sheetIndex, row, column };
            return <div role="gridcell" key={column} id={`dataset-${nodeId}-${address(point)}`} aria-label={address(point)}
              aria-selected={inRange} aria-colindex={column + 2} className="dataset-grid-cell" style={{ gridColumn: column + 2 }}
              data-selection-edge={edges || undefined}
              data-axis={selectionCount > 0 && (selected.row === row || selected.column === column) || undefined}
              data-fill={fillPreview && containsCell(fillPreview.range, point) || undefined}
              data-hovered={isHover ? 'cell' : hover && (hover.row === row || hover.column === column) ? 'axis' : undefined}
              data-forge-file-drop={draft || busy || readOnly ? undefined : nodeId}
              data-forge-dataset-sheet={onAttach ? sheetIndex : undefined} data-forge-dataset-row={row} data-forge-dataset-column={column}
              data-file-drop={fileDrop?.point.row === row && fileDrop.point.column === column ? (fileDrop.multiple ? 'blocked' : 'ready') : undefined}
              onDragOver={event => trackFileDrop(event, point)}
              onDragLeave={event => {
                if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                  setFileDrop(current => current?.point.row === row && current.point.column === column ? undefined : current);
                }
              }}
              onDrop={event => {
                if (!event.dataTransfer.types.includes('Files')) return;
                setFileDrop(undefined);
                if (!draft && !busy && !readOnly && event.dataTransfer.files.length === 1) select(point);
              }}
              onContextMenu={event => {
                if (editing) return;
                event.preventDefault();
                event.stopPropagation();
                showMenu(point, { x: event.clientX, y: event.clientY });
              }}
              onPointerDown={event => startGesture(event, point)}
              onMouseEnter={() => setHover(point)} onClick={event => {
                if (dragClick.current) return;
                if (!draft && (event.ctrlKey || event.metaKey)) toggle(point);
                else if (!draft) select(point, event.shiftKey);
                else if (!editing) saveDraft(point);
              }}
              onDoubleClick={() => { if (!draft) openEditor(point); }}>
              {editing ? <form className="dataset-cell-edit" onSubmit={event => { event.preventDefault(); saveDraft(); }}>
                <textarea aria-label={'Edit ' + address(point)} autoFocus value={draft.value} readOnly={busy}
                  onFocus={event => { event.currentTarget.selectionStart = event.currentTarget.value.length; }}
                  onChange={event => setDraft({ ...draft, value: event.currentTarget.value })}
                  onClick={event => event.stopPropagation()} onKeyDown={event => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      setDraft(undefined);
                      window.requestAnimationFrame(() => select(point));
                    } else if (event.key === 'Tab' || event.key === 'Enter' && !event.altKey) {
                      event.preventDefault();
                      event.stopPropagation();
                      const move = event.key === 'Tab' ? { row, column: column + (event.shiftKey ? -1 : 1) } :
                        { row: row + (event.shiftKey ? -1 : 1), column };
                      saveDraft(move);
                    } else if (event.key === 'Enter' && event.altKey) {
                      event.preventDefault();
                      const area = event.currentTarget;
                      const start = area.selectionStart;
                      setDraft({ ...draft, value: area.value.slice(0, start) + '\n' + area.value.slice(area.selectionEnd) });
                      window.requestAnimationFrame(() => area.setSelectionRange(start + 1, start + 1));
                    }
                  }} />
                <button type="submit" className="dataset-cell-commit" data-project-save tabIndex={-1} aria-label="Save cell" disabled={busy} />
              </form> : <>
                {text && <span className="dataset-cell-text">{text}</span>}
                {layout.files.get(row + ':' + column)?.map(asset => <Attachment key={asset.versionId} asset={asset} cell={cell}
                  projectId={projectId} busy={busy} onError={onError} remove={() => onEdit({
                    kind: 'removeAttachment', sheet: sheetIndex, row, column, versionId: asset.versionId,
                  })} />)}
              </>}
            </div>;
          })}
        </div>)}
      </div>
    </div>
    {menu && createPortal(<div className="directory-menu-layer">
      <SpaceCommandMenu title={'Cell ' + address(menu.point)} screen={menu.screen} commands={menuCommands(menu.point)} onClose={closeMenu}
        onSelect={command => { closeMenu(true); command.run?.(); }} />
    </div>, document.body)}
  </div>;
}
