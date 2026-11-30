import { useEffect, useState } from 'react';
import { Play, Save } from 'lucide-react';
import type { AssetRef, ProjectView } from './project-api';
import { VideoPlayer, videoFormat } from './video-player';
import { isSignalKind, signalTypes } from './signal-controls';
import { galleryReads } from './gallery-mosaic';

export const defaultDocumentaryFolder = '.docs/archive';
export const workflowTypes = {
  documents: 'forge.documents', converter: 'forge.converter', compressor: 'forge.compressor',
  layout: 'forge.layout', saver: 'forge.saver', ...signalTypes, simpleEditor: 'forge.simple-editor',
} as const;

export type WorkflowKind = keyof typeof workflowTypes;
export type WorkflowConfig = Record<string, string | number>;
export type LinkedExportPath = { folder: string; key: string };
export type ConverterFormat = { source: string; targets: string[] };
type Progress = {
  phase: 'preparing' | 'converting' | 'compressing' | 'finishing' | 'archiving' | 'saving';
  startedAt: number; finishedAt?: number; fraction?: number; remainingMs?: number;
};
export type WorkflowStatus = { state: 'done' | 'error' | 'running'; pulse?: string; detail?: string; conversion?: Progress; compression?: Progress; revision?: Progress };
export type WorkflowEvent = {
  projectId: string; nodeId?: string; status?: WorkflowStatus; view?: ProjectView; signalSchedules?: Record<string, number>;
};
export const workflowCardOnly = (kind: string) => ['converter', 'compressor', 'saver'].includes(kind) || isSignalKind(kind);

function displayExportPath(folder: string) {
  if (folder === 'root' || folder === '.') return 'root';
  return 'root/' + folder.replaceAll('\\', '/').replace(/^\.\//, '');
}

function parseExportPath(value: string) {
  const prefix = /^root[\\/]+/;
  if (!prefix.test(value)) return value;
  const folder = value.replace(prefix, '');
  return folder === 'root' ? './root' : folder || 'root';
}

export function WorkflowControls({ kind, settings, status, disabled, onSave, onRun, onDirty, projectId, linkedExportPath }: {
  kind: WorkflowKind; settings: WorkflowConfig; status?: WorkflowStatus; disabled: boolean;
  onSave: (settings: WorkflowConfig) => Promise<boolean>; onRun?: () => void; onDirty?: (dirty: boolean) => void;
  projectId?: string; linkedExportPath?: LinkedExportPath;
}) {
  const key = JSON.stringify(settings);
  const [draft, setDraft] = useState(settings);
  const [saving, setSaving] = useState(false);
  const [pathDraft, setPathDraft] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [pathError, setPathError] = useState('');
  useEffect(() => {
    setDraft(JSON.parse(key));
    setPathDraft(undefined);
  }, [key]);
  const exportPath = linkedExportPath && settings.exportPathOverrideFor !== linkedExportPath.key
    ? linkedExportPath.folder : String(settings.folder || 'root');
  const withExportPath = (folder: string) => {
    const next: WorkflowConfig = { ...draft, folder };
    if (linkedExportPath && folder && folder !== linkedExportPath.folder) next.exportPathOverrideFor = linkedExportPath.key;
    else delete next.exportPathOverrideFor;
    return next;
  };
  const config = pathDraft === undefined ? draft : withExportPath(parseExportPath(pathDraft));
  const changed = JSON.stringify(config) !== key;
  useEffect(() => {
    onDirty?.(changed);
    return () => onDirty?.(false);
  }, [changed, onDirty]);
  const busy = disabled || saving || choosing || status?.state === 'running';
  const saveDraft = (next = config) => {
    if (busy) return;
    if (JSON.stringify(next) === key) {
      setPathDraft(undefined);
      return;
    }
    setSaving(true);
    void onSave(next).then(saved => { if (saved) setPathDraft(undefined); }).finally(() => setSaving(false));
  };
  const chooseExportPath = async () => {
    const api = window.forge?.project;
    if (!api || !projectId || busy) return;
    setPathError('');
    setChoosing(true);
    try {
      const reply = await api.chooseExportPath({
        projectId, folder: pathDraft === undefined ? exportPath : parseExportPath(pathDraft),
      });
      if (!reply.ok) setPathError(reply.error.message);
      else if (reply.value !== null) {
        setPathDraft(displayExportPath(reply.value));
        saveDraft(withExportPath(reply.value));
      }
    } catch {
      setPathError('Could not open the folder picker.');
    } finally { setChoosing(false); }
  };
  const field = (id: string, label: string, placeholder = '', type = 'text') => <label>{label}
    <input type={type} value={draft[id] ?? ''} placeholder={placeholder}
      onChange={event => setDraft({ ...draft, [id]: event.currentTarget.value })} /></label>;
  return <form className="workflow-controls nodrag nopan nowheel nokey" data-kind={kind}
    onClick={event => event.stopPropagation()}
    onSubmit={event => { event.preventDefault(); saveDraft(); }}
    onBlur={kind === 'saver' ? event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) saveDraft();
    } : undefined}
    onKeyDown={kind === 'saver' ? event => {
      if (!(event.target instanceof HTMLInputElement) || event.key !== 'Enter' || event.nativeEvent.isComposing) return;
      event.preventDefault();
      saveDraft();
    } : undefined}>
    <fieldset disabled={busy}>
      {kind === 'documents' && field('folder', 'Export path', defaultDocumentaryFolder)}
      {kind === 'saver' && <>
        <div className="workflow-export-path">
          <label>Export path
            <input value={pathDraft ?? displayExportPath(exportPath)} placeholder={displayExportPath(linkedExportPath?.folder ?? 'root')}
              onChange={event => { setPathDraft(event.currentTarget.value); setPathError(''); }} />
          </label>
          <button type="button" onClick={() => void chooseExportPath()} disabled={!projectId}>Choose</button>
        </div>
        {field('prefix', 'Prefix')}{field('suffix', 'Suffix')}
      </>}
      {kind !== 'saver' && <div className="workflow-buttons">
        <button type="submit" aria-label="Save workflow settings" disabled={!changed}><Save size={13} /> Save</button>
        {onRun && <button type="button" onClick={onRun} disabled={changed}><Play size={13} /> Run</button>}
      </div>}
    </fieldset>
    {pathError && <output className="workflow-status" data-state="error" role="alert">{pathError}</output>}
    {status && <output className="workflow-status" data-state={status.state} title={status.detail}>
      {status.state === 'running' ? 'Running…' : status.state === 'done' ? 'Done' : status.detail || 'Failed'}
    </output>}
  </form>;
}

