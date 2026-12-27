import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Globe, ShieldCheck } from 'lucide-react';
import type { LinkInspectionInput, LinkInspectionReport, LinkLevel, LinkOrigin, LinkReport } from './project-api';

const statuses = { green: 'No local warnings', yellow: 'Review required', red: 'Blocked' };
const tabs = ['Overview', 'Address', 'Redirects', 'Page', 'Network', 'Findings'] as const;
const tabHelp = {
  Overview: 'Review the verdict, host and inspection coverage.',
  Address: 'Compare the original address and its parsed host. The address may contain private values.',
  Redirects: 'Review the redirect chain recorded during page inspection.',
  Page: 'Review page features observed in the isolated session.',
  Network: 'Check requests and blocked destinations during page inspection.',
  Findings: 'Read the reasons for the verdict and the detected risks.',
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

function Details({ row, raw, tab }: { row: LinkReport; raw: string; tab: typeof tabs[number] }) {
  if (tab === 'Address') return <dl className="link-details">
    <dt>Original</dt><dd>{raw}</dd><dt>Host · ASCII</dt><dd>{row.host || '—'}</dd>
    <dt>Host · Unicode</dt><dd>{row.unicode || '—'}</dd><dt>Scheme / port</dt><dd>{row.scheme} {row.port}</dd>
    <dt>Possible destinations</dt><dd>{row.targets.join(' · ') || '—'}</dd>
  </dl>;
  if (tab === 'Page') return row.page ? <>
    {row.image && <img className="link-image" src={row.image} alt="Isolated page capture" />}
    <dl className="link-details">
      {Object.entries(row.page).filter(([, value]) => typeof value !== 'boolean').map(([name, value]) =>
        <div key={name}><dt>{name}</dt><dd>{Array.isArray(value) ? value.join(' · ') || '—' : value}</dd></div>)}
    </dl>
  </> : <p>No page content available.</p>;
  if (tab === 'Network' || tab === 'Redirects') {
    const entries = tab === 'Network' ? row.network : row.redirects;
    return entries ? <ul className="link-events">{entries.map((item, index) =>
      <li key={index} data-level={item.blocked ? 'red' : undefined}>
        {index + 1} · {item.host || 'Unknown host'} · {'type' in item ? String(item.type) : 'Redirect'} · {item.blocked ? 'Blocked' : 'Allowed'}
      </li>)}</ul> : <p>Run Inspect page to observe network activity.</p>;
  }
  return <>
    {tab === 'Overview' && <dl className="link-details">
      <dt>Checked</dt><dd>{new Date(row.checked).toLocaleString()}</dd>
      <dt>Coverage</dt><dd>{row.coverage === 'Local' ? 'Address only · no network requests' : row.coverage}</dd>
      {row.httpStatus && <><dt>Response</dt><dd>HTTP {row.httpStatus} · {row.mime}</dd></>}
      {row.finalHost && <><dt>Final host</dt><dd>{row.finalHost}</dd></>}
    </dl>}
    {row.findings.length ? row.findings.map(item => <article key={item.message} className="link-finding">
      <strong data-level={item.level}>{item.category} · {item.level} · {item.confidence} confidence</strong>
      <p>{item.message}</p>
      <span>{item.level === 'red' ? 'Do not open this destination.' : 'Verify the source and destination before proceeding.'}</span>
    </article>) : <p>No warnings in the checks completed.</p>}
  </>;
}

export function LinkInspectionPlain({ projectId, targetId, result, initial, origin, busy, onSave }: {
  projectId: string; targetId: string; result?: LinkInspectionInput; initial?: string; origin?: LinkOrigin; busy: boolean;
  onSave: (report: LinkInspectionReport) => Promise<boolean>;
}) {
  const api = window.forge?.project;
  const [address, setAddress] = useState(initial ?? '');
  const [expected, setExpected] = useState('');
  const [manual, setManual] = useState<LinkInspectionInput>();
  const [deep, setDeep] = useState<LinkInspectionInput>();
  const [selected, setSelected] = useState(0);
  const [filter, setFilter] = useState<LinkLevel | 'all'>('all');
  const [tab, setTab] = useState<typeof tabs[number]>('Overview');
  const [error, setError] = useState('');
  const [phase, setPhase] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [fraction, setFraction] = useState(0);
  const [confirm, setConfirm] = useState<number[]>();
  const active = useRef<string | undefined>(undefined);
  const linked = Boolean(result?.urls.length);
  const current = linked ? result : manual;
  const data = deep?.sourceRevision === current?.sourceRevision && deep?.urls === current?.urls ? deep : current;
  const row = data?.rows[selected];
  const inputKey = JSON.stringify(current?.urls);
  const stop = () => {
    if (active.current) void api?.cancelInspection(active.current);
    active.current = undefined;
    setPhase('');
  };
  useEffect(() => {
    setSelected(0);
    setConfirm(undefined);
    setDeep(undefined);
    return stop;
  }, [inputKey]);
  useEffect(() => {
    if (!phase) return;
    const start = performance.now();
    const timer = window.setInterval(() => setElapsed((performance.now() - start) / 1000), 200);
    return () => window.clearInterval(timer);
  }, [Boolean(phase)]);
  const inspectLocal = useEffectEvent(async (raw: string, host: string) => {
    if (!api || !raw || linked) return;
    setError('');
    const reply = await api.linkInspection({ projectId, targetId, address: raw, expected: host || undefined });
    if (!reply.ok) { setError(reply.error.message); return; }
    setManual(reply.value);
    setDeep(undefined);
    await onSave({ sourceRevision: reply.value.sourceRevision, rows: reply.value.report });
  });
  useEffect(() => { if (initial) void inspectLocal(initial, ''); }, [initial]);
  async function run(indices: number[]) {
    if (!api || !data || active.current) return;
    setConfirm(undefined);
    setError('');
    setFraction(0);
    setElapsed(0);
    setPhase('Starting');
    const next = { ...data, rows: [...data.rows], report: [...data.report] };
    let completed = 0;
    const unsubscribe = api.onInspectionProgress(event => {
      if (event.runId !== active.current) return;
      setPhase(event.phase);
      setFraction((completed + event.fraction) / indices.length);
    });
    try {
      for (const index of indices) {
        const runId = active.current = crypto.randomUUID();
        const reply = await api.inspectPage({ projectId, targetId, index, origin, sourceRevision: data.sourceRevision, address: data.urls[index], runId });
        if (active.current !== runId) return;
        if (!reply.ok) { setError(reply.error.message); return; }
        next.rows[index] = reply.value.row;
        next.report[index] = reply.value.report;
        completed++;
        setDeep({ ...next, rows: [...next.rows] });
        setFraction(completed / indices.length);
      }
      await onSave({ sourceRevision: data.sourceRevision, rows: next.report });
    } catch { setError('Page inspection could not finish.'); }
    finally { unsubscribe(); active.current = undefined; setPhase(''); }
  }
  const indices = data?.rows.flatMap((item, index) => item.level !== 'red' && (filter === 'all' || item.level === filter) ? [index] : []) ?? [];
  return <section className="metadata-panel link-inspection" aria-label="Link Inspection">
    {!linked && <form className="link-controls" onSubmit={event => {
      event.preventDefault();
      void inspectLocal(address, expected);
    }}>
      <input aria-label="Link address" data-help="Enter a URL for an offline check. Use Inspect page to request a separate network visit." value={address} onChange={event => setAddress(event.target.value)} placeholder="https://example.com/" maxLength={4096} disabled={!!phase} />
      <input aria-label="Expected host" placeholder="Expected host" value={expected} onChange={event => setExpected(event.target.value)} disabled={!!phase} />
      <button disabled={!address || busy || !!phase}>Check address</button>
    </form>}
    {error && <p role="alert">{error}</p>}
    {phase && <div className="link-controls" role="status">
      <progress data-help="Progress across the selected pages. ETA estimates the time left from the current pace." max={1} value={fraction} aria-label="Inspection progress" />
      <span>{phase} · {Math.floor(elapsed)} s · ETA {fraction > 0 ? Math.ceil(elapsed * (1 - fraction) / fraction) + ' s' : '…'}</span>
      <button data-help="Stop the current page inspection and skip remaining pages." onClick={stop}>Cancel</button>
    </div>}
    {data && row ? <div className={'metadata-result' + (data.rows.length > 1 ? ' metadata-has-sidebar' : '')}>
      {data.rows.length > 1 && <nav className="metadata-sidebar" aria-label="Links">
        <h3>{data.rows.length} links</h3>
        <select aria-label="Filter links" data-help="Show links by verdict. Inspect selected uses the visible green and yellow links." value={filter} onChange={event => setFilter(event.target.value as typeof filter)}>
          <option value="all">All</option>
          {(['green', 'yellow', 'red'] as const).map(level => <option key={level} value={level}>{statuses[level]}</option>)}
        </select>
        <ul>{data.rows.map((item, index) => (filter === 'all' || filter === item.level) && <li key={index}>
          <button aria-pressed={selected === index} data-level={item.level} onClick={() => { setSelected(index); setConfirm(undefined); }}>
            <Globe size={14} /><span>{item.host || 'Unknown host'}</span>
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
          <button disabled={busy || !!phase || row.level === 'red'} onClick={() => setConfirm([selected])}>Inspect page</button>
          {data.rows.length > 1 && <button data-help="Review the visible green and yellow links before visiting them. Blocked links are skipped." disabled={busy || !!phase || !indices.length} onClick={() => setConfirm(indices)}>Inspect selected ({indices.length})</button>}
        </div>
        {confirm && <div className="link-decision" role="alert">
          <p>Visit {confirm.length} {confirm.length === 1 ? 'page' : 'pages'} in an isolated session? Sites will receive the requested addresses. Connected links use their configured proxy route.</p>
          {confirm.some(index => data.rows[index].sensitive) && <p>Some links may contain private tokens or activate one-time actions.</p>}
          <button onClick={() => void run(confirm)}>Start inspection</button>
          <button onClick={() => setConfirm(undefined)}>Cancel</button>
        </div>}
        <div className="metadata-tabs">{tabs.map(name => <button key={name} data-help={tabHelp[name]} aria-pressed={tab === name} onClick={() => setTab(name)}>{name}</button>)}</div>
        <Details row={row} raw={data.urls[selected]} tab={tab} />
      </div>
    </div> : <p className="metadata-message">Enter an address or connect Web, Sources or Pool.</p>}
  </section>;
}
