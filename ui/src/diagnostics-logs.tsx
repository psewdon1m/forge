
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ArrowDownToLine, BookOpen, ChevronLeft, ChevronRight, Copy, RotateCw, Trash2, X } from 'lucide-react';
import { formatBytes } from './byte-size';
import type { Notify } from './notifications';
import type { LogLevel, LogStorage, LogsCursor, LogsHealth, LogsMaintenance, LogsPage, LogsRow } from './project-api';
import { ProjectDialog } from './project-chrome';
import { monitorLabels } from './monitor-labels';

export const aiLogQuery = 'component:ai workspace';
export const metadataLogQuery = 'component:metadata';
export const linkInspectionLogQuery = 'component:link inspection';
export const frameworkLogQuery = 'component:framework';
export const schematicLogQuery = 'component:schematic';
export const filesLogQuery = 'component:files';
export const terminalLogQuery = 'component:terminal';
export const indicatorLogQuery = 'component:indicator';
export const canvasLogQuery = 'component:canvas';
export const templatesLogQuery = 'component:templates';
export const projectSetupLogQuery = 'component:project setup';
export const documentationLogQuery = 'component:documentation';
export const cinemaLogQuery = 'component:cinema';
export const practiceLogQuery = 'component:practice';
export const clipboardImageLogQuery = 'Copy image to clipboard';
export const componentsLogQuery = 'component:components';
export const updatesLogQuery = 'component:updates';
export const privacyLogQuery = 'component:privacy';
export const pipelineLogQuery = 'component:pipeline';
export const imageScopesLogQuery = 'component:image scopes';
const editorLogQuery = 'component:editor';
const cleanerModes = { balance: 'Balance', full: 'Full', safe: 'Safe', uncompromising: 'Uncompromising' } as const;
export const shortcutFilters = [
  { label: 'Editor', query: editorLogQuery, help: 'Show video renders and problems saving photo or video adjustments.' },
  { label: 'Documentation', query: documentationLogQuery, help: 'Show snapshot settings, exports, path conflicts, restores and missing file recovery.' },
  { label: 'Project Setup', query: projectSetupLogQuery, help: 'Find starter file and SSH key creation attempts. Match successful events to .history by reference. Key names and contents stay private.' },
  { label: 'Templates', query: templatesLogQuery, help: 'Find saves, insertions and deletions in both libraries. Preview motion and canceled drops create no insertion event.' },
  { label: 'AI Workspace', query: aiLogQuery, help: 'Find model checks, Development revisions, RAG indexing, Research answers, Agent tools and project policy changes.' },
  { label: 'Agents', query: 'component:agents', help: 'Review Codex, Antigravity and Local MCP decisions, agent actions and workflow runs.' },
  { label: 'Terminal', query: terminalLogQuery, help: 'Trace Python runs, stops and failures by pulse. Console output stays in Terminal.' },
  { label: 'Indicator', query: indicatorLogQuery, help: 'Find incoming signals that lit an Indicator. Search by reference to trace the same pulse.' },
  { label: 'Canvas', query: canvasLogQuery, help: 'Find committed canvas edits, including insertions, moves, group membership changes and transfers between Space and Schematic.' },
  { label: 'Schematic', query: schematicLogQuery, help: 'Show Schematic graph edits, transfers from Space and PDF and JSON activity.' },
  { label: 'Cinema', query: cinemaLogQuery, help: 'Show captures, ZIP exports, hard reloads, and playback or frame capture failures.' },
  { label: 'Files', query: filesLogQuery, help: 'Show imports, Copy image results, and failures opening HTML previews.' },
  { label: 'Framework', query: frameworkLogQuery, help: 'Show Framework imports, Auto Mask, workspace saves and frame exports.' },
  { label: 'Link Inspection', query: linkInspectionLogQuery, help: 'Find local checks, visits, QR scans, catalog and repository checks, approvals and cancellations. Search by the reference in project history.' },
  { label: 'Metadata', query: metadataLogQuery, help: 'Show Metadata Inspection, Cleaner and runtime events.' },
  { label: 'Components', query: componentsLogQuery, help: 'Show downloadable component operations and preparation of the built-in components.' },
  { label: 'Pipeline', query: pipelineLogQuery, help: 'Show batch runs, preview and sample read failures, and monitor backend decisions in Pipeline.' },
  { label: 'Web', query: 'component:web', help: 'Show VLESS connection changes for Web and Sources and hard reloads in Web.' },
  { label: 'Research', query: 'component:research', help: 'Show research answers, evidence extraction, findings, measurements and legacy transcription events.' },
  { label: 'Practice', query: practiceLogQuery, help: 'Show creation and saves for Typing Trainer. Exercise text and answers stay out of Logs.' },
  { label: 'Image scopes', query: imageScopesLogQuery, help: 'Show failed sample reads, monitor backend decisions and measurement failures on Space.' },
  { label: 'Updates', query: updatesLogQuery, help: 'Show Stable request limits, release verification and update preparation events.' },
] as const;

