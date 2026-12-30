import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Globe, ShieldCheck } from 'lucide-react';
import type { LinkInspectionInput, LinkInspectionReport, LinkLevel, LinkOrigin, LinkReport, LinkOperation } from './project-api';

const statuses = { green: 'No local warnings', yellow: 'Review required', red: 'Blocked' };
const tabs = ['Overview', 'Address', 'Redirects', 'Page', 'Network', 'Findings', 'Add-on', 'Repository'] as const;
const tabHelp = {
  Overview: 'Review the verdict, host and inspection coverage.',
  Address: 'Compare the original address and its parsed host. The address may contain private values.',
  Redirects: 'Review the redirect chain recorded during page inspection.',
  Page: 'Review page features observed in the isolated session.',
  Network: 'Check requests and blocked destinations during page inspection.',
  Findings: 'Read the reasons for the verdict and the detected risks.',
  'Add-on': 'Compare the page and catalog without installing the extension.',
  Repository: 'Review files at a selected revision without running code.',
};

export function LinkDecision({ report, onOpen, onCancel, onInspect }: {
  report: LinkReport; onOpen: () => void; onCancel: () => void; onInspect?: () => void;
}) {
  return <div className="site-decision link-decision" data-level={report.level} role="alert">
    <p><strong>{statuses[report.level]} · {report.host || 'Unknown host'}</strong>
      {report.unicode !== report.host && <span> · {report.unicode}</span>}</p>
    {report.findings.map(item => <p key={item.message}>{item.message}</p>)}
    {report.targets.length > 0 && <p>Possible destination · {report.targets.join(' · ')}</p>}
    {report.level === 'yellow' && <button type="button" onClick={onOpen}>Open once</button>}
    {onInspect && <button type="button" onClick={onInspect}>Open in Link Inspection</button>}
    <button type="button" data-help="Close this warning without opening the address." onClick={onCancel}>Cancel</button>
  </div>;
}

export function LinkCard({ report }: { report?: LinkInspectionReport }) {
  const rows = report?.rows ?? [];
  if (!rows.length) return <div className="card-preview">Connect or enter a link</div>;
  return <section className="card-preview link-summary">
    {rows.length === 1 ? <><strong>{rows[0].host || 'Unknown host'}</strong>
      <span data-level={rows[0].level}>{statuses[rows[0].level]} · {rows[0].findings.length} findings</span></>
      : <><strong>{rows.length} links</strong>
        {(['green', 'yellow', 'red'] as const).map(level => <span key={level} data-level={level}>
          {statuses[level]} · {rows.filter(row => row.level === level).length}</span>)}</>}
    <span>{rows.filter(row => row.coverage === 'Page').length} pages inspected</span>
  </section>;
}

function pathLabel(raw: string) {
  try {
    const url = new URL(raw);
    return url.pathname.split('/').map(segment => !segment || /^(?:firefox|addon|downloads|file|issues|releases|tree|blob|pull|search)$/i.test(segment)
      ? segment : '…').join('/') + (url.search ? '?…' : '') + (url.hash ? '#…' : '');
  } catch { return 'Invalid address'; }
}

