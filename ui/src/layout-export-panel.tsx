import { useId, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { ArrowDown, ArrowUp, Download, FolderOpen, Play, Plus, Trash2 } from 'lucide-react';
import { layoutImageFormats, layoutJobLimit, type LayoutExportJob, type LayoutExportRequest, type LayoutImageFormat } from '../../apps/desktop/layout-export-config.mjs';
import type { LayoutFrame } from '../../apps/desktop/layout-artwork.mjs';
import type { WorkflowStatus } from './workflow-controls';

type RunExport = (request: LayoutExportRequest) => Promise<void>;

async function chooseFolder(projectId: string, folder: string) {
  const reply = await window.forge?.project.chooseExportPath({ projectId, folder });
  if (!reply?.ok) throw new Error(reply?.error.message ?? 'Folder selection is unavailable.');
  return reply.value;
}

function FormatOptions() {
  return <>{Object.entries(layoutImageFormats).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</>;
}

export function LayoutQuickExport({ projectId, disabled, included, selected, run }: {
  projectId: string; disabled: boolean; included: number; selected: string[]; run: RunExport;
}) {
  const id = useId();
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [format, setFormat] = useState<LayoutImageFormat>('png');
  const [scope, setScope] = useState<'all' | 'selected'>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const chosen = scope === 'selected' && selected.length ? 'selected' : scope === 'all' && included ? 'all' : selected.length ? 'selected' : 'all';
  async function exportFrames() {
    const frameIds = chosen === 'selected' ? selected : undefined;
    setError('');
    setPending(true);
    try {
      const folder = await chooseFolder(projectId, 'root');
      if (!folder) return;
      popup.current?.hidePopover();
      await run({ mode: 'quick', folder, format, frameIds });
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not export frames.'); }
    finally { setPending(false); }
  }
  return <div className="layout-quick-export">
    <button ref={trigger} type="button" popoverTarget={id} aria-haspopup="dialog" disabled={disabled || pending || !included && !selected.length}
      data-help="Save the selected frames or all exportable frames to a folder. Quick export leaves the Files port unchanged."
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        const width = Math.min(248, window.innerWidth - 16);
        Object.assign(popup.current!.style, { width: width + 'px', top: rect.bottom + 6 + 'px',
          left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)) + 'px' });
      }}><Download size={15}/> Export frames</button>
    <div ref={popup} id={id} role="dialog" aria-label="Quick export" popover="auto" className="layout-export-popover"
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        popup.current?.hidePopover();
        trigger.current?.focus();
      }}>
      <label>Frames<select value={chosen} onChange={event => setScope(event.currentTarget.value as typeof scope)}>
        <option value="all" disabled={!included}>All exportable frames ({included})</option>
        <option value="selected" disabled={!selected.length}>Selected frames ({selected.length})</option>
      </select></label>
      <label>Format<select value={format} onChange={event => setFormat(event.currentTarget.value as LayoutImageFormat)}><FormatOptions/></select></label>
      <button type="button" className="primary" disabled={disabled || pending} onClick={() => void exportFrames()}>
        <FolderOpen size={14}/> Choose folder and export
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  </div>;
}

