import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Play, Save } from 'lucide-react';
import type { AssetRef, DocumentationSummary, MetadataCleanerStatus, ProjectView } from './project-api';
import { formatBytes } from './byte-size';
import { openComponent } from './component-navigation';
import { ProjectDialog } from './project-chrome';
import { isSignalKind, signalTypes } from './signal-controls';
import { galleryReads } from './gallery-mosaic';

export const defaultDocumentaryFolder = '.docs/archive';
export const workflowTypes = {
  documents: 'forge.documents', converter: 'forge.converter', compressor: 'forge.compressor',
  metadataCleaner: 'forge.metadata-cleaner', contentRedaction: 'forge.content-redaction', semanticDeidentification: 'forge.semantic-deidentification',
  layout: 'forge.layout', saver: 'forge.saver', ...signalTypes, simpleEditor: 'forge.simple-editor',
} as const;

export type WorkflowKind = keyof typeof workflowTypes;
export type WorkflowConfig = Record<string, string | number | boolean>;
const strictPublicationPolicy = {
  policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6',
};
const artifactPublicationPolicy = {
  policyId: 'privacy.verified-artifacts.v1',
  policyDigest: '2a263b442f5d77f0541e755c6308774a54d764c650ec5b3dad8a65a479f841a9',
};
const mediaPublicationPolicy = {
  policyId: 'privacy.verified-media.v1',
  policyDigest: 'fe7c009b5cf59fcf24d10f8393f4e770c3b20351f25ed3e468204d471c78025c',
};
const publicationPolicies = {
  raster: strictPublicationPolicy,
  artifacts: artifactPublicationPolicy,
  media: mediaPublicationPolicy,
  archives: {
    policyId: 'privacy.verified-archives.v1',
    policyDigest: 'a228dd16adbe58bf1a258c0df2f7b2baab485056b0c228fc3277ca0ecde8d8fd',
  },
  animations: {
    policyId: 'privacy.verified-animations.v1',
    policyDigest: '7af0c1d687488798f2d4cbb118dec207ae2b9fbc94da12b6a656cefe18070a40',
  },
};
export type LinkedExportPath = { folder: string; key: string };
export type ConverterFormat = { source: string; targets: string[] };
type Progress = {
  phase: 'preparing' | 'converting' | 'compressing' | 'finishing' | 'archiving' | 'saving' | 'rendering' | 'cleaning' | 'redacting';
  startedAt: number; finishedAt?: number; fraction?: number; remainingMs?: number; total?: number;
};
export type WorkflowStatus = { state: 'done' | 'error' | 'running'; pulse?: string; signalAt?: number; detail?: string; sourceVersion?: string; delayUntil?: number;
  conversion?: Progress; compression?: Progress; revision?: Progress; render?: Progress; cleaning?: Progress; redaction?: Progress };
export type WorkflowEvent = {
  projectId: string; nodeId?: string; status?: WorkflowStatus; view?: ProjectView; signalSchedules?: Record<string, number>;
  signalDelivery?: { sourceId: string; pulse: string; signalAt: number; targets: { nodeId: string; portId: string; indicator: boolean }[] };
};
export const workflowCardOnly = (kind: string) => ['converter', 'compressor', 'saver', 'metadataCleaner'].includes(kind) || isSignalKind(kind);