function Details({ row, raw, tab, event, select, run }: {
  row: LinkReport; raw: string; tab: typeof tabs[number]; event?: number;
  select: (name: typeof tabs[number], id?: number) => void; run: (operation: LinkOperation, revision?: string) => void;
}) {
  const [revision, setRevision] = useState('');
  const [networkFilter, setNetworkFilter] = useState('all');
  const [showRaw, setShowRaw] = useState(false);
  const selectedEvent = useRef<HTMLElement | null>(null);
  useEffect(() => { selectedEvent.current?.scrollIntoView({ block: 'nearest' }); }, [event]);
  const network = row.network ?? [];
  const actions = row.page?.actions ?? [];
  const groups = new Map<string, number[]>();
  for (const item of network) {
    const key = item.host + ' · ' + item.type;
    const group = groups.get(key) ?? [0, 0, 0, 0];
    group[0]++;
    if (item.blocked) group[1]++;
    if (item.status) group[2]++;
    if (item.transport === 'failed') group[3]++;
    groups.set(key, group);
  }
  if (tab === 'Address') return <>
    <dl className="link-details">
      <dt>Address</dt><dd>{row.host}{pathLabel(raw)}</dd>
      <dt>Host · ASCII</dt><dd>{row.host || '—'}</dd>
      <dt>Host · Unicode</dt><dd>{row.unicode || '—'}</dd>
      <dt>Expected host</dt><dd>{row.expected || '—'}</dd>
      <dt>Mismatch</dt><dd>{row.matches?.join(' · ') || '—'}</dd>
      <dt>Scheme / port</dt><dd>{row.scheme} {row.port}</dd>
      <dt>Query fields</dt><dd>{row.queryCount ?? 0}</dd>
      <dt>Fragment</dt><dd>{row.fragment ? 'Present · available to page scripts' : 'None'}</dd>
      <dt>Possible destinations</dt><dd>{row.targets.join(' · ') || '—'}</dd>
      {row.object && <><dt>Object</dt><dd>{row.object.kind} · {row.object.name}</dd></>}
    </dl>
    <button data-help="Reveal or hide the original address in this session. It may contain private values." onClick={() => setShowRaw(!showRaw)}>{showRaw ? 'Hide original' : 'Show original'}</button>
    {showRaw && <p>{raw}</p>}
  </>;
  if (tab === 'Page') return row.page ? <>
    <div className="link-page-summary">
      {row.image && <img className="link-image" src={row.image} alt="Isolated page capture" />}
      <dl className="link-details">
        <dt>Links</dt><dd>{row.page.links} · {row.page.unique} unique · {row.page.hosts} hosts</dd>
        <dt>Forms / fields</dt><dd>{row.page.forms} / {row.page.fields}</dd>
        <dt>Recipients</dt><dd>{row.page.actionHosts.join(' · ') || '—'}</dd>
        <dt>Passwords / codes</dt><dd>{row.page.passwords} / {row.page.codes}</dd>
        <dt>Scripts / frames</dt><dd>{row.page.scripts} / {row.page.frames}</dd>
        <dt>Download attributes</dt><dd>{row.page.downloads}</dd>
        <dt>Observed</dt><dd>{row.page.snapshots.map(s => s.ms + ' ms').join(' · ')}</dd>
        <dt>Frames read</dt><dd>{row.page.snapshots.at(-1)?.readFrames ?? 0} of {row.page.frames}</dd>
        {row.page.documentation && <><dt>Commands</dt><dd>Documentation or code example</dd></>}
        <dt>QR</dt><dd>{row.qr ? row.qr.hosts.join(' · ') + (row.qr.sameObject ? ' · Same object' : ' · Review target') :
          <button onClick={() => run('qr')}>Read QR locally</button>}</dd>
      </dl>
    </div>
    <h3>Actions</h3>
    {actions.map((item, index) => <div className="link-line" key={index}>
      <strong>{item.role} {item.fileType?.toUpperCase()}</strong>
      <span>{item.host}{item.target ? ' → ' + item.target + ' · unconfirmed' : ''}</span>
      <span>{item.count} · {item.first} ms</span>
    </div>)}
  </> : <p>No page content available.</p>;
  if (tab === 'Redirects') return <>
    <p>Last committed host · {row.finalHost || 'Unknown'}</p>
    <ul className="link-events">{row.redirects?.map(item => <li key={item.id} data-level={item.blocked ? 'red' : undefined}>
      <button data-help="Show the request associated with this redirect." onClick={() => select('Network', item.id)}>Request {item.id}</button>
      Redirect · {item.host} · {item.kind} {item.status || ''} · {item.blocked ? 'Blocked' : item.committed ? 'Committed' : 'Attempted'}
    </li>)}</ul>
  </>;
  if (tab === 'Network') return <>
    <div className="link-controls">
      <select aria-label="Network filter" data-help="Filter recorded attempts by blocked requests or transport failures. Totals cover all attempts." value={networkFilter} onChange={e => setNetworkFilter(e.target.value)}>
        <option value="all">All requests</option><option value="blocked">Blocked</option><option value="failed">Failed</option>
      </select>
      {row.networkSummary && <span>{row.networkSummary.attempts} attempts · {row.networkSummary.blocked} blocked · {row.networkSummary.dropped} omitted</span>}
    </div>
    <details><summary>By host and resource</summary>
      {[...groups].map(([key, counts]) => <p key={key}>{key} · {counts[0]} attempts · {counts[1]} blocked · {counts[2]} responses · {counts[3]} errors</p>)}
    </details>
    <ul className="link-events">{network.filter(item => item.id === event || networkFilter === 'all' ||
      (networkFilter === 'blocked' ? item.blocked : item.transport === 'failed')).map(item =>
      <li key={item.id} ref={item.id === event ? node => { selectedEvent.current = node; } : undefined} data-level={item.blocked ? 'red' : undefined} data-selected={item.id === event}>
        <strong>#{item.id} · {item.host || 'Unknown host'} · {item.type}</strong>
        <span>{item.method} · {item.transport} · {item.reason || 'Allowed'} · {item.status || item.error || '—'}</span>
        <span>{item.elapsed} ms · {item.relation} · {item.initiator ?? 'unknown'}{item.cached ? ' · Cache' : ''}</span>
        {item.match && <span>{item.source} → {item.field} · {item.match} match</span>}
        {row.findings.some(f => f.events?.includes(item.id)) && <button data-help="Open the finding linked to this request." onClick={() => select('Findings', item.id)}>Show finding</button>}
      </li>)}</ul>
  </>;
  if (tab === 'Add-on') return <>
    <h3>{row.object?.name}</h3>
    <button onClick={() => run('catalog')}>Inspect add-on</button>
    {row.catalog && <dl className="link-details">
      <dt>Catalog</dt><dd>{row.catalog.publisher} · {row.catalog.version} · File {row.catalog.fileId} · {row.catalog.size} bytes</dd>
      <dt>Package link</dt><dd>{row.catalog.matches ? 'Matches catalog' : row.catalog.identityConflict ? 'Different file ID' : 'Unconfirmed'}</dd>
      <dt>Firefox button</dt><dd>{row.catalog.publicObjectMatch == null ? 'Unknown' : row.catalog.publicObjectMatch ? 'Matches object' : 'Different object'}</dd>
      <dt>Permissions</dt><dd>{[...row.catalog.permissions, ...row.catalog.hostPermissions].join(' · ') || '—'}</dd>
      <dt>Optional</dt><dd>{row.catalog.optional.join(' · ') || '—'}</dd>
      <dt>Declared collection</dt><dd>{row.catalog.declaredCollection.join(' · ') || 'Unknown'}</dd>
      <dt>Scope</dt><dd>{row.catalog.broadScope ? 'Broad site access' : 'See permissions'}</dd>
      <dt>Observed behavior</dt><dd>Unknown · Package bytes and signature unchecked</dd>
    </dl>}
  </>;
  if (tab === 'Repository') return <>
    <h3>{row.object?.name}</h3>
    <div className="link-controls">
      <input aria-label="Revision" data-help="Enter a public branch, tag or commit ID. Forge reads selected files from the resolved commit." placeholder={row.object?.ref || 'Default branch'} value={revision} maxLength={128}
        onChange={e => setRevision(e.target.value)} />
      <button onClick={() => run('repository', revision)}>Inspect repository</button>
    </div>
    {row.repository && <>
      <p>{row.repository.revision} · {row.repository.partial ? 'Partial' : 'Complete for selected files'}</p>
      <p>{row.repository.links} README links · {row.repository.codeLinks} only in code · {row.repository.hooks} declared hooks · {row.repository.commands} commands</p>
      {row.repository.files.map(file => <div className="link-line" key={file.path}>
        <strong>{file.path}</strong><span>{file.client} · {file.hooks.join(' · ')}</span><span>{file.commands} commands</span>
      </div>)}
      <p>Declarations only · No code executed</p>
    </>}
  </>;
  return <>
    {tab === 'Overview' && <dl className="link-details">
      <dt>Checked</dt><dd>{new Date(row.checked).toLocaleString()}</dd>
      <dt>Coverage</dt><dd>{row.coverage === 'Local' ? (row.catalog || row.repository ? 'Address and public object metadata' : 'Address only · no network requests') : row.coverage}</dd>
      {row.httpStatus && <><dt>Response</dt><dd>HTTP {row.httpStatus} · {row.mime}</dd></>}
      {row.finalHost && <><dt>Final host</dt><dd>{row.finalHost}</dd></>}
      {row.steps?.map(item => <div key={item.stage}><dt>{item.stage}</dt>
        <dd>{item.state} · {item.count} observed{item.omitted ? ' · ' + item.omitted + ' omitted' : ''} {item.reason}</dd></div>)}
      {actions.filter(item => ['file', 'browser', 'wrapper'].includes(item.role)).map((item, i) =>
        <div key={i}><dt>{item.role} {item.fileType?.toUpperCase()}</dt><dd>{item.host}{item.target && ' → ' + item.target}</dd></div>)}
    </dl>}
    {row.findings.length ? row.findings.map((item, index) => <article key={index} ref={event && item.events?.includes(event) ? node => { selectedEvent.current = node; } : undefined} className="link-finding" data-selected={!!event && item.events?.includes(event)}>
      <strong data-level={item.level}>{item.category} · {item.level} · {item.confidence} confidence</strong>
      <p>{item.message}</p>
      <div className="link-controls">{item.events?.map(id => <button key={id} data-help="Show this request, its decision and transport stage." onClick={() => select('Network', id)}>Request {id}</button>)}</div>
    </article>) : <p>No warnings in the checks completed.</p>}
  </>;
}

