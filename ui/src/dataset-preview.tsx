import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '@xyflow/react';
import { useDatasetActiveSheet } from './dataset-active-sheet';
import type { DatasetSheet, DatasetWorkbook } from './project-api';

export function datasetFromPayload(payload: string): DatasetWorkbook {
  const stored = JSON.parse(payload) as { columns?: DatasetSheet['columns']; rows?: DatasetSheet['rows']; workbook?: DatasetWorkbook };
  if (stored.workbook) return stored.workbook;
  const columns = stored.columns ?? [];
  return { title: 'Untitled', sheets: [{ name: 'Sheet 1', header: Boolean(columns.length), columns, rows: stored.rows ?? [] }] };
}

export function columnName(index: number): string {
  let label = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    label = String.fromCharCode(65 + (value - 1) % 26) + label;
  }
  return label;
}

export function cellText(sheet: DatasetSheet, row: number, column: number): string {
  if (sheet.header && row === 0) return sheet.columns[column]?.name ?? '';
  return sheet.rows[row - Number(sheet.header)]?.cells[column] ?? '';
}

function previewCells(sheet?: DatasetSheet) {
  let rows = 0;
  let columns = 0;
  const cells = new Map<number, { row: number; column: number; text: string }>();
  function include(row: number, column: number, text: string) {
    if (!text) return;
    rows = Math.max(rows, row + 1);
    columns = Math.max(columns, column + 1);
    const key = row * 256 + column;
    if (!cells.has(key)) cells.set(key, { row, column, text: text.split(/[\r\n]/, 1)[0] });
  }
  if (sheet?.header) sheet.columns.forEach((column, index) => include(0, index, column.name));
  sheet?.rows.forEach((record, row) => record.cells.forEach((text, column) => include(row + Number(sheet.header), column, text)));
  for (const { row, column, asset } of sheet?.attachments ?? []) include(row, column, asset.name);
  return { rows: rows || 2, columns: columns || 4, cells };
}

const width = 640;
const height = 320;

function shortened(text: string, available: number, fontSize: number) {
  const characters = Array.from(text);
  const count = Math.floor(available / (fontSize * .64));
  return count >= characters.length ? text : count > 1 ? characters.slice(0, count - 1).join('') + '…' : '';
}

export function DatasetPreview({ projectId, nodeId, workbook, editableSheetCount, nearby }: {
  projectId: string; nodeId: string; workbook: DatasetWorkbook; editableSheetCount: number; nearby: boolean;
}) {
  const preview = useRef<SVGSVGElement>(null);
  const [displayWidth, setDisplayWidth] = useState(206);
  const previousZoom = useRef(1);
  const zoom = useStore(state => nearby ? Math.round(state.transform[2] * 10) / 10 : previousZoom.current);
  useEffect(() => { previousZoom.current = zoom; }, [zoom]);
  const { sheet } = useDatasetActiveSheet(projectId, nodeId, workbook, editableSheetCount);
  const { rows, columns, cells } = useMemo(() => previewCells(sheet), [sheet]);
  const scale = displayWidth * zoom / width;
  useEffect(() => {
    const element = preview.current;
    if (!element) return;
    const observer = new ResizeObserver(entries => {
      if (entries[0].contentRect.width > 0) setDisplayWidth(entries[0].contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const x = 7;
  const y = 7;
  const titleHeight = workbook.sheets.length > 1 ? 18 : 0;
  const top = y + titleHeight;
  const w = width - 14;
  const h = height - 14 - titleHeight;
  const cellWidth = w / (columns + .5);
  const cellHeight = h / (rows + 1);
  const gutter = cellWidth * .5;
  const rowStep = Math.max(1, Math.ceil(1 / Math.max(.0001, cellHeight * scale)));
  const colStep = Math.max(1, Math.ceil(1 / Math.max(.0001, cellWidth * scale)));
  let grid = '';
  for (let row = 1; row <= rows; row += rowStep) grid += `M${x} ${top + row * cellHeight}h${w}`;
  for (let column = 0; column < columns; column += colStep) grid += `M${x + gutter + column * cellWidth} ${top}v${h}`;
  const fontSize = Math.min(14, cellHeight * .64, cellWidth * .85);
  const textVisible = fontSize * scale >= 3.5 && cellHeight * scale >= 6 && cellWidth * scale >= 8;
  const labelOffset = Math.min(4, cellWidth * .12);
  return <svg ref={preview} className="dataset-card-preview" viewBox={'0 0 ' + width + ' ' + height}
    role="img" aria-label={workbook.title + ' table preview'}>
    {sheet ? <g data-preview-sheet={sheet.name} data-rows={rows} data-columns={columns}>
      {titleHeight > 0 && 12 * scale >= 5 && <text x={x} y={y + 7} fontSize={12} dominantBaseline="central">
        {shortened(sheet.name, w, 12)}
      </text>}
      <path fill="#f0f0ed" d={`M${x} ${top}h${w}v${cellHeight}H${x}zM${x} ${top + cellHeight}h${gutter}v${h - cellHeight}H${x}z`} />
      <rect x={x} y={top} width={w} height={h} fill="none" stroke="#a4a4a0" strokeWidth=".65" vectorEffect="non-scaling-stroke" />
      <path d={grid} fill="none" stroke="#a4a4a0" strokeWidth=".6" vectorEffect="non-scaling-stroke" />
      {textVisible && <g fontSize={fontSize} dominantBaseline="central" fill="#252523">
        {Array.from({ length: columns }, (_, column) => <text key={'c' + column} x={x + gutter + column * cellWidth + labelOffset}
          y={top + cellHeight / 2}>{columnName(column)}</text>)}
        {Array.from({ length: rows }, (_, row) => <text key={'r' + row} x={x + labelOffset}
          y={top + (row + 1.5) * cellHeight}>{shortened(String(row + 1), gutter - labelOffset, fontSize)}</text>)}
        {Array.from(cells, ([key, { row, column, text }]) => <text key={key} x={x + gutter + column * cellWidth + labelOffset}
          y={top + (row + 1.5) * cellHeight}>{shortened(text, cellWidth - labelOffset * 2, fontSize)}</text>)}
      </g>}
    </g> : <text x={width / 2} y={height / 2} textAnchor="middle" fontSize={34} fill="#555">No worksheets</text>}
  </svg>;
}
