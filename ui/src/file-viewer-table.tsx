import { Fragment, useEffect, useRef, useState } from 'react';
import { columnName } from './dataset-preview';
import { ProjectDialog } from './project-chrome';
import type { AssetSelection, ViewerTablePage } from './project-api';

const rowHeight = 32;
const columnWidth = 220;
const gutterWidth = 54;
const headerHeight = 26;
const maxScrollExtent = 16_000_000;
const maxCachedTiles = 28;
const maxCachedBytes = 24 * 1024 * 1024;

type Point = { row: number; column: number };
type Tile = { page: ViewerTablePage; bytes: number } | { error: string; bytes: 0 };
type Dimensions = Pick<ViewerTablePage, 'rowCount' | 'columnCount' | 'pageRows' | 'pageColumns'>;
const tileKey = ({ row, column }: Point) => row + ':' + column;
const indices = (start: number, end: number) => Array.from({ length: Math.max(0, end - start) }, (_, offset) => start + offset);

function coveringTiles(start: number, end: number, size: number) {
  if (end <= start) return [];
  return indices(Math.floor(start / size), Math.ceil(end / size)).map(index => index * size);
}

function logicalScroll(offset: number, available: number, extent: number) {
  if (extent <= maxScrollExtent) return offset;
  return offset * Math.max(0, extent - available) / Math.max(1, maxScrollExtent - available);
}

export default function TableViewer({ projectId, nodeId, versionId }: AssetSelection) {
  const [sheet, setSheet] = useState(0);
  const [sheets, setSheets] = useState<string[]>([]);
  return <section className="file-table-viewer" aria-label="Table viewer">
    {sheets.length > 0 && <div className="file-table-toolbar">
      <label>Sheet <select aria-label="Sheet" value={sheet} onChange={event => setSheet(Number(event.currentTarget.value))}>
        {sheets.map((name, index) => <option key={index} value={index}>{name}</option>)}
      </select></label>
    </div>}
    <SheetCanvas key={sheet} projectId={projectId} nodeId={nodeId} versionId={versionId}
      sheet={sheet} name={sheets[sheet]} onSheets={setSheets} />
  </section>;
}