export const editorRenderLogQuery = 'Render Editor video';

const clock = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23',
});
const date = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: '2-digit' });
const fullTime = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit',
  second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23', timeZoneName: 'short',
});
const levels: LogLevel[] = ['debug', 'info', 'warning', 'error'];
const names: Record<LogLevel | 'all', string> = {
  all: 'All', debug: 'Debug', info: 'Info', warning: 'Warning', error: 'Error',
};
const triggers = {
  agent: 'Agent', manual: 'Manual', 'signal-button': 'Signal Button', 'scheduled-date': 'Scheduled date', 'scheduled-interval': 'Scheduled interval',
  'timer-once': 'One-shot timer', 'timer-repeat': 'Repeating timer',
} satisfies Record<NonNullable<NonNullable<LogsRow['details']>['trigger']>, string>;
const renderBackends = {
  'nvenc-cuda': 'NVIDIA NVENC · CUDA decoding', nvenc: 'NVIDIA NVENC · CPU decoding',
  'cpu-cuda': 'CPU encoding · CUDA decoding', cpu: 'CPU encoding and decoding',
};
const numbers = new Intl.NumberFormat();
const pageSize = 50;

function duration(ms?: number) {
  if (ms === undefined) return '—';
  if (ms < 1000) return numbers.format(ms) + ' ms';
  if (ms < 60_000) return numbers.format(Math.round(ms / 100) / 10) + ' s';
  const seconds = Math.round(ms / 1000);
  return Math.floor(seconds / 60) + ' min ' + seconds % 60 + ' s';
}

function Level({ value }: { value: LogLevel }) {
  return <span className="logs-level" data-level={value}><span aria-hidden />{names[value]}</span>;
}