function displayExportPath(folder: string) {
  if (folder === 'root' || folder === '.') return 'root';
  if (/^(?:[a-z]:[\\/]|[\\/])/i.test(folder)) return folder;
  return 'root/' + folder.replaceAll('\\', '/').replace(/^\.\//, '');
}

function parseExportPath(value: string) {
  const prefix = /^root[\\/]+/;
  if (!prefix.test(value)) return value;
  const folder = value.replace(prefix, '');
  return folder === 'root' ? './root' : folder || 'root';
}

export function WorkflowControls({ kind, settings, status, disabled, onSave, onRun, onDirty, projectId, linkedExportPath, summary }: {
  kind: WorkflowKind; settings: WorkflowConfig; status?: WorkflowStatus; disabled: boolean;
  onSave: (settings: WorkflowConfig) => Promise<boolean>; onRun?: () => void; onDirty?: (dirty: boolean) => void;
  projectId?: string; linkedExportPath?: LinkedExportPath; summary?: DocumentationSummary;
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
    const updated = { ...next };
    if (kind === 'saver') delete updated.replace;
    void onSave(updated).then(saved => { if (saved) setPathDraft(undefined); }).finally(() => setSaving(false));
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
  const verified = config.requireVerification === true;
  const field = (id: string, label: string, placeholder = '', locked = false) => <label>{label}
    <input type="text" value={String(draft[id] ?? '')} placeholder={placeholder} disabled={locked}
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
      {kind === 'documents' && <>
        <div className="documentation-sources" role="group" aria-label="Sources">
          <strong data-help="Choose which folders to include in Archive. Only .docs supplies individual files on Batch.">Sources</strong>
          {([['.docs', 1, 'Files connected to Assets, including text and Schematic PDFs.'],
            ['.forge', 2, 'Recoverable canvas and file references. Original assets stay outside the snapshot.'],
            ['.history', 4, 'Project history files present when the run starts.']] as const).map(([name, bit, help]) => {
              const mask = Number(config.revisionSources ?? 1);
              const estimate = summary?.[name];
              return <label key={name} data-help={help}>
                <input type="checkbox" checked={Boolean(mask & bit)} onChange={() => setDraft({ ...draft, revisionSources: mask ^ bit })} />
                {name}
                {estimate && <small data-help="Estimated file count and size before ZIP compression.">{estimate.files} {estimate.files === 1 ? 'file' : 'files'} · ≈{formatBytes(estimate.bytes)}</small>}
              </label>;
            })}
        </div>
        {config.revisionSources === 0 && <p role="alert">Select at least one source.</p>}
        {field('folder', 'Export path', defaultDocumentaryFolder)}
      </>}
      {kind === 'saver' && <>
        <div className="workflow-export-path">
          <label>Export path
            <input value={pathDraft ?? displayExportPath(exportPath)} placeholder={displayExportPath(linkedExportPath?.folder ?? 'root')}
              data-help="Choose an existing folder or enter an absolute or project-relative path. Saver creates missing folders and replaces files with the same final name."
              onChange={event => { setPathDraft(event.currentTarget.value); setPathError(''); }} />
          </label>
          <button type="button" onClick={() => void chooseExportPath()} disabled={!projectId}>Choose</button>
        </div>
        <label className="workflow-option" data-help="Save inside the export path. Enter a folder name or a nested path such as final/v2.">
          <input type="checkbox" checked={config.useSubfolder === true} onChange={event => {
            const updated = { ...config, useSubfolder: event.currentTarget.checked };
            setDraft(updated);
            saveDraft(updated);
          }} /> Save in subfolder
        </label>
        {config.useSubfolder === true && field('subfolder', 'Subfolder', 'new or final/v2')}
        <div className="workflow-saver-names" data-help={verified ? 'Verified Export uses neutral filenames such as file-0001.pdf. Prefix and Suffix are saved for standard export.' : undefined}>
          {field('prefix', 'Prefix', '', verified)}
          {field('suffix', 'Suffix', '', verified)}
        </div>
        <label className="workflow-option" data-help="Publish the entire verified batch under neutral filenames such as file-0001.pdf."><input type="checkbox" checked={verified}
          onChange={event => {
            const requireVerification = event.currentTarget.checked;
            const policy = Object.values(publicationPolicies).find(policy => policy.policyId === config.policyId) ?? strictPublicationPolicy;
            const updated = { ...config, ...policy, requireVerification };
            setDraft(updated);
            saveDraft(updated);
          }} /> Verified Export</label>
        {verified && <label data-help="PDF outputs must contain only images. Select a set that includes every output format in the batch.">Verified formats
            <select value={Object.entries(publicationPolicies).find(([, policy]) => policy.policyId === config.policyId)?.[0] ?? 'raster'}
              onChange={event => {
                const policy = publicationPolicies[event.currentTarget.value as keyof typeof publicationPolicies];
                const updated = { ...config, ...policy };
                setDraft(updated);
                saveDraft(updated);
              }}>
              <option value="raster">PNG, PDF</option>
              <option value="artifacts">PNG, PDF, GLB</option>
              <option value="media">PNG, PDF, GLB, WAV, MKV</option>
              <option value="archives">PNG, PDF, GLB, WAV, MKV, ZIP</option>
              <option value="animations">All formats incl. APNG</option>
            </select></label>}
      </>}
      {kind !== 'saver' && <div className="workflow-buttons">
        <button type="submit" aria-label="Save workflow settings" disabled={!changed || kind === 'documents' && config.revisionSources === 0}><Save size={13} /> Save</button>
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

export function MetadataCleanerPreview({ projectId, targetId, revision, active, status, settings, disabled, onSave }: {
  projectId?: string; targetId: string; revision: number; active: boolean;
  status?: WorkflowStatus; settings: WorkflowConfig; disabled: boolean;
  onSave: (settings: WorkflowConfig) => Promise<boolean>;
}) {
  const [forecast, setForecast] = useState<{ revision: number; status: MetadataCleanerStatus }>();
  const [migration, setMigration] = useState<'safe' | 'uncompromising'>();
  const [pendingSettings, setPendingSettings] = useState<WorkflowConfig>();
  const running = status?.state === 'running';
  const busy = disabled || running || pendingSettings !== undefined;
  const legacy = settings.cleanerOptionsSchemaVersion !== 2;
  const displayed = pendingSettings ?? settings;
  const profile = displayed.mode === 'uncompromising' ? 'uncompromising' : 'safe';
  async function saveSettings(changes: WorkflowConfig) {
    if (busy) return false;
    const next = { ...settings, ...changes };
    setPendingSettings(next);
    try { return await onSave(next); }
    finally { setPendingSettings(undefined); }
  }
  function changeProfile(mode: 'safe' | 'uncompromising') {
    void saveSettings({ cleanerOptionsSchemaVersion: 2, mode }).then(saved => {
      if (saved) setMigration(undefined);
    });
  }
  useEffect(() => {
    if (!projectId || !active || running) return;
    const api = window.forge?.project;
    if (!api) return;
    let current = true;
    let timer = 0;
    async function refresh() {
      try {
        const reply = await api!.metadataCleanerStatus({ projectId: projectId!, targetId });
        if (current && reply.ok) setForecast({ revision, status: reply.value });
      } catch {
        // The node can be removed while its inputs are being counted.
      } finally {
        if (current) timer = window.setTimeout(refresh, 1900);
      }
    }
    void refresh();
    return () => { current = false; window.clearTimeout(timer); };
  }, [projectId, targetId, revision, active, running, status?.pulse]);
  const current = forecast?.revision === revision ? forecast.status : undefined;
  const total = (running ? status?.cleaning?.total : undefined) ?? current?.total;
  const plan = !legacy && !running ? current?.plan : undefined;
  return <div className="workflow-controls nodrag nopan nowheel nokey" data-kind="metadataCleaner" role="region" aria-label="Metadata Cleaner"
    onClick={event => event.stopPropagation()}>
    {legacy ? <>
      <span>Legacy settings · {settings.mode === 'full' ? 'Full' : 'Balance'}</span>
      {migration === undefined && <button type="button" disabled={busy}
        onClick={() => setMigration('safe')}>Review migration</button>}
    </> : <label>Cleaning mode
      <select aria-label="Cleaning mode" value={profile} disabled={busy}
        onChange={event => changeProfile(event.currentTarget.value === 'uncompromising' ? 'uncompromising' : 'safe')}>
        <option value="safe">Safe</option>
        <option value="uncompromising">Uncompromising</option>
      </select>
    </label>}
    {!legacy && <label className="workflow-option" data-help="Rebuilds connected GIF, animated PNG and animated WebP as opaque APNG with verified timing and loops. Requires an APNG-enabled Saver policy. Animated files inside ZIP are still converted to PDF.">
      <input type="checkbox" checked={displayed.preserveAnimation === true} disabled={busy}
        onChange={event => void saveSettings({ preserveAnimation: event.currentTarget.checked })} /> Preserve animation
    </label>}
    {!legacy && <label className="workflow-option" data-help="Rebuilds supported ZIP members under neutral names and flattens folders inside each archive. Office and text files become image-only PDFs. Safe can keep a private subset. Uncompromising requires every member.">
      <input type="checkbox" checked={displayed.rebuildZipMembers === true} disabled={busy}
        onChange={event => void saveSettings({ rebuildZipMembers: event.currentTarget.checked })} /> Rebuild ZIP contents
    </label>}
    {legacy && migration !== undefined && createPortal(<ProjectDialog title="Migrate Metadata Cleaner"
      description="Supported images, documents, scenes and streams are rebuilt for a verified output profile. Safe can retain a private subset of a ZIP. Uncompromising requires every member. Original signatures and embedded C2PA Content Credentials are discarded. Choose the matching Verified Export formats in Saver."
      onClose={() => setMigration(undefined)}>
      <label>New cleaning profile
        <select value={migration} disabled={busy}
          onChange={event => setMigration(event.currentTarget.value === 'uncompromising' ? 'uncompromising' : 'safe')}>
          <option value="safe">Safe</option><option value="uncompromising">Uncompromising</option>
        </select>
      </label>
      <div className="dialog-actions">
        <button type="button" onClick={() => setMigration(undefined)}>Cancel</button>
        <button type="button" className="primary" disabled={busy}
          onClick={() => changeProfile(migration)}>Apply profile</button>
      </div>
    </ProjectDialog>, document.body)}
    <span>{total === undefined ? 'Counting files…' : `${total.toLocaleString()} ${total === 1 ? 'file' : 'files'}`}</span>
    {current?.needsOpenUsd && <button type="button" onClick={() => openComponent('openUsd')}
      data-help="Open the Binary USD support card in Components to prepare this USD workflow.">Install Binary USD support</button>}
    {plan && plan.formats.length > 0 && <details className="cleaner-plan">
      <summary>Planned outputs · {plan.candidates} eligible for checks · {plan.blocked} blocked</summary>
      <p>Known input size {formatBytes(plan.knownInputBytes)}. Verified Saver limit {formatBytes(plan.verifiedBatchLimit)} per batch.</p>
      <ul>
        {plan.formats.map(format => <li key={format.input}>
          <strong>{format.input}{format.output ? ` → ${format.output}` : ''}</strong>
          {format.candidates > 0 && <span>{format.candidates} to check. {format.warning}</span>}
          {Object.entries(format.reasons ?? {}).map(([reason, count]) => <span key={reason}>{count} blocked. {reason}.</span>)}
        </li>)}
      </ul>
      {plan.candidates > 0 && <p>Rebuilt files lose their original signatures and embedded C2PA Content Credentials.</p>}
    </details>}
    {!running && !legacy && current?.last && <span>
      Last run · {current.last.cleaned} completed · {current.last.failed - (current.last.partial ?? 0)} blocked · {current.last.partial ?? 0} partial
    </span>}
    {running && status.cleaning && <WorkflowProgress state={status.state} progress={status.cleaning} label="Metadata cleaning progress" />}
    {!running && status?.detail && <span role={status.state === 'error' ? 'alert' : 'status'}>{status.detail}</span>}
  </div>;
}

export function EditorRenderProgress({ status, sourceVersion, showError = true }: {
  status?: WorkflowStatus; sourceVersion: string; showError?: boolean;
}) {
  if (!status?.render || status.sourceVersion !== sourceVersion || status.state === 'done') return null;
  if (status.state === 'error') return showError ? <p className="live-editor-error" role="alert">{status.detail}</p> : null;
  return <WorkflowProgress label="Render progress" state={status.state} progress={status.render} />;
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
        <select value={String(mode)} onChange={event => save({ compressionMode: event.currentTarget.value })}>
          <option value="files">Individual files</option>
          <option value="archive">Archive</option>
        </select>
      </label>
      {mode === 'archive' && <>
        <label>Container
          <select value={String(settings.archiveFormat ?? 'zip')} onChange={event => save({ archiveFormat: event.currentTarget.value })}>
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
        <select value={String(settings.profile ?? 'balanced')} onChange={event => save({ profile: event.currentTarget.value })}>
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
