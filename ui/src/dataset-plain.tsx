import { useEffect, useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, Plus, X } from 'lucide-react';
import { DatasetGrid } from './dataset-grid';
import { useDatasetActiveSheet } from './dataset-active-sheet';
import { ProjectDialog } from './project-chrome';
import type {
  DatasetAttachmentSource, DatasetCellAddress, DatasetDelimiter, DatasetFile, DatasetKind, DatasetOptions, DatasetPreview,
  DatasetTextFile, DatasetWorkbook, DatasetWorkbookEdit,
} from './project-api';

const kinds: { id: DatasetKind; label: string }[] = [
  { id: 'string', label: 'String' }, { id: 'number', label: 'Number' },
  { id: 'boolean', label: 'Boolean' }, { id: 'date', label: 'Date' },
];
type Save = (edit: DatasetWorkbookEdit, done?: () => void) => void;

function DatasetImport({ projectId, file, replacing, busy, onSave, onCancel }: {
  projectId: string; file: DatasetTextFile; replacing: boolean; busy: boolean; onSave: Save; onCancel: () => void;
}) {
  const [options, setOptions] = useState<DatasetOptions>({ delimiter: file.delimiter, header: true, types: [] });
  const [result, setResult] = useState<{ options: DatasetOptions; preview?: DatasetPreview; error?: string }>();
  const api = window.forge?.project;

  useEffect(() => {
    if (!api) return;
    let active = true;
    api.datasetPreview({ projectId, text: file.text, options }).then(reply => {
      if (active) setResult(reply.ok ? { options, preview: reply.value } : { options, error: reply.error.message });
    }).catch(() => {
      if (active) setResult({ options, error: 'Could not preview this table.' });
    });
    return () => { active = false; };
  }, [api, file, options, projectId]);

  const current = result?.options === options;
  const preview = result?.preview;
  const allowed = Boolean(current && preview && preview.issueCount === 0 && preview.columns.length > 0);
  return <section className="dataset-import" aria-label="Dataset import preview" aria-busy={!current}>
    <h3>{file.name}</h3>
    <div className="file-actions dataset-controls">
      <label>Delimiter <select value={options.delimiter} disabled={busy} onChange={event =>
        setOptions({ ...options, delimiter: event.target.value as DatasetDelimiter, types: [] })}>
        <option value="comma">Comma (CSV)</option><option value="tab">Tab (TSV)</option>
      </select></label>
      <label><input type="checkbox" checked={options.header} disabled={busy} onChange={event =>
        setOptions({ ...options, header: event.target.checked, types: [] })} /> First row contains headers</label>
    </div>
    {!current && <p role="status">Checking table…</p>}
    {current && result?.error && <p role="alert">{result.error}</p>}
    {current && preview && <>
      <p>{preview.total} data rows{preview.rows.length < preview.total && ' · First ' + preview.rows.length + ' shown'}</p>
      {preview.columns.length > 0 && <div className="dataset-scroll" tabIndex={0} aria-label="Preview columns and values">
        <table className="dataset-table">
          <thead><tr><th scope="col">Source row</th>{preview.columns.map((column, index) =>
            <th scope="col" key={index}>{column.name}
              <label className="dataset-kind"><select value={column.kind} disabled={busy}
                aria-label={'Type for column ' + (index + 1) + ' ' + column.name}
                onChange={event => {
                  const kind = event.target.value as DatasetKind;
                  setOptions({ ...options, types: preview.columns.map((item, i) => i === index ? kind : item.kind) });
                }}>{kinds.map(kind => <option value={kind.id} key={kind.id}>{kind.label}</option>)}</select></label>
            </th>)}</tr></thead>
          <tbody>{preview.rows.map(row => <tr key={row.line}>
            <th scope="row">{row.line}</th>{row.cells.map((cell, index) => <td key={index}>{cell || '—'}</td>)}
          </tr>)}</tbody>
        </table>
      </div>}
      {preview.issueCount > 0 && <div role="alert">
        <p>{preview.issueCount} {preview.issueCount === 1 ? 'problem' : 'problems'} to resolve</p>
        <ul>{preview.issues.map((issue, index) => <li key={index}>
          {issue.line > 0 && ('Row ' + issue.line + (issue.column ? ', column ' + issue.column : '') + '. ')}{issue.message}
        </li>)}</ul>
      </div>}
    </>}
    <div className="file-actions">
      <button className="primary" disabled={busy || !allowed} onClick={() =>
        onSave({ kind: 'importText', title: file.name.replace(/\.(csv|tsv)$/i, ''), text: file.text, options }, onCancel)}>{replacing ? 'Replace table' : 'Import table'}</button>
      <button disabled={busy} onClick={onCancel}>Cancel preview</button>
    </div>
  </section>;
}