export function LinkInspectionPlain({ projectId, targetId, result, saved, initial, origin, busy, onSave }: {
  projectId: string; targetId: string; result?: LinkInspectionInput; saved?: LinkInspectionReport;
  initial?: string; origin?: LinkOrigin; busy: boolean;
  onSave: (data: LinkInspectionInput) => Promise<boolean>;
}) {
  const api = window.forge?.project;
  const [address, setAddress] = useState(initial ?? (result?.rows[0]?.source === 'manual' ? result.urls[0] : ''));
  const [expected, setExpected] = useState(result?.rows[0]?.expected ?? '');
  const [expectedObject, setExpectedObject] = useState('');
  const [checking, setChecking] = useState(false);
  const [selected, setSelected] = useState(0);
  const [filter, setFilter] = useState<LinkLevel | 'all'>('all');
  const [eventId, setEventId] = useState<number>();
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState<typeof tabs[number]>('Overview');
  const [error, setError] = useState('');
  const [phase, setPhase] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [fraction, setFraction] = useState(0);
  const active = useRef<string | undefined>(undefined);
  const linked = !!result?.rows[0] && result.rows[0].source !== 'manual';
  const data = result;
  const row = editing ? undefined : data?.rows[selected];
  const inputKey = data?.context;
  const stop = () => {
    if (active.current) void api?.cancelInspection(active.current);
    active.current = undefined;
    setPhase('');
  };
  const select = (name: typeof tabs[number], id?: number) => {
    setTab(name);
    setEventId(id);
  };
  useEffect(() => {
    setSelected(0);
    setEventId(undefined);
    setFilter('all');
    setTab('Overview');
    if (linked) { setEditing(false); setChecking(false); }
    return stop;
  }, [inputKey, linked]);
  useEffect(() => {
    if (!phase) return;
    const start = performance.now();
    const timer = window.setInterval(() => setElapsed((performance.now() - start) / 1000), 200);
    return () => window.clearInterval(timer);
  }, [Boolean(phase)]);
  const check = useEffectEvent(async (valid: () => boolean) => {
    if (!api || linked) return;
    const reply = await api.linkInspection({ projectId, targetId, address, expected: expected || undefined,
      expectedObject: expectedObject || undefined, origin });
    if (!valid()) return;
    if (!reply.ok) { setError(reply.error.message); setChecking(false); return; }
    if (reply.value.context !== saved?.context && (address || saved?.rows?.length)) {
      if (!await onSave(reply.value) && valid()) setError('The report could not be saved.');
    }
    if (valid()) { setEditing(false); setChecking(false); }
  });
  useEffect(() => {
    if (linked || (!editing && (!address || address === result?.urls[0]))) return;
    let valid = true;
    setChecking(true);
    const timer = setTimeout(() => void check(() => valid).catch(() => {
      if (valid) { setError('The local check could not finish.'); setChecking(false); }
    }), 240);
    return () => { valid = false; clearTimeout(timer); };
  }, [address, expected, expectedObject, linked, editing, projectId, targetId]);
  function edit(value: string, update: (text: string) => void) {
    stop();
    setEditing(true);
    setError('');
    update(value);
  }
  async function run(operation: LinkOperation, revision?: string, indices = [selected]) {
    if (!api || !data || active.current) return;
    setError('');
    setFraction(0);
    setElapsed(0);
    setPhase('Checking');
    const next = { ...data, rows: [...data.rows], report: [...data.report] };
    let completed = 0;
    const unsubscribe = api.onInspectionProgress(event => {
      if (event.runId !== active.current) return;
      setPhase(event.phase);
      setFraction((completed + event.fraction) / indices.length);
    });
    let runId = '';
    try {
      for (const index of indices) {
        runId = active.current = crypto.randomUUID();
        const reply = await api.inspectPage({ projectId, targetId, index, sourceRevision: data.sourceRevision,
          context: data.context, operation, revision, address: data.urls[index], runId });
        if (active.current !== runId) return;
        if (!reply.ok) { setError(reply.error.message); return; }
        next.rows[index] = reply.value.row;
        next.report[index] = reply.value.report;
        completed++;
        if (!await onSave({ ...next, rows: [...next.rows], report: [...next.report] })) { setError('The report could not be saved.'); return; }
        if (reply.value.historyWarning) setError(reply.value.historyWarning);
        if (active.current !== runId) return;
        setFraction(completed / indices.length);
      }
    } catch { setError('Inspection could not finish.'); }
    finally {
      unsubscribe();
      if (active.current === runId) { active.current = undefined; setPhase(''); }
    }
  }
  const indices = data?.rows.flatMap((item, index) => item.level !== 'red' && (filter === 'all' || item.level === filter) ? [index] : []) ?? [];
  const objectTab = row?.object?.kind === 'addon' ? 'Add-on' : row?.object ? 'Repository' : '';
  return <section className="metadata-panel link-inspection" aria-label="Link Inspection">
    {!linked && <div className="link-controls">
      <input aria-label="Link address" data-help="Type or paste a URL. Forge checks changes locally, including the fragment. Inspect page asks before sending requests." value={address} onChange={e => edit(e.target.value, setAddress)}
        placeholder="https://example.com/" maxLength={4096} />
      <input aria-label="Expected host" data-help="Compare the exact host with the input, navigation attempts and final document." placeholder="Expected host" value={expected} maxLength={255}
        onChange={e => edit(e.target.value, setExpected)} />
      {address.startsWith('https://github.com/') && <input aria-label="Expected repository" data-help="Enter owner/repository to compare the expected GitHub project with the URL." placeholder="owner/repository"
        maxLength={140} value={expectedObject} onChange={e => edit(e.target.value, setExpectedObject)} />}
    </div>}
    {error && <p role="alert">{error}</p>}
    {checking && <span role="status">Checking address locally</span>}
    {phase && <div className="link-controls" role="status">
      <progress data-help="Progress across the selected pages. ETA estimates the time left from the current pace." max={1} value={fraction} aria-label="Inspection progress" />
      <span>{phase} · {Math.floor(elapsed)} s · ETA {fraction > 0 ? Math.ceil(elapsed * (1 - fraction) / fraction) + ' s' : '…'}</span>
      <button data-help="Cancel this operation and skip any remaining visits." onClick={stop}>Cancel</button>
    </div>}
    {data && row ? <div className={'metadata-result' + (data.rows.length > 1 ? ' metadata-has-sidebar' : '')}>
      {data.rows.length > 1 && <nav className="metadata-sidebar" aria-label="Links">
        <h3>{data.rows.length} links</h3>
        <select aria-label="Filter links" data-help="Show links by verdict. Inspect selected uses the visible green and yellow links." value={filter} onChange={event => { const level = event.target.value as typeof filter; setFilter(level); const index = data.rows.findIndex(r => level === 'all' || r.level === level); if (index >= 0) setSelected(index); }}>
          <option value="all">All</option>
          {(['green', 'yellow', 'red'] as const).map(level => <option key={level} value={level}>{statuses[level]}</option>)}
        </select>
        <ul>{data.rows.map((item, index) => (filter === 'all' || filter === item.level) && <li key={index}>
          <button aria-pressed={selected === index} data-level={item.level} onClick={() => { setSelected(index); select('Overview'); }}>
            <Globe size={14} /><span>{index + 1} · {item.host || 'Unknown host'} {pathLabel(data.urls[index])}</span>
          </button>
        </li>)}</ul>
      </nav>}
      <div className="metadata-inspector">
        <div className="metadata-hero">
          <div className="metadata-hero-media"><ShieldCheck size={32} data-level={row.level} /></div>
          <div className="metadata-hero-body"><strong className="metadata-hero-name">{row.host || 'Unknown host'}</strong>
            <span data-level={row.level}>{statuses[row.level]} · {row.findings.length} findings</span></div>
        </div>
        <div className="link-controls">
          <button disabled={busy || !!phase || row.level === 'red'} onClick={() => void run('visit')}>Inspect page</button>
          {data.rows.length > 1 && <button data-help="Request an isolated visit for each visible green or yellow link. Forge asks for each visit separately." disabled={busy || !!phase || !indices.length} onClick={() => void run('visit', undefined, indices)}>Inspect selected ({indices.length})</button>}
        </div>
        <div className="link-caption">{row.source === 'saved_transformed' ? 'Web · saved address, original parameters may be unavailable' : linked ? 'Connected source · saved address' : 'Manual address'} · {row.coverage} · {new Date(row.checked).toLocaleString()}</div>
        <div className="metadata-tabs">{tabs.filter(name => !['Add-on', 'Repository'].includes(name) || name === objectTab).map(name => <button key={name} data-help={tabHelp[name]} aria-pressed={tab === name} onClick={() => select(name)}>{name}</button>)}</div>
        <Details key={row.runId + tab} row={row} raw={data.urls[selected]} tab={tab} event={eventId} select={select} run={run} />
      </div>
    </div> : !editing && saved?.rows?.length ? <div className="metadata-inspector">
      <p>Saved report · Session details unavailable</p>
      {saved.rows.map((item, index) => <article className="link-finding" key={index}>
        <strong data-level={item.level}>{index + 1} · {item.host} · {statuses[item.level]}</strong>
        <p>{item.coverage} · {new Date(item.checked).toLocaleString()}</p>
        <span>{item.findings.join(' · ')}</span>
        {item.detail && <p>{item.detail.network.length} requests · {item.detail.findings.length} findings · {item.detail.finalHost}</p>}
      </article>)}
    </div> : !checking && <p className="metadata-message">Enter an address or connect Web, Sources or Pool.</p>}
  </section>;
}