function EventDetails({ row, onClose }: { row: LogsRow; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const info = row.details;
  const layoutExport = row.component === 'Framework' && row.action === 'workflow-step' && info?.operation !== 'layoutAutoMask';
  const collection = info?.operation === 'aiLive' || info?.operation === 'aiIndex';
  const svgRender = info?.operation === 'layoutRenderFrames';
  const cleaningMode = info?.cleaningMode ?? (info?.operation === 'metadataCleanerSafe' ? 'safe'
    : info?.operation === 'metadataCleanerUncompromising' ? 'uncompromising' : undefined);
  const fields = [
    ['Local time', fullTime.format(row.occurredAt)],
    ['UTC', new Date(row.occurredAt).toISOString()],
    ['Component', row.component],
    ['Result', row.outcome],
    ['Duration', info?.durationMs === undefined ? undefined : duration(info.durationMs)],
    ['Trigger', info?.trigger ? triggers[info.trigger] : undefined],
    ['Video processing', info?.renderBackend && renderBackends[info.renderBackend]],
    ['Fallback', info?.renderFallback ? 'A different GPU or CPU path was used.' : undefined],
    ['Project UUID', row.targetId],
    ['Node UUID', info?.nodeId],
    [collection ? 'Collection revision' : 'Revision', info?.revision],
    ['Monitor', info?.monitorKind && monitorLabels[info.monitorKind]],
    ['Group memberships updated', info?.groupsChanged],
    ['Cleaning mode', cleaningMode && cleanerModes[cleaningMode]],
    [row.component === 'Link Inspection' ? 'Links checked' : collection ? 'Sources' : row.component === 'Documentation' ? 'Files reconnected' : layoutExport ? svgRender ? 'Files published' : 'Files exported' : 'Completed', info?.completed],
    [collection ? 'Coverage gaps' : row.component === 'Documentation' ? 'Missing files' : layoutExport ? 'Jobs failed' : 'Failed', info?.failed],
    ['App version', row.appVersion],
    ['Actor', row.actor],
    ['Transport', row.transport],
    ['Command', info?.operation ?? row.action],
    ['Stage', row.context?.stage],
    ['Update code', row.context?.code],
    ['HTTP status', row.context?.http?.status],
    ['HTTP host', row.context?.http?.endpoint],
    ['Full check available after', row.context?.retryAfterSeconds === undefined ? undefined
      : fullTime.format(row.occurredAt + row.context.retryAfterSeconds * 1000)],
    ['Installed version verification', row.context?.installedVersionVerified === undefined ? undefined
      : row.context.installedVersionVerified ? 'Confirmed against the signed public release' : 'Full Stable check deferred'],
    ['Event UUID', row.id],
    ['Reference', row.correlationId],
  ];
  return <aside className="logs-details" aria-label="Event details">
    <div className="logs-details-head">
      <Level value={row.severity} />
      <div className="logs-details-actions">
        <button type="button" onClick={() => {
          void navigator.clipboard?.writeText(row.correlationId).then(() => setCopied(true), () => setCopied(false));
        }}><Copy size={14} aria-hidden />{copied ? 'Reference copied' : 'Copy reference'}</button>
        <button type="button" className="logs-icon" aria-label="Close event details" onClick={onClose}><X size={16} /></button>
      </div>
    </div>
    <h2>{row.summary}</h2>
    {row.error && <div className="logs-error-detail" data-level={row.severity}>
      <code>{row.error.code}</code>
      {row.error.message && <p>{row.error.message}</p>}
    </div>}
    <dl className="logs-facts">
      {fields.map(([label, value]) => value != null && <div key={label}>
        <dt>{label}</dt><dd>{value}</dd>
      </div>)}
    </dl>
  </aside>;
}

function LogStorageDialog({ stats, busy, onClose, onUpdate }: {
  stats?: LogStorage; busy: boolean; onClose: () => void; onUpdate: () => void;
}) {
  const [days, setDays] = useState(stats?.retentionDays ?? 30);
  const [storage, setStorage] = useState(stats);
  const [pending, setPending] = useState<LogsMaintenance['action']>();
  const [message, setMessage] = useState<{ error: boolean; text: string }>();
  async function clean(action: LogsMaintenance) {
    if (pending || !window.forge) return;
    setPending(action.action);
    setMessage(undefined);
    try {
      const reply = await window.forge.project.cleanLogs(action);
      if (!reply.ok) setMessage({ error: true, text: reply.error.message });
      else if (reply.value) {
        setStorage(reply.value.storage);
        const { removedEvents, reclaimedBytes } = reply.value;
        setMessage({ error: false, text: numbers.format(removedEvents) + (removedEvents === 1 ? ' event removed' : ' events removed') + ' · ' + formatBytes(reclaimedBytes) + ' reclaimed' });
        onUpdate();
      } else setMessage({ error: false, text: 'Cleanup canceled.' });
    } catch {
      setMessage({ error: true, text: 'Could not confirm the cleanup.' });
    } finally {
      setPending(undefined);
    }
  }

  return <ProjectDialog title="Log storage" onClose={() => { if (!pending) onClose(); }}>
    <div className="logs-storage-body">
      {storage && <dl className="logs-facts">
        <div><dt>On disk</dt><dd>{formatBytes(storage.bytes)}</dd></div>
        <div><dt>Events retained</dt><dd>{numbers.format(storage.eventCount)} / {numbers.format(storage.maxEvents)}</dd></div>
        <div><dt>Disk budget</dt><dd>{Math.round(storage.maxBytes / (1024 * 1024))} MiB</dd></div>
      </dl>}
      <div className="logs-retention">
        <label>Keep logs
          <select value={days} onChange={event => setDays(Number(event.currentTarget.value))} disabled={!!pending || busy}>
            {[7, 14, 30].map(value => <option value={value} key={value}>{value} days</option>)}
          </select>
        </label>
        <button type="button" disabled={!!pending || busy || days === storage?.retentionDays}
          data-help="Save this retention period and remove events older than the selected limit."
          onClick={() => { void clean({ action: 'retention', days }); }}>
          {pending === 'retention' ? 'Applying…' : 'Apply'}
        </button>
      </div>
      <p>Forge removes expired events automatically and rotates logs at their storage limits.</p>
      {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
      <div className="file-actions">
        <button type="button" disabled={!!pending || busy} onClick={() => { void clean({ action: 'prune' }); }}>
          <RotateCw size={14} aria-hidden />{pending === 'prune' ? 'Cleaning…' : 'Clean now'}
        </button>
        <button type="button" className="logs-clear" disabled={!!pending || busy} onClick={() => { void clean({ action: 'clear' }); }}>
          <Trash2 size={14} aria-hidden />{pending === 'clear' ? 'Clearing…' : 'Clear logs…'}
        </button>
        <button type="button" disabled={!!pending} onClick={onClose}>Done</button>
      </div>
    </div>
  </ProjectDialog>;
}

export function LogStorageSettings({ busy, onOpenLogs }: { busy: boolean; onOpenLogs: () => void }) {
  const api = window.forge?.project;
  const [stats, setStats] = useState<LogStorage>();
  const [revision, refresh] = useState(0);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!api) return;
    let current = true;
    void api.logsPage({ before: null, limit: 1 }).then(reply => {
      if (!current) return;
      if (reply.ok) {
        setStats(reply.value.storage);
        setError('');
      } else setError(reply.error.message);
    }).catch(() => { if (current) setError('Could not read log storage.'); });
    return () => { current = false; };
  }, [api, revision]);
  return <section className="panel" aria-labelledby="settings-diagnostics">
    <h2 id="settings-diagnostics">Diagnostics</h2>
    <p>Set automatic retention or clean up local diagnostic logs.</p>
    {stats && <p className="settings-storage-summary">{formatBytes(stats.bytes)} on disk · {stats.retentionDays} days retention</p>}
    {error && <p role="alert">{error}</p>}
    <div className="backup-actions">
      <button type="button" disabled={busy || !api} onClick={() => setOpen(true)}>Manage log storage</button>
      <button type="button" onClick={onOpenLogs}>Open logs</button>
    </div>
    {open && <LogStorageDialog stats={stats} busy={busy} onClose={() => setOpen(false)} onUpdate={() => refresh(value => value + 1)} />}
  </section>;
}