function durationLabel(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return (hours ? hours + ':' + pad(minutes) : minutes) + ':' + pad(seconds % 60);
}

export function WorkflowProgress({ state, progress, label }: { state: WorkflowStatus['state']; progress: Progress; label: string }) {
  const running = state === 'running';
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [running]);
  const percent = state === 'done' ? 100 : progress.fraction === undefined
    ? running ? undefined : 0 : Math.min(99, Math.floor(progress.fraction * 100));
  const elapsed = durationLabel((progress.finishedAt ?? now) - progress.startedAt);
  const remaining = progress.remainingMs === undefined ? 'Estimating time left…'
    : 'Remaining ~' + durationLabel(Math.ceil(progress.remainingMs / 1000) * 1000);
  return <div className="workflow-progress">
    <progress aria-label={label} value={percent} max={100} />
    <div><span>Elapsed {elapsed}</span>{percent !== undefined && <span>{percent}%</span>}</div>
    {running && progress.phase !== 'finishing' && <span>{remaining}</span>}
  </div>;
}

export function CompressorControls({ settings, status, disabled, onSave }: {
  settings: WorkflowConfig; status?: WorkflowStatus; disabled: boolean;
  onSave: (settings: WorkflowConfig) => Promise<boolean>;
}) {
  const savedName = String(settings.name ?? '');
  const [name, setName] = useState(savedName);
  useEffect(() => setName(savedName), [savedName]);
  const mode = settings.compressionMode ?? (savedName ? 'archive' : 'files');
  const busy = disabled || status?.state === 'running';
  function save(changes: WorkflowConfig = {}) {
    const trimmed = name.trim();
    if (!busy && (trimmed !== savedName || Object.keys(changes).length)) {
      void onSave({ ...settings, name: trimmed, ...changes });
    }
  }
  const phase = status?.compression?.phase;
  const runningLabel = phase === 'preparing' ? 'Preparing files…' : phase === 'archiving' ? 'Creating archive…'
    : phase === 'saving' ? 'Publishing files…' : 'Compressing…';
  return <form className="workflow-controls nodrag nopan nowheel nokey" data-kind="compressor"
    onClick={event => event.stopPropagation()}
    onSubmit={event => { event.preventDefault(); save(); }}
    onBlur={event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) save();
    }}>
    <fieldset disabled={busy}>
      <label>Mode
        <select value={mode} onChange={event => save({ compressionMode: event.currentTarget.value })}>
          <option value="files">Individual files</option>
          <option value="archive">Archive</option>
        </select>
      </label>
      {mode === 'archive' && <>
        <label>Container
          <select value={settings.archiveFormat ?? 'zip'} onChange={event => save({ archiveFormat: event.currentTarget.value })}>
            <option value="rar">RAR</option>
            <option value="zip">ZIP</option>
            <option value="7z">7z</option>
          </select>
        </label>
        <label>Archive name
          <input value={name} placeholder="Original name" maxLength={240} onChange={event => setName(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              save();
            }} />
        </label>
      </>}
      <label>Compression
        <select value={settings.profile ?? 'balanced'} onChange={event => save({ profile: event.currentTarget.value })}>
          <option value="quality">Quality priority</option>
          <option value="balanced">Balanced</option>
          <option value="size">Size priority</option>
        </select>
      </label>
    </fieldset>
    {status?.compression && <WorkflowProgress state={status.state} progress={status.compression} label="Compression progress" />}
    {status && <output className="workflow-status" data-state={status.state} title={status.detail}>
      {status.state === 'running' ? runningLabel : status.detail || (status.state === 'done' ? 'Done' : 'Failed')}
    </output>}
  </form>;
}