export function LayoutExportManager({ projectId, jobs, frames, disabled, status, onJobs, run }: {
  projectId: string; jobs: LayoutExportJob[]; frames: LayoutFrame[]; disabled: boolean;
  status?: WorkflowStatus; onJobs: Dispatch<SetStateAction<LayoutExportJob[] | undefined>>; run: RunExport;
}) {
  const [expanded, setExpanded] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState('');
  const frameNames = new Map(frames.map(frame => [frame.id, frame.name]));
  const exportableFrames = frames.filter(frame => frame.exportEnabled !== false);
  const locked = disabled || choosing;
  const active = jobs.filter(job => job.active).length;
  function update(id: string, changes: Partial<LayoutExportJob>) {
    onJobs(current => (current ?? []).map(job => job.id === id ? { ...job, ...changes } : job));
  }
  function add() {
    const job: LayoutExportJob = { id: crypto.randomUUID(), name: `Export ${jobs.length + 1}`, kind: 'images', format: 'png',
      folder: '', active: false, frameIds: exportableFrames.map(frame => frame.id), pdfName: '' };
    onJobs(current => [...(current ?? []), job]);
    setExpanded(job.id);
  }
  async function pick(job: LayoutExportJob) {
    setError('');
    setChoosing(true);
    try {
      const folder = await chooseFolder(projectId, job.folder || 'root');
      if (folder) update(job.id, { folder });
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not choose the export folder.'); }
    finally { setChoosing(false); }
  }
  function reorder(job: LayoutExportJob, index: number, step: number) {
    const ids = job.frameIds.slice();
    [ids[index], ids[index + step]] = [ids[index + step], ids[index]];
    update(job.id, { frameIds: ids });
  }
  return <>
    <div className="layout-export-actions">
      <button type="button" disabled={locked || jobs.length >= layoutJobLimit} onClick={add}
        data-help="Create a reusable job for images, an ordered PDF presentation or one layout-data JSON per frame."><Plus size={14}/> Add job</button>
      <button type="button" className="primary" disabled={locked || !active} onClick={() => void run({ mode: 'jobs' })}
        data-help="Write every active job to its own folder and publish the results on Files. A connected Signal runs the same active jobs.">
        <Play size={14}/> Run active ({active})
      </button>
      <button type="button" title="Publish SVG on Files" disabled={locked || !exportableFrames.length}
        data-help="Render the frames marked Include in SVG render and publish them on Files for downstream nodes."
        onClick={() => void run({ mode: 'svg' })}><Play size={14}/> Render frames</button>
    </div>
    {error && <p className="layout-export-message workflow-status" data-state="error" role="alert">{error}</p>}
    {status && <output className="layout-export-message workflow-status" data-state={status.state}>{status.detail ?? status.state}</output>}
    <div className="layout-export-jobs">
      {jobs.map(job => {
        const open = expanded === job.id;
        const complete = !!job.folder && !!job.frameIds.length && job.frameIds.every(id => frameNames.has(id)) &&
          (job.kind !== 'presentation' || !!job.pdfName.trim().replace(/\.pdf$/i, '').trim());
        return <section key={job.id} className="layout-export-job" aria-label={job.name.trim() || 'Export job'}>
          <div className="layout-export-job-header">
            <button type="button" className="layout-export-job-name" aria-expanded={open}
              onClick={() => setExpanded(open ? undefined : job.id)}>{job.name.trim() || 'Export job'}</button>
            <label><input type="checkbox" checked={job.active} disabled={locked || !complete && !job.active}
              data-help="Include this job when you choose Run active or the Framework node receives a Signal."
              onChange={event => update(job.id, { active: event.currentTarget.checked })}/> Active</label>
            <button type="button" className="layout-icon-button" title="Run job" aria-label="Run job"
              data-help="Export this job to its folder and publish its result on Files. The Active checkbox controls batch runs."
              disabled={locked || !complete} onClick={() => void run({ mode: 'jobs', jobId: job.id })}><Play size={15}/></button>
          </div>
          {open && <fieldset className="layout-export-job-fields" disabled={locked}>
            <label>Job name<input value={job.name} maxLength={100} onChange={event => update(job.id, { name: event.currentTarget.value })}/></label>
            <label>Job type<select value={job.kind} onChange={event => update(job.id, { kind: event.currentTarget.value as LayoutExportJob['kind'] })}>
              <option value="images">Images</option><option value="presentation">PDF presentation</option><option value="layout-data">Frame layout data (JSON)</option>
            </select></label>
            {job.kind === 'images' && <label>Format<select value={job.format} onChange={event => update(job.id, { format: event.currentTarget.value as LayoutImageFormat })}><FormatOptions/></select></label>}
            {job.kind === 'presentation' && <label>Image quality
              <select value={job.resolution ?? 'original'} onChange={event => update(job.id, { resolution: event.currentTarget.value as LayoutExportJob['resolution'] })}>
                <option value="original">Original resolution</option>
                <option value="screen">Screen · up to 2048 px</option>
              </select>
            </label>}
            {job.kind === 'presentation' && <label>PDF filename<input value={job.pdfName} maxLength={100} placeholder="Presentation"
              onChange={event => update(job.id, { pdfName: event.currentTarget.value })}/></label>}
            <fieldset className="layout-export-frame-list"><legend>Frames</legend>
              {frames.map(frame => <label key={frame.id}><input type="checkbox" checked={job.frameIds.includes(frame.id)}
                onChange={event => update(job.id, { frameIds: event.currentTarget.checked ?
                  [...job.frameIds, frame.id] : job.frameIds.filter(id => id !== frame.id) })}/>{frame.name}</label>)}
              {job.frameIds.some(id => !frameNames.has(id)) && <button type="button"
                onClick={() => update(job.id, { frameIds: job.frameIds.filter(id => frameNames.has(id)) })}>Remove missing frames</button>}
            </fieldset>
            {job.kind === 'presentation' && job.frameIds.length > 0 && <div>
              <span>Page order</span>
              <ol className="layout-export-page-order">
                {job.frameIds.map((id, index) => <li key={id}>
                  <span>{index + 1}. {frameNames.get(id) ?? 'Missing frame'}</span>
                  <button type="button" className="layout-icon-button" aria-label={`Move page ${index + 1} up`} disabled={index === 0}
                    onClick={() => reorder(job, index, -1)}><ArrowUp size={14}/></button>
                  <button type="button" className="layout-icon-button" aria-label={`Move page ${index + 1} down`} disabled={index === job.frameIds.length - 1}
                    onClick={() => reorder(job, index, 1)}><ArrowDown size={14}/></button>
                </li>)}
              </ol>
            </div>}
            <div className="layout-export-folder">
              <span title={job.folder}>{job.folder || 'No destination selected'}</span>
              <button type="button" onClick={() => void pick(job)}><FolderOpen size={14}/> Choose folder</button>
            </div>
            <button type="button" className="layout-export-remove" onClick={() => onJobs(current => (current ?? []).filter(item => item.id !== job.id))}>
              <Trash2 size={14}/> Remove job
            </button>
          </fieldset>}
        </section>;
      })}
    </div>
  </>;
}