export function DatasetPlain({ projectId, nodeId, workbook, editableSheetCount, sheetSources, busy, onSave, onDirty, onAttach, embedded }: {
  projectId: string; nodeId: string; workbook: DatasetWorkbook; editableSheetCount: number; sheetSources?: Record<number, string>; busy: boolean; onSave: Save; onDirty: (dirty: boolean) => void;
  onAttach?: (cell: DatasetCellAddress, source?: DatasetAttachmentSource) => void;
  embedded?: 'table' | 'workbook';
}) {
  const api = window.forge?.project;
  const [sheetCountBeforeAdd, setSheetCountBeforeAdd] = useState<number>();
  const [zoom, setZoom] = useState(1);
  const [removeSheetIndex, setRemoveSheetIndex] = useState<number>();
  const [selected, setSelected] = useState({ row: 0, column: 0 });
  const [title, setTitle] = useState<string>();
  const [source, setSource] = useState<DatasetFile>();
  const [fileBusy, setFileBusy] = useState(false);
  const [cellDirty, setCellDirty] = useState(false);
  const [issue, setIssue] = useState<string>();
  const { index: sheetIndex, sheet, select: selectSheet } = useDatasetActiveSheet(projectId, nodeId, workbook, editableSheetCount);
  const renameDirty = title !== undefined && title !== workbook.title;
  const locked = busy || fileBusy || !api;
  const populated = workbook.sheets.some(sheet => sheet.columns.length);
  const hasSavedData = workbook.sheets.slice(0, editableSheetCount).some(sheet => sheet.columns.length);
  const readOnly = sheetIndex >= editableSheetCount;
  const linkedSheet = (index: number) => index >= editableSheetCount || Boolean(sheetSources?.[index]);
  const canRemove = (index: number) => !locked && !cellDirty && workbook.sheets.length > 1 && !linkedSheet(index);

  useEffect(() => onDirty(cellDirty || renameDirty), [cellDirty, onDirty, renameDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  useEffect(() => {
    if (sheetCountBeforeAdd !== undefined && editableSheetCount > sheetCountBeforeAdd) {
      selectSheet(workbook.sheets[editableSheetCount - 1]?.name);
      setSelected({ row: 0, column: 0 });
      setSheetCountBeforeAdd(undefined);
    }
  }, [editableSheetCount, sheetCountBeforeAdd, selectSheet, workbook.sheets]);

  function chooseSheet(index: number) {
    selectSheet(workbook.sheets[index]?.name);
    setSelected({ row: 0, column: 0 });
  }

  function report(text: string) {
    setIssue(text);
  }

  function saveTitle() {
    if (locked) return;
    const name = title?.trim() || 'Untitled';
    if (renameDirty && name !== workbook.title) onSave({ kind: 'rename', title: name }, () => setTitle(undefined));
    else setTitle(undefined);
  }

  async function readFile() {
    if (!api || locked) return;
    setFileBusy(true);
    setIssue(undefined);
    try {
      const reply = await api.datasetRead({ projectId });
      if (!reply.ok) report(reply.error.message);
      else if (reply.value) setSource(reply.value);
    } catch { report('Could not read the selected table.'); }
    finally { setFileBusy(false); }
  }

  async function exportFile() {
    if (!api || locked || !sheet) return;
    setFileBusy(true);
    setIssue(undefined);
    try {
      const current = await api.datasetWorkbook({ projectId, nodeId });
      if (!current.ok) { report(current.error.message); return; }
      const exportIndex = current.value.workbook.sheets.findIndex(tab => tab.name === sheet.name);
      if (exportIndex < 0) { report('The selected worksheet changed.'); return; }
      const title = current.value.workbook.sheets.some(tab => tab.publicReport) ? 'report' : current.value.workbook.title;
      const reply = await api.exportWorkbook({ projectId, nodeId, sheet: exportIndex,
        sourceRevision: current.value.sourceRevision, title });
      if (!reply.ok) report(reply.error.message);
    } catch { report('Could not export the table.'); }
    finally { setFileBusy(false); }
  }

  function importTable(edit: DatasetWorkbookEdit, done?: () => void) {
    onSave(edit, () => {
      selectSheet();
      setSelected({ row: 0, column: 0 });
      setSource(undefined);
      done?.();
    });
  }

  function removeSheet(index: number) {
    if (!canRemove(index)) return;
    onSave({ kind: 'removeSheet', sheet: index }, () => {
      setRemoveSheetIndex(undefined);
      if (index === sheetIndex) chooseSheet(index + 1 < workbook.sheets.length ? index + 1 : index - 1);
    });
  }

  return <section className="dataset-plain" aria-label="Dataset table">
    <div className="dataset-toolbar">
      <form onSubmit={event => { event.preventDefault(); saveTitle(); }}>
        <input aria-label="Table name" value={title ?? workbook.title} maxLength={240} readOnly={locked}
          onChange={event => setTitle(event.currentTarget.value)} onBlur={saveTitle}
          onKeyDown={event => {
            if (event.key === 'Escape' && title !== undefined) {
              event.preventDefault();
              event.stopPropagation();
              setTitle(undefined);
            }
          }} />
        {renameDirty && <button type="submit" className="dataset-cell-commit" tabIndex={-1} data-project-save aria-label="Save table name" />}
      </form>
      {!embedded && <><button type="button" disabled={locked || cellDirty} onClick={() => { void readFile(); }}>
        <ArrowDownToLine size={15} aria-hidden /> Import
      </button>
      <button type="button" disabled={locked || cellDirty || !populated} onClick={() => { void exportFile(); }}>
        <ArrowUpFromLine size={15} aria-hidden /> Export
      </button></>}
    </div>
    {issue && <p className="dataset-status" role="alert">{issue}</p>}
    {sheet ? <DatasetGrid key={sheet.name} projectId={projectId} nodeId={nodeId} sheetIndex={sheetIndex} sheet={sheet} busy={locked} readOnly={readOnly}
      zoom={zoom} onZoom={setZoom}
      selected={selected} onSelect={setSelected} onDirty={setCellDirty} onError={report} onEdit={onSave} onAttach={onAttach}
      onSheetStep={step => {
        const next = sheetIndex + step;
        if (locked || next < 0 || next >= workbook.sheets.length) return;
        chooseSheet(next);
        requestAnimationFrame(() => document.querySelector<HTMLElement>('.dataset-grid-scroll')?.focus());
      }} /> : <div className="dataset-empty">No worksheets</div>}
    <div className="dataset-sheets" aria-label="Worksheets" role="group">
      {workbook.sheets.map((tab, index) => <div className="dataset-sheet-tab" key={tab.name} data-active={index === sheetIndex}>
        <button type="button" aria-pressed={index === sheetIndex}
          disabled={locked || cellDirty} title={linkedSheet(index) ? 'Linked worksheet' : undefined}
          onClick={() => chooseSheet(index)}>{tab.name}</button>
        {!linkedSheet(index) && <button type="button" aria-label={'Close ' + tab.name} title={'Close ' + tab.name}
          disabled={!canRemove(index)}
          onClick={() => {
            const hasData = (tab.header && tab.columns.some(column => column.name !== '')) ||
              tab.rows.some(row => row.cells.some(value => value !== '')) || Boolean(tab.attachments?.length);
            if (hasData) setRemoveSheetIndex(index);
            else removeSheet(index);
          }}><X size={13} aria-hidden /></button>}
      </div>)}
      {embedded !== 'table' && <button type="button" aria-label="Add worksheet" disabled={locked || cellDirty || editableSheetCount >= 16}
        onClick={() => onSave({ kind: 'addSheet' }, () => setSheetCountBeforeAdd(editableSheetCount))}>
        <Plus size={15} aria-hidden />
      </button>}
    </div>
    {removeSheetIndex !== undefined && workbook.sheets[removeSheetIndex] && <ProjectDialog title="Remove worksheet"
      onClose={() => { if (!locked) setRemoveSheetIndex(undefined); }}>
      <p>Remove {workbook.sheets[removeSheetIndex].name} and its contents from this workbook?</p>
      <div className="dialog-actions">
        <button type="button" disabled={locked} onClick={() => setRemoveSheetIndex(undefined)}>Cancel</button>
        <button type="button" className="primary" disabled={!canRemove(removeSheetIndex)} onClick={() => removeSheet(removeSheetIndex)}>Remove sheet</button>
      </div>
    </ProjectDialog>}
    {source && <ProjectDialog title="Import table" onClose={() => { if (!busy) setSource(undefined); }}>
      {'workbook' in source ? <>
        <p>{source.name}</p>
        <p>{source.workbook.sheets.map(sheet => sheet.name).join(', ')}</p>
        <div className="dialog-actions">
          <button type="button" disabled={busy} onClick={() => setSource(undefined)}>Cancel</button>
          <button type="button" className="primary" disabled={busy}
            onClick={() => importTable({ kind: 'replace', workbook: source.workbook })}>
            {hasSavedData ? 'Replace workbook' : 'Import workbook'}
          </button>
        </div>
      </> : <DatasetImport projectId={projectId} file={source} replacing={hasSavedData} busy={locked}
        onSave={importTable} onCancel={() => setSource(undefined)} />}
    </ProjectDialog>}
  </section>;
}