export function RevisionStatus({ status }: { status: WorkflowStatus }) {
  const phase = status.revision?.phase;
  const detail = status.state === 'running'
    ? phase === 'archiving' ? 'Creating ZIP…' : phase === 'saving' ? 'Publishing revision…' : 'Preparing revision…'
    : status.state === 'done' ? 'Revision ready' : status.detail || 'Revision failed';
  return <div className="revision-status">
    <output className="workflow-status" data-state={status.state} title={status.detail}>{detail}</output>
    {status.revision && <WorkflowProgress state={status.state} progress={status.revision} label="Revision progress" />}
  </div>;
}

export function ConverterControls({ projectId, targetId, revision, connected, directory, active, settings, status, disabled, onSave }: {
  projectId?: string; targetId: string; revision: number; connected: boolean; directory: boolean; active: boolean;
  settings: WorkflowConfig; status?: WorkflowStatus; disabled: boolean; onSave: (settings: WorkflowConfig) => Promise<boolean>;
}) {
  const [formats, setFormats] = useState<ConverterFormat[]>([]);
  const [problem, setProblem] = useState('');
  const [directoryVersion, setDirectoryVersion] = useState(0);
  useEffect(() => {
    if (!directory) return;
    return window.forge?.project.onDirectoryChanged(id => {
      if (id === projectId) setDirectoryVersion(version => version + 1);
    });
  }, [directory, projectId]);

  useEffect(() => {
    const api = window.forge?.project;
    if (!active || !connected || !projectId || !api) return;
    let current = true;
    void galleryReads(async () => {
      if (!current) return;
      const reply = await api.converterFormats({ projectId, targetId });
      if (!current) return;
      if (reply.ok) { setFormats(reply.value); setProblem(''); }
      else setProblem(reply.error.message);
    }).catch(() => { if (current) setProblem('Could not read the connected file formats.'); });
    return () => { current = false; };
  }, [active, connected, directoryVersion, projectId, revision, targetId]);

  const rules = new Map<string, string>();
  for (const line of String(settings.rules ?? '').split(/\r?\n/)) {
    const rule = /^\s*\.?([a-z0-9]+)\s*(?:->|→|=)\s*\.?([a-z0-9]+)\s*$/i.exec(line);
    if (rule) rules.set(rule[1].toLowerCase(), rule[2].toLowerCase());
  }
  function setConversion(source: string, target: string) {
    if (target) rules.set(source, target);
    else rules.delete(source);
    void onSave({ ...settings, rules: [...rules].map(([from, to]) => from + ' → ' + to).join('\n') });
  }

  const phase = status?.conversion?.phase;
  const runningLabel = phase === 'preparing' ? 'Preparing files…' : phase === 'finishing' ? 'Finalizing…' : 'Running…';
  return <div className="workflow-controls converter-controls nodrag nopan nowheel nokey" onClick={event => event.stopPropagation()}>
    {connected && !problem && formats.map(({ source, targets }) => {
      const selected = rules.get(source);
      return <label key={source} className="converter-format">
        <span>{source.toUpperCase()}</span>
        <select aria-label={'Convert ' + source.toUpperCase()} value={selected && targets.includes(selected) ? selected : ''}
          disabled={disabled || status?.state === 'running' || !targets.length}
          onChange={event => setConversion(source, event.currentTarget.value)}>
          <option value="">{targets.length ? 'Skip' : 'Unavailable'}</option>
          {targets.map(target => <option key={target} value={target}>{target.toUpperCase()}</option>)}
        </select>
      </label>;
    })}
    {connected && problem && <output className="workflow-status" data-state="error">{problem}</output>}
    {status?.conversion && <WorkflowProgress state={status.state} progress={status.conversion} label="Conversion progress" />}
    {status && <output className="workflow-status" data-state={status.state} title={status.detail}>
      {status.state === 'running' ? runningLabel : status.detail || (status.state === 'done' ? 'Done' : 'Failed')}
    </output>}
  </div>;
}

