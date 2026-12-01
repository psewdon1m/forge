import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { columnName } from './dataset-preview';
import type { AssetSelection, ViewerTablePage } from './project-api';

type Selection = { sheet: number; row: number; column: number };

function RangeControls({ name, start, span, total, onMove }: {
  name: 'Rows' | 'Columns'; start: number; span: number; total: number; onMove: (offset: number) => void;
}) {
  const lastPage = Math.ceil(total / span);
  if (lastPage <= 1) return null;
  const page = Math.floor(start / span) + 1;
  const move = (next: number) => {
    if (Number.isInteger(next) && next >= 1 && next <= lastPage && next !== page) onMove((next - 1) * span);
  };
  return <div className="file-table-page-controls" role="group" aria-label={name}>
    <button type="button" aria-label={'Previous ' + name.toLowerCase()} disabled={page === 1} onClick={() => move(page - 1)}><ChevronLeft size={15} /></button>
    <label>{name} <input type="number" aria-label={name + ' page'} min={1} max={lastPage} key={page}
      defaultValue={page} onBlur={event => { event.currentTarget.value = String(page); }}
      onKeyDown={event => { if (event.key === 'Enter') move(event.currentTarget.valueAsNumber); }} /></label>
    <span>/ {lastPage}</span>
    <button type="button" aria-label={'Next ' + name.toLowerCase()} disabled={page === lastPage} onClick={() => move(page + 1)}><ChevronRight size={15} /></button>
  </div>;
}

export default function TableViewer({ projectId, nodeId, versionId }: AssetSelection) {
  const [selection, select] = useState<Selection>({ sheet: 0, row: 0, column: 0 });
  const [loaded, setLoaded] = useState<{ selection: Selection; page: ViewerTablePage }>();
  const [error, setError] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const api = window.forge?.project;
    if (!api) return;
    let active = true;
    setError('');
    void api.viewerTable({ projectId, nodeId, versionId, ...selection }).then(reply => {
      if (!active) return;
      if (reply.ok) {
        scroll.current?.scrollTo(0, 0);
        setLoaded({ selection, page: reply.value });
      } else setError(reply.error.message);
    }).catch(() => { if (active) setError('Could not read this table.'); });
    return () => { active = false; };
  }, [projectId, nodeId, versionId, selection]);

  const current = loaded?.selection === selection ? loaded.page : undefined;
  const navigation = (loaded?.selection.sheet === selection.sheet ? loaded.page : undefined);
  return <section className="file-table-viewer" aria-label="Table viewer">
    {loaded && <div className="file-table-toolbar">
      {loaded.page.sheets.length > 0 && <label>Sheet <select aria-label="Sheet" value={selection.sheet}
        onChange={event => select({ sheet: Number(event.currentTarget.value), row: 0, column: 0 })}>
        {loaded.page.sheets.map((name, index) => <option key={index} value={index}>{name}</option>)}
      </select></label>}
      {navigation && <>
        <RangeControls name="Rows" start={selection.row} span={navigation.pageRows} total={navigation.rowCount}
          onMove={row => select({ ...selection, row })} />
        <RangeControls name="Columns" start={selection.column} span={navigation.pageColumns} total={navigation.columnCount}
          onMove={column => select({ ...selection, column })} />
      </>}
    </div>}
    <div className="file-table-scroll" ref={scroll} tabIndex={0} aria-label="Table data">
      {error ? <p role="alert">{error}</p> : !current ? <p role="status">Opening table…</p> :
        !current.rowCount ? <p role="status">This sheet is empty.</p> :
        <table aria-label={current.sheets[selection.sheet] ?? 'Table contents'}>
          <thead><tr><th aria-label="Row number" scope="col" />{current.rows[0]?.map((_, index) =>
            <th key={index} scope="col">{columnName(selection.column + index)}</th>)}</tr></thead>
          <tbody>{current.rows.map((row, index) => <tr key={index}>
            <th scope="row">{selection.row + index + 1}</th>
            {row.map((value, col) => <td key={col}>{value}</td>)}
          </tr>)}</tbody>
        </table>}
    </div>
  </section>;
}