export function DiagnosticsLogs({ initialQuery, onQueryChange, backRef, health, busy, onOpenGuide, notify, onDetail }: {
  onDetail: (title?: string) => void;
  initialQuery: string; onQueryChange: (query: string) => void; backRef: RefObject<(() => boolean) | undefined>;
  health: LogsHealth; busy: boolean; onOpenGuide: () => void; notify: Notify;
}) {
  const api = window.forge?.project;
  const section = useRef<HTMLElement>(null);
  const [cursors, setCursors] = useState<(LogsCursor | null)[]>([null]);
  const before = cursors.at(-1) ?? null;
  const [revision, refresh] = useState(0);
  const [level, setLevel] = useState<LogLevel | 'all'>('all');
  const query = initialQuery;
  const [page, setPage] = useState<LogsPage>();
  const [notice, setNotice] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(Boolean(api));
  const [exporting, setExporting] = useState(false);
  const [storage, setStorage] = useState(false);
  const [selected, setSelected] = useState<LogsRow>();

  // The title-bar path can change the query while an event or an older page is open.
  useLayoutEffect(() => {
    section.current?.closest('main')?.scrollTo(0, 0);
    setSelected(undefined);
    setCursors([null]);
    setPage(undefined);
  }, [query, level]);

  useLayoutEffect(() => {
    onDetail(selected?.summary);
    return () => onDetail(undefined);
  }, [onDetail, selected]);
  const inspecting = useRef(false);
  inspecting.current = Boolean(selected);

  useEffect(() => {
    if (!api) return;
    let current = true;
    let pending = false;
    let followup = false;
    let loaded = false;
    let timer: number | undefined;
    const keepCurrentView = () => !before &&
      (inspecting.current || (section.current?.closest('main')?.scrollTop ?? 0) > 80);
    async function read(inBackground = false) {
      if (!api || document.hidden || !current) return;
      if (inBackground && keepCurrentView()) { setNotice(true); return; }
      if (pending) { followup = true; return; }
      pending = true;
      try {
        const answer = await api.logsPage({ before, level: level === 'all' ? undefined : level, query: query.trim(), limit: pageSize });
        if (!current || document.hidden) return;
        if (!answer.ok) { setError(answer.error.message); return; }
        if (inBackground && keepCurrentView()) { setNotice(true); return; }
        loaded = true;
        setError('');
        setPage(answer.value);
        setNotice(false);
      } catch {
        if (current) setError('Could not read Forge diagnostics.');
      } finally {
        pending = false;
        if (current) {
          setLoading(false);
          if (followup) { followup = false; changed(); }
        }
      }
    }

    function changed() {
      if (!current || before || document.hidden) return;
      if (keepCurrentView()) { setNotice(true); return; }
      // Coalesce bursts while keeping the newest page current.
      if (timer !== undefined) return;
      timer = window.setTimeout(() => { timer = undefined; void read(true); }, 350);
    }
    setLoading(true);
    setNotice(false);
    timer = window.setTimeout(() => { timer = undefined; void read(); }, query ? 200 : 0);
    const unsubscribe = api.onLogsChanged(changed);
    const visible = () => { if (!document.hidden) void read(loaded); };
    document.addEventListener('visibilitychange', visible);
    return () => {
      current = false;
      window.clearTimeout(timer);
      unsubscribe();
      document.removeEventListener('visibilitychange', visible);
    };
  }, [api, before, level, query, revision]);

  function navigate(next: (LogsCursor | null)[]) {
    section.current?.closest('main')?.scrollTo(0, 0);
    setSelected(undefined);
    setCursors(next);
    refresh(value => value + 1);
  }

  useLayoutEffect(() => {
    backRef.current = () => {
      if (selected) setSelected(undefined);
      else if (cursors.length > 1) navigate(cursors.slice(0, -1));
      else return false;
      return true;
    };
    return () => { backRef.current = undefined; };
  }, [backRef, cursors, selected]);

  async function archive() {
    if (!api || exporting) return;
    setExporting(true);
    notify('Export logs', 'running');
    try {
      const reply = await api.exportLogs();
      if (!reply.ok) {
        const reference = reply.error.correlationId ? ' Reference ' + reply.error.correlationId + '.' : '';
        notify('Export logs', 'failed', reply.error.message + reference);
      } else if (reply.value) {
        notify('Export logs', 'success', 'Diagnostics archive saved.');
      } else notify('Export logs', 'canceled');
    } catch {
      notify('Export logs', 'failed', 'Could not confirm the diagnostics export.');
    } finally {
      setExporting(false);
    }
  }

  const storageInfo = page?.storage;
  const pager = <nav className="logs-pager" aria-label="Log pages">
    {cursors.length > 1 && <button type="button" disabled={loading} onClick={() => navigate([null])}>Latest events</button>}
    {cursors.length > 1 && <button type="button" disabled={loading} onClick={() => navigate(cursors.slice(0, -1))}><ChevronLeft size={14} /> Newer</button>}
    {page?.older && <button type="button" disabled={loading} onClick={() => navigate([...cursors, page.older])}>
      Older <ChevronRight size={14} />
    </button>}
  </nav>;

  const currentQuery = query.trim().toLowerCase();
  return <section ref={section} className="diagnostics-log" aria-label="Application logs">
    <div className="logs-toolbar">
      <div className="logs-filters" role="group" aria-label="Severity">
        {(['all', ...levels] as const).map(value => <button type="button" key={value} aria-pressed={value === level}
          onClick={() => setLevel(value)}>{value === 'all' ? names.all : <Level value={value} />}</button>)}
      </div>
      <label className="logs-search">
        <input type="search" placeholder="Search events" aria-label="Search events" value={query} maxLength={96}
          data-help="Search by component, monitor name, event, error code, processing backend or copied reference."
          onChange={event => onQueryChange(event.currentTarget.value)} />
      </label>
      <div className="logs-actions">
        {shortcutFilters.map(filter => <button type="button" key={filter.query} aria-pressed={currentQuery === filter.query}
          data-help={filter.help} onClick={() => onQueryChange(currentQuery === filter.query ? '' : filter.query)}>
          {filter.label}
        </button>)}
        <button type="button" onClick={onOpenGuide}><BookOpen size={15} aria-hidden /> Logs guide</button>
        <button type="button" disabled={!api || busy} onClick={() => setStorage(true)}>Log storage</button>
        <button type="button" disabled={!api || exporting || busy} onClick={() => { void archive(); }}>
          <ArrowDownToLine size={15} aria-hidden /> {exporting ? 'Saving archive…' : 'Export ZIP'}
        </button>
      </div>
    </div>
    <div className="logs-status">
      <span>{storageInfo ? numbers.format(storageInfo.eventCount) + ' retained · ' + formatBytes(storageInfo.bytes) +
        ' on disk · ' + storageInfo.retentionDays + ' days' : loading ? 'Loading events…' : ''}</span>
      {notice && <button type="button" onClick={() => navigate([null])}><RotateCw size={14} aria-hidden /> Refresh latest</button>}
      {pager}
    </div>
    {(health.recordingIssue || page?.recordingIssue) && <p role="alert" className="logs-alert">Some events could not be recorded during this session.</p>}
    {(health.spaceLow || page?.spaceLow) && <p role="alert" className="logs-alert">The diagnostics drive has less than 64 MiB free.</p>}
    {!api && <p>Logs are available in the desktop app.</p>}
    {error && <p role="alert" className="logs-alert">{error} <button type="button" onClick={() => refresh(value => value + 1)}>Retry</button></p>}
    {page?.rows.length === 0 && !loading && !error && <p className="logs-empty">{query || level !== 'all' ? 'No matching events.' : 'No retained events.'}</p>}
    <div className={'logs-content' + (selected ? ' logs-content-inspecting' : '')}>
      {selected && <EventDetails key={selected.id} row={selected} onClose={() => setSelected(undefined)} />}
      {Boolean(page?.rows.length) && <table className="logs-table" aria-label="Log events" aria-busy={loading}>
        <thead><tr><th scope="col">Local time</th><th scope="col">Level</th><th scope="col">Event</th>
          <th scope="col">Component</th><th scope="col">Duration</th></tr></thead>
        <tbody>{page?.rows.map(row => <tr key={row.id} data-selected={row.id === selected?.id}>
          <td><time dateTime={new Date(row.occurredAt).toISOString()} className="logs-time">
            <span>{clock.format(row.occurredAt)}</span><small>{date.format(row.occurredAt)}</small>
          </time></td>
          <td><Level value={row.severity} /></td>
          <td><button type="button" className="logs-event" aria-pressed={row.id === selected?.id}
            onClick={() => setSelected(row.id === selected?.id ? undefined : row)}>
            <strong>{row.summary}</strong>
            {row.error && row.outcome !== 'denied' && <small>{row.error.code}</small>}
            {!row.error && row.outcome === 'canceled' && <small>Canceled</small>}
            {row.outcome === 'denied' && <small>Denied</small>}
          </button></td>
          <td>{row.component}</td>
          <td>{duration(row.details?.durationMs)}</td>
        </tr>)}</tbody>
      </table>}
    </div>
    {storage && <LogStorageDialog stats={storageInfo} busy={busy} onClose={() => setStorage(false)} onUpdate={() => navigate([null])} />}
  </section>;
}