function SheetCanvas({ projectId, nodeId, versionId, sheet, name, onSheets }: AssetSelection & {
  sheet: number; name?: string; onSheets: (names: string[]) => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const active = useRef(false);
  const reading = useRef(false);
  const [viewport, setViewport] = useState({ top: 0, left: 0, height: 0, width: 0 });
  const [dimensions, setDimensions] = useState<Dimensions>();
  const [cache, setCache] = useState(new Map<string, Tile>());
  const [openCell, setOpenCell] = useState<{ address: string; value: string }>();
  function measure(element: HTMLDivElement) {
    setViewport({ top: element.scrollTop, left: element.scrollLeft, height: element.clientHeight, width: element.clientWidth });
  }
  useEffect(() => {
    const element = scroll.current;
    if (!element) return;
    active.current = true;
    const observer = new ResizeObserver(() => measure(element));
    observer.observe(element);
    measure(element);
    return () => { active.current = false; observer.disconnect(); };
  }, []);

  const { rowCount = 0, columnCount = 0, pageRows = 1, pageColumns = 1 } = dimensions ?? {};
  const width = gutterWidth + columnCount * columnWidth;
  const height = headerHeight + rowCount * rowHeight;
  const top = logicalScroll(viewport.top, viewport.height, height);
  const left = logicalScroll(viewport.left, viewport.width, width);
  const firstRow = Math.max(0, Math.floor(top / rowHeight) - 6);
  const lastRow = Math.min(rowCount, Math.ceil((top + viewport.height) / rowHeight) + 7);
  const firstColumn = Math.max(0, Math.floor(left / columnWidth) - 2, Math.ceil((left - viewport.left) / columnWidth));
  const lastColumn = Math.min(columnCount, Math.ceil((left + viewport.width) / columnWidth) + 2);
  const rows = indices(firstRow, lastRow);
  const columns = indices(firstColumn, lastColumn);
  const wanted = dimensions
    ? coveringTiles(firstRow, lastRow, pageRows).flatMap(row =>
      coveringTiles(firstColumn, lastColumn, pageColumns).map(column => ({ row, column })))
    : [{ row: 0, column: 0 }];
  const needed = wanted.find(point => !cache.has(tileKey(point)));
  const currentError = wanted.map(point => cache.get(tileKey(point))).find(tile => tile && 'error' in tile);
  useEffect(() => {
    const api = window.forge?.project;
    if (!api || reading.current || !needed) return;
    reading.current = true;
    const key = tileKey(needed);
    void api.viewerTable({ projectId, nodeId, versionId, sheet, ...needed }).then(reply => {
      if (!reply.ok) return { error: reply.error.message, bytes: 0 } as const;
      const page = reply.value;
      if (!dimensions && active.current) {
        onSheets(page.sheets);
        setDimensions({ rowCount: page.rowCount, columnCount: page.columnCount,
          pageRows: page.pageRows, pageColumns: page.pageColumns });
      }
      const bytes = page.rows.reduce((sum, row) => sum + row.reduce((size, value) => size + value.length * 2 + 16, 0), 0);
      return { page, bytes };
    }).catch(() => ({ error: 'Could not read this part of the table.', bytes: 0 }) as const).then(tile => {
      reading.current = false;
      if (!active.current) return;
      setCache(previous => {
        const next = new Map(previous).set(key, tile);
        const keep = new Set(wanted.map(tileKey));
        let bytes = Array.from(next.values()).reduce((sum, item) => sum + item.bytes, 0);
        for (const [cachedKey, item] of next) {
          if (next.size <= maxCachedTiles && bytes <= maxCachedBytes) break;
          if (keep.has(cachedKey)) continue;
          next.delete(cachedKey);
          bytes -= item.bytes;
        }
        return next;
      });
    });
  }, [projectId, nodeId, versionId, sheet, dimensions, needed, onSheets, wanted]);

  const spacer = Math.max(0, firstColumn * columnWidth + viewport.left - left);
  const rowStyle = { gridTemplateColumns: [gutterWidth, spacer, ...columns.map(() => columnWidth)].map(pixels => pixels + 'px').join(' ') };
  const contents = (row: number, column: number) => {
    const start = { row: row - row % pageRows, column: column - column % pageColumns };
    const tile = cache.get(tileKey(start));
    return tile && 'page' in tile ? tile.page.rows[row - start.row]?.[column - start.column] ?? '' : '';
  };
  return <Fragment>
    {currentError && 'error' in currentError && <div className="file-table-error" role="alert">
      <span>{currentError.error}</span>
      <button type="button" onClick={() => setCache(previous => new Map([...previous].filter(([, tile]) => 'page' in tile)))}>Retry</button>
    </div>}
    <div className="file-table-scroll" ref={scroll} onScroll={event => measure(event.currentTarget)} tabIndex={0} aria-label="Table data">
      {!dimensions ? !currentError && <p role="status">Opening table…</p> : !rowCount ? <p role="status">This sheet is empty.</p> :
        <div className="file-table-grid" role="table" aria-label={name ?? 'Table contents'} aria-rowcount={rowCount + 1}
          aria-colcount={columnCount + 1} style={{ width: Math.min(maxScrollExtent, width) }}>
          <div className="file-table-row file-table-heading" role="row" aria-rowindex={1} style={{ ...rowStyle, height: headerHeight }}>
            <div role="columnheader" aria-label="Row number" aria-colindex={1} />
            <span aria-hidden="true" />
            {columns.map(column => <div key={column} role="columnheader" aria-colindex={column + 2}>{columnName(column)}</div>)}
          </div>
          <div className="file-table-body" role="rowgroup" style={{ height: Math.min(maxScrollExtent, height) - headerHeight }}>
            {rows.map(row => <div className="file-table-row" role="row" aria-rowindex={row + 2} key={row}
              style={{ ...rowStyle, height: rowHeight, top: row * rowHeight + viewport.top - top }}>
              <div role="rowheader" aria-colindex={1}>{row + 1}</div>
              <span aria-hidden="true" />
              {columns.map(column => {
                const value = contents(row, column);
                return <div key={column} role="cell" aria-colindex={column + 2} title={value || undefined}
                  onDoubleClick={() => { if (value) setOpenCell({ address: columnName(column) + (row + 1), value }); }}>
                  {value}
                </div>;
              })}
            </div>)}
          </div>
        </div>}
    </div>
    {openCell && <div onKeyDown={event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpenCell(undefined);
    }}>
      <ProjectDialog title={openCell.address} onClose={() => setOpenCell(undefined)}>
        <pre className="file-table-cell-value">{openCell.value}</pre>
        <div className="dialog-actions"><button type="button" onClick={() => setOpenCell(undefined)}>Close</button></div>
      </ProjectDialog>
    </div>}
  </Fragment>;
}