export function SimpleEditor({ projectId, source, settings, onSave, onRun, status, disabled }: {
  projectId: string; source: { id: string; asset: AssetRef } | undefined; settings: WorkflowConfig;
  onSave: (settings: WorkflowConfig) => Promise<boolean>; onRun: () => void; status?: WorkflowStatus; disabled: boolean;
}) {
  const [draft, setDraft] = useState(settings);
  const [original, setOriginal] = useState<string>();
  const [preview, setPreview] = useState<string>();
  const [message, setMessage] = useState('');
  const [playing, setPlaying] = useState(false);
  const key = JSON.stringify(settings);
  const asset = source?.asset;
  const inputId = source?.id;
  const versionId = asset?.versionId;
  const format = asset?.format;
  const text = format === 'txt' || format === 'md';
  const video = format && videoFormat(format) ? format : undefined;
  useEffect(() => { setDraft(JSON.parse(key)); }, [key]);
  useEffect(() => {
    if (!inputId || !versionId) return;
    const api = window.forge?.project;
    const args = { projectId, nodeId: inputId, versionId };
    let live = true;
    setOriginal(undefined);
    setPreview(undefined);
    setMessage('');
    if (text) void api?.readAssetText(args).then(reply => {
      if (live) {
        if (reply.ok) setOriginal(reply.value);
        else setMessage(reply.error.message);
      }
    });
    else if (!video) void api?.previewAsset(args).then(reply => {
      if (live && reply.ok && reply.value.kind === 'image') setPreview(reply.value.src);
    });
    return () => { live = false; };
  }, [inputId, projectId, text, versionId, video]);
  if (!asset || !inputId || !versionId) return <p role="status">Connect one file to Editor.</p>;
  const changed = JSON.stringify(draft) !== key;
  const busy = disabled || status?.state === 'running';
  return <section className="simple-editor" aria-label="Editor workbench">
    <div className="simple-editor-media">
      <strong>{asset.name}</strong>
      {text ? <textarea aria-label="Document text" value={draft.text ?? original ?? ''} maxLength={262144} disabled={busy || original === undefined}
        onChange={event => setDraft({ ...draft, text: event.currentTarget.value })} />
        : video ? <button onClick={() => setPlaying(true)}><Play size={15} /> Play video</button>
        : preview ? <img src={preview} alt={asset.name} style={{ filter: 'brightness(' + (1 + Number(draft.brightness ?? 0)) + ') saturate(' + Number(draft.saturation ?? 1) + ')' }} />
        : <p>Preview unavailable</p>}
      {message && <p role="alert">{message}</p>}
      {playing && video && <VideoPlayer projectId={projectId} nodeId={inputId} versionId={versionId} format={video}
        name={asset.name} onClose={() => setPlaying(false)} />}
    </div>
    <form className="workflow-controls" onSubmit={event => {
      event.preventDefault();
      if (!busy && changed) void onSave(draft);
    }}>
      <fieldset disabled={busy}>
        {video && <>{['start', 'end'].map(type => <label key={type}>{type === 'start' ? 'Trim start (s)' : 'Trim end (s)'}
          <input type="number" min={0} step={.01} value={draft[type] ?? ''} onChange={event => setDraft({ ...draft, [type]: event.currentTarget.value })} />
        </label>)}</>}
        {!video && !text && ['brightness', 'saturation'].map((type, index) => <label key={type}>{index ? 'Saturation' : 'Brightness'}
          <input type="range" min={index ? 0 : -1} max={index ? 3 : 1} step={.01} value={draft[type] ?? index}
            onChange={event => setDraft({ ...draft, [type]: event.currentTarget.valueAsNumber })} />
        </label>)}
        <button disabled={!changed}><Save size={14} /> Save changes</button>
        <button type="button" disabled={changed} onClick={onRun}><Play size={14} /> Render output</button>
      </fieldset>
      {status && <output>{status.detail ?? status.state}</output>}
    </form>
  </section>;
}
