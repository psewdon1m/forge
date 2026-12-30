import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  AudioLines,
  BookOpenText,
  Bot,
  Boxes,
  Cpu,
  Files,
  Send,
  Square,
  Plus,
  ChevronRight,
  X,
  ArrowUpRight,
  Search,
  Copy,
  Bookmark,
  RefreshCw,
} from 'lucide-react';
import type { AgentGrant } from './project-api';
import './ai-workspace.css';

export const aiTypes = {
  development: 'forge.development',
  rag: 'forge.rag',
  study: 'forge.study',
  agent: 'forge.agent',
  projectSettings: 'forge.project-settings',
} as const;
export type AiKind = keyof typeof aiTypes;
export const aiLabels = {
  development: 'Development',
  rag: 'RAG',
  study: 'Research',
  agent: 'Agent',
  projectSettings: 'Project Settings',
};
export const aiIcons = { development: AudioLines, rag: Boxes, study: BookOpenText, agent: Bot, projectSettings: Cpu };
export const isAiKind = (kind: string): kind is AiKind => Object.hasOwn(aiTypes, kind);
export const aiOperator = (kind: string) => ['development', 'rag', 'projectSettings'].includes(kind);
type Props = { projectId?: string; id: string; kind: AiKind; active: boolean };
type RecordValue = Record<string, any>;
const policies = ['Local Only', 'Ask Before Sending', 'Cloud Allowed'];
const formatSize = (v?: number) =>
  v == null ? '—' : v > 1073741824 ? (v / 1073741824).toFixed(1) + ' GB' : Math.round(v / 1048576) + ' MB';
const when = (v: number) => new Date(v).toLocaleString();
const options = (items: string[]) => items.map((x) => <option key={x}>{x}</option>);
async function call(input: RecordValue) {
  const reply = await window.forge?.project.ai(input);
  if (!reply?.ok) throw Error(reply?.error.message || 'Desktop connection unavailable.');
  return reply.value;
}
function useNode({ projectId, id, active }: Props, chat?: string, graph = false) {
  const [data, set] = useState<RecordValue>({});
  const [error, fail] = useState('');
  const request = useCallback(
    (op: string, extra: RecordValue = {}) => call({ projectId, id, chat, op, ...extra }),
    [projectId, id, chat]
  );
  const refresh = useCallback(async () => {
    if (!projectId || !active) return;
    try {
      const d = await request('state', { graph });
      set(d);
    } catch (e) {
      fail((e as Error).message);
    }
  }, [request, active, graph, projectId]);
  useEffect(() => {
    if (!active || !projectId) return;
    void refresh();
    const timer = setInterval(refresh, chat ? 450 : 1800);
    return () => clearInterval(timer);
  }, [refresh, active, projectId, chat]);
  const run = async (op: string, extra: RecordValue = {}) => {
    fail('');
    try {
      const value = await request(op, extra);
      await refresh();
      return value;
    } catch (e) {
      fail((e as Error).message);
    }
  };
  return { data, run, error, fail, config: data.config ?? {}, refresh };
}
type Runner = ReturnType<typeof useNode>['run'];

export function AiConnections({ onAgents, onLogs }: { onAgents: () => void; onLogs: () => void }) {
  const [data, set] = useState<RecordValue>({});
  const [busy, loading] = useState('');
  const [error, fail] = useState('');
  const [port, changePort] = useState('');
  const [components, include] = useState<string[]>([]);
  const change = async (client?: string, action?: string, profile?: string) => {
    loading(client || '');
    fail('');
    try {
      set(await call({ op: 'connections', client, action, port, components, profile }));
    } catch (e) {
      fail((e as Error).message);
    } finally {
      loading('');
    }
  };
  useEffect(() => {
    void change();
  }, []);
  return (
    <div className="ai-kit ai-connections">
      <h3>Connections</h3>
      <label>
        Initial profile for new AI projects
        <select
          data-help="Choose the starting resource limits for new AI workspaces. Change an existing project on its Project Settings card."
          disabled={!!busy}
          value={data.initialProfile ?? 'Balanced'}
          onChange={(e) => change('Project', 'defaults', e.target.value)}
        >
          {options(['Eco', 'Balanced', 'Performance', 'Custom'])}
        </select>
      </label>
      <p>
        One sign-in per profile. Check reads available models without sending a project. Disconnect keeps the account
        signed in outside Forge. Manage MCP permissions separately in Agents.
      </p>
      <div className="ai-row">
        <button
          type="button"
          onClick={onAgents}
          data-help="Review project and workflow grants for Codex, Antigravity and Local."
        >
          Manage agents
        </button>
        <button
          type="button"
          onClick={onLogs}
          data-help="Filter Logs to AI Workspace events, including connection failures."
        >
          View AI logs
        </button>
      </div>
      {data.clients?.map((client: RecordValue) => (
        <section key={client.id}>
          <div className="ai-row">
            <strong>
              {client.id === 'Local'
                ? 'Local · Qwen / Atomic Engine'
                : client.id === 'Codex'
                  ? 'OpenAI · Codex'
                  : 'Google · Antigravity'}
            </strong>
            <span className="ai-meta">
              {busy === client.id ? 'Checking…' : !client.enabled ? 'Disconnected' : (client.status ?? 'Not checked')}
            </span>
          </div>
          <p>
            {client.isolated
              ? 'Research and Agent · loopback only'
              : 'Agent only · isolation of native tools and memory is unverified for Research'}
          </p>
          <div className="ai-row">
            {client.id === 'Local' && (
              <>
                <label>
                  127.0.0.1{' '}
                  <input
                    type="number"
                    aria-label="Atomic port"
                    placeholder={String(client.port || 18741)}
                    value={port}
                    onChange={(e) => changePort(e.target.value)}
                  />
                </label>
                {data.managed && (
                  <button disabled={!!busy} onClick={() => change(client.id, data.running ? 'stop' : 'start')}>
                    {data.running ? 'Stop managed engine' : 'Start Qwen'}
                  </button>
                )}
              </>
            )}
            <button disabled={!!busy} onClick={() => change(client.id, 'probe')}>
              Check
            </button>
            {client.id !== 'Local' && (
              <button disabled={!!busy} onClick={() => change(client.id, 'login')}>
                Sign in
              </button>
            )}
            <button disabled={!!busy} onClick={() => change(client.id, 'disable')}>
              Disconnect
            </button>
          </div>
          {client.enabled && client.models?.length > 0 && (
            <details>
              <summary>{client.models.length} available models</summary>
              {client.models.map((m: RecordValue) => (
                <p key={m.id}>
                  {m.name} · {m.window || 'Unknown'} context · {m.reasoning?.join(' / ')}
                </p>
              ))}
            </details>
          )}
        </section>
      ))}
      <section>
        <strong>Offline components</strong>
        <p>
          {data.runtime
            ? 'Python runtime detected. File checks below show installation paths only. Use Check to verify a model connection.'
            : 'Set up offline tools to install the local Python runtime and models.'}
        </p>
        <div className="ai-components">
          {data.components?.map((item: RecordValue) => (
            <span key={item.name}>
              {item.name} · {item.detected ? 'Found' : 'Missing'}
            </span>
          ))}
        </div>
        <div className="ai-row">
          {['Google', 'Atomic', 'Mind'].map((name) => (
            <label key={name}>
              <input
                type="checkbox"
                checked={components.includes(name)}
                onChange={() => include(toggle(components, name))}
              />
              {name}
            </label>
          ))}
          <button disabled={!!busy} onClick={() => change('Components', 'install')}>
            {busy === 'Components' ? 'Installing…' : 'Set up offline tools'}
          </button>
        </div>
        <small>
          Requires Python 3.12. Optional Atomic requires a version control client and an existing Atomic Chat Qwen4 35B
          installation. Mind needs Docker.
        </small>
        <p>
          Mind uses the isolated Docker image and an active local backend. Source access is controlled by each project.
        </p>
      </section>
      {error && <output>{error}</output>}
    </div>
  );
}

function Resources({
  data,
  run,
  save,
  stats,
}: {
  data: RecordValue;
  run: Runner;
  save: (value: RecordValue) => void;
  stats: RecordValue;
}) {
  const config = data.config ?? {},
    q = data.queue ?? {},
    limits = config.limits ?? {};
  const [sort, order] = useState('ram');
  const [check, checked] = useState('');
  const [storage, stored] = useState<RecordValue>();
  const [period, periodChange] = useState('usage');
  const sample = stats[period] ?? {};
  const rows = Object.entries(sample) as [string, RecordValue][];
  const ram = rows.reduce((sum, [, r]) => sum + (r.ram ?? 0), 0);
  const gpu = sample['GPU · system'];
  const io = rows.filter(([, row]) => Number.isFinite(row.io));
  const net = sample['Network · system']?.network;
  return (
    <>
      <div className="ai-row">
        {['Eco', 'Balanced', 'Performance', 'Custom'].map((profile) => (
          <button key={profile} aria-pressed={q.profile === profile} onClick={() => save({ profile })}>
            {profile}
          </button>
        ))}
      </div>
      <div className="ai-row">
        {Object.entries({ usage: 'Now', minute: '1 min', five: '5 min', peaks: 'Peak' }).map(([key, title]) => (
          <button key={key} aria-pressed={period === key} onClick={() => periodChange(key)}>
            {title}
          </button>
        ))}
      </div>
      <div className="ai-metrics">
        {[
          ['CPU', rows.length ? Math.round(rows.reduce((sum, [, r]) => sum + (r.cpu || 0), 0)) + '%' : '—'],
          ['GPU¹', gpu ? gpu.gpu + '%' : '—'],
          ['RAM', rows.length ? formatSize(ram) : '—'],
          ['VRAM¹', formatSize(gpu?.vram)],
        ].map(([k, v]) => (
          <div key={k}>
            <small>{k}</small>
            <b>{v}</b>
          </div>
        ))}
      </div>
      <div className="ai-row">
        <span>
          {q.tasks?.filter((t: RecordValue) => t.started).length ?? 0} active ·{' '}
          {q.tasks?.filter((t: RecordValue) => !t.started).length ?? 0} queued
        </span>
        <button onClick={() => save({ paused: !q.paused })}>{q.paused ? 'Resume' : 'Pause background'}</button>
      </div>
      <details>
        <summary>Resource breakdown</summary>
        <table>
          <thead>
            <tr>
              <th>Source</th>
              {['cpu', 'gpu', 'ram', 'vram'].map((k) => (
                <th key={k}>
                  <button onClick={() => order(k)}>{k.toUpperCase()}</button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows
              .sort((a, b) => (b[1][sort] || 0) - (a[1][sort] || 0))
              .map(([k, r]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td>{r.cpu ?? '—'}</td>
                  <td>{r.gpu ?? '—'}</td>
                  <td>{formatSize(r.ram)}</td>
                  <td>{formatSize(r.vram)}</td>
                </tr>
              ))}
          </tbody>
        </table>
        <small>
          Process I/O {io.length ? formatSize(io.reduce((v, [, r]) => v + r.io, 0)) + '/s' : '—'} · System network{' '}
          {Number.isFinite(net) ? formatSize(net) + '/s' : '—'}
        </small>
        <small>
          ¹ System GPU. Peak shows individual process highs. The sampling window covers active observation. A dash means
          no measurement. External shared engines are excluded from project totals.
        </small>
        <p>
          {formatSize(stats.free)} free · {stats.counts?.artifacts} artifacts · {stats.counts?.vectors} vectors
        </p>
        <div className="ai-row">
          <button onClick={async () => checked(JSON.stringify(await run('check')))}>Check storage</button>
          <button onClick={() => run('rebuild')}>Rebuild indexes</button>
        </div>
        <div className="ai-row">
          <button onClick={async () => stored(await run('storage'))}>Storage</button>
          <button onClick={async () => stored(await run('clear'))}>Clear cache</button>
        </div>
        {storage &&
          Object.entries(storage).map(([k, v]) => (
            <label key={k}>
              {k}
              <b>{formatSize(v)}</b>
            </label>
          ))}
        {check && <output>{check}</output>}
      </details>
      {q.tasks?.map((t: RecordValue) => (
        <div className="ai-row" key={t.id}>
          <span>
            {t.label} · {t.reason || (t.started ? 'Running' : 'Waiting')}
          </span>
          <button onClick={() => run('cancel', { task: t.id })}>Stop</button>
        </div>
      ))}
      <details>
        <summary>Limits and access</summary>
        <label>
          Sharing ceiling{' '}
          <select
            aria-label="Project sharing"
            value={config.policy || policies[2]}
            onChange={(e) => save({ policy: e.target.value })}
          >
            {options(policies)}
          </select>
        </label>
        {q.profile === 'Custom' &&
          Object.entries({
            workers: 2,
            freeDisk: 256,
            cpu: 85,
            ram: 16384,
            vram: 8192,
            gpuJobs: 1,
            network: 2,
            cache: 4096,
          }).map(([key, v]) => (
            <label key={key}>
              {key} {['freeDisk', 'vram', 'ram', 'cache'].includes(key) ? 'MiB' : ''}
              <input
                type="number"
                min={1}
                defaultValue={limits[key] ?? v}
                onBlur={(e) => save({ limits: { ...limits, [key]: +e.target.value } })}
              />
            </label>
          ))}
        {q.history?.slice(0, 6).map((t: RecordValue, i: number) => (
          <small key={i}>
            {t.label} · {t.elapsed} ms
            <br />
          </small>
        ))}
      </details>
    </>
  );
}

export function AiCard(props: Props & { onSnapshot: (x: boolean) => void }) {
  const { kind, id, projectId, onSnapshot } = props;
  const { data, config, error, run, fail } = useNode(props);
  const [draft, text] = useState('');
  const [expanded, expand] = useState(false);
  const [filter, search] = useState('');
  const [packageIds, pickForNotebook] = useState<string[]>([]);
  const [task, describeTask] = useState('');
  useEffect(() => pickForNotebook([]), [data.revision]);
  const [stats, meter] = useState<RecordValue>({});
  const [preview, show] = useState<RecordValue>();
  const zone = useRef<HTMLDivElement>(null);
  const save = (value: RecordValue) => void run('config', { value });
  const snap = config.mode === 'Snapshot';
  const direct = data.direct?.filter((x: RecordValue) => x.enabled) ?? [];
  const rows = [
    ...direct,
    ...(data.items ?? []).filter((x: RecordValue) => !direct.some((d: RecordValue) => d.id === x.source)),
  ];
  useEffect(() => {
    onSnapshot(snap);
  }, [snap, onSnapshot]);
  useEffect(() => {
    if (!props.active || !projectId || kind !== 'projectSettings') return;
    const read = () =>
      call({ id, projectId, op: 'stats' })
        .then(meter)
        .catch(() => {});
    void read();
    const timer = setInterval(read, 3000);
    return () => clearInterval(timer);
  }, [props.active, projectId, kind, id]);
  useEffect(() => {
    const el = zone.current;
    const report = (e: Event) => fail((e as CustomEvent).detail);
    el?.addEventListener('forge-drop-error', report);
    return () => el?.removeEventListener('forge-drop-error', report);
  }, [fail]);
  const add = (value: string) => {
    if (value.trim()) {
      void run('add', { kind: /^https?:\/\/\S+$/i.test(value.trim()) ? 'url' : 'text', value: value.trim() });
      text('');
    }
  };
  if (!projectId) return <small>{aiLabels[kind]}</small>;
  const dev = kind === 'development';
  if (kind === 'agent' || kind === 'study')
    return (
      <div className="ai-summary">
        <b>{data.chats?.length ?? 0} chats</b>
        <small>{kind === 'agent' ? 'Project tools · opt in' : 'Only linked evidence'}</small>
        <span>{data.rag ? 'Context · r' + data.revision : kind === 'agent' ? 'Standalone' : 'Connect RAG'}</span>
        {error && <output>{error}</output>}
      </div>
    );
  return (
    <div
      className="ai-kit ai-card nodrag nowheel"
      ref={zone}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') e.stopPropagation();
      }}
      data-forge-development={dev ? projectId : undefined}
      data-forge-file-drop={dev ? id : undefined}
      onDragOver={(e) => {
        if (dev) e.preventDefault();
      }}
      onDrop={(e) => {
        if (dev && !e.dataTransfer.files.length) {
          e.preventDefault();
          e.stopPropagation();
          add(e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain'));
        }
      }}
    >
      {kind === 'projectSettings' ? (
        <Resources data={data} stats={stats} save={save} run={run} />
      ) : (
        <>
          {dev && (
            <div className="ai-row">
              <select
                aria-label="Update mode"
                value={config.mode || 'Live'}
                onChange={(e) => save({ mode: e.target.value })}
              >
                {options(['Live', 'Snapshot'])}
              </select>
              <select
                aria-label="Perception depth"
                value={config.depth || 'Standard'}
                onChange={(e) => save({ depth: e.target.value })}
              >
                {options(['Basic', 'Standard', 'Deep', 'Custom'])}
              </select>
              <button title="Choose source files" onClick={() => run('pick')}>
                <Files size={13} /> Files
              </button>
            </div>
          )}
          {dev && config.depth === 'Custom' && (
            <details open>
              <summary>Operations</summary>
              {['ocr', 'speech', 'notes', 'hidden', 'sense', 'required'].map((k) => (
                <label key={k}>
                  {k}
                  <input
                    type="checkbox"
                    checked={config.custom?.[k] ?? ['ocr', 'speech', 'notes'].includes(k)}
                    onChange={(e) => save({ custom: { ...config.custom, [k]: e.target.checked } })}
                  />
                </label>
              ))}
              <label>
                Speech language
                <input
                  placeholder="auto"
                  defaultValue={config.custom?.language}
                  onBlur={(e) => save({ custom: { ...config.custom, language: e.target.value } })}
                />
              </label>
            </details>
          )}
          <div className="ai-strip">
            <strong>{data.revision ? 'r' + data.revision : snap ? 'Waiting for signal' : 'No revision'}</strong>
            <span>
              {data.items?.length ?? 0} sources · {data.fragments ?? 0} blocks
            </span>
          </div>
          {dev && (
            <div className="ai-row">
              <textarea
                rows={2}
                value={draft}
                onChange={(e) => text(e.target.value)}
                placeholder="Drop files or paste a URL or text"
              />
              <button aria-label="Add source" disabled={!draft.trim()} onClick={() => add(draft)}>
                <Plus size={14} />
              </button>
            </div>
          )}
          {snap && data.pending > 0 && <small>{data.pending} pending changes</small>}
          <div className="ai-row">
            <button onClick={() => expand(!expanded)}>
              <ChevronRight size={12} />
              {expanded ? 'Collapse' : 'Inspect'} {data.gaps?.length ? '· ' + data.gaps.length + ' gaps' : ''}
            </button>
            {!snap && (
              <button onClick={() => save({ paused: !config.paused })}>{config.paused ? 'Resume' : 'Pause'}</button>
            )}
            {dev && !snap && (
              <button title="Refresh links" onClick={() => run('refresh')}>
                <RefreshCw size={12} />
              </button>
            )}
            {data.busy && <button onClick={() => run('cancel')}>Stop</button>}
          </div>
          {snap &&
            data.undelivered?.map((x: RecordValue) => (
              <button key={x.pulse} onClick={() => run('resume', { pulse: x.pulse })}>
                Resume signal · r{x.rev}
              </button>
            ))}
          {data.progress && <output>{data.progress}</output>}
          {expanded && (
            <div className="ai-scroll">
              <input
                type="search"
                placeholder="Filter by title or origin"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
              {dev && (
                <label>
                  URL refresh · min
                  <input
                    min="0"
                    type="number"
                    defaultValue={config.refreshMinutes || 0}
                    onBlur={(e) => save({ refreshMinutes: +e.target.value })}
                  />
                </label>
              )}
              {data.gaps?.map((g: string, i: number) => (
                <output key={i}>{g}</output>
              ))}
              {rows
                .filter((x: RecordValue) => (x.title + ' ' + x.paths).toLowerCase().includes(filter.toLowerCase()))
                .map((x: RecordValue) => {
                  const source = x.source || x.id;
                  const ref = data.items?.find((a: RecordValue) => a.lineage.includes(source));
                  return (
                    <section key={source}>
                      {kind === 'rag' && ref && (
                        <label>
                          Notebook
                          <input
                            type="checkbox"
                            disabled={ref.policy === policies[0]}
                            checked={packageIds.includes(ref.id)}
                            onChange={() => pickForNotebook(toggle(packageIds, ref.id))}
                          />
                        </label>
                      )}
                      {ref?.timing && <small>{ref.timing}</small>}
                      <button
                        className="ai-link"
                        data-help="Inspect stored evidence and coverage for this source."
                        disabled={!ref}
                        onClick={async () => show(await run('preview', { artifact: ref.id }))}
                      >
                        {x.title}
                      </button>
                      <small>{ref?.paths.join(' · ') ?? 'Pending'}</small>
                      {dev && ref && /\.gltf$/i.test(ref.title) && (
                        <button onClick={() => run('attach', { artifact: ref.id })}>
                          Attach glTF buffers or textures
                        </button>
                      )}
                      {dev && ref?.url && (
                        <>
                          <small>
                            {['Transcript', 'Frame', 'Audio', 'Video']
                              .map((k) => k + ' ' + (ref.channels?.[k] || '—'))
                              .join(' · ')}
                          </small>
                          <button onClick={() => run('attach', { artifact: ref.id })}>
                            Attach transcript or media copy
                          </button>
                        </>
                      )}
                      <div className="ai-row">
                        <select
                          aria-label="Source sharing"
                          value={x.policy}
                          onChange={(e) => run('policy', { source, value: e.target.value })}
                        >
                          {options(policies)}
                        </select>
                        {!x.source && <button onClick={() => run('remove', { source })}>Remove</button>}
                        <button
                          onClick={() => {
                            show(undefined);
                            void run('revoke', { source });
                          }}
                        >
                          Revoke
                        </button>
                        <button
                          onClick={() => {
                            show(undefined);
                            void run('purge', { source });
                          }}
                        >
                          Purge
                        </button>
                      </div>
                    </section>
                  );
                })}
              {preview && data.items?.some((x: RecordValue) => x.id === preview.ref.id) && (
                <Preview data={preview} close={() => show(undefined)} run={run} show={show} />
              )}
              {kind === 'rag' && (
                <>
                  <label>
                    Semantic and visual indexing
                    <input
                      type="checkbox"
                      checked={config.semantic !== false}
                      onChange={(e) => save({ semantic: e.target.checked })}
                    />
                  </label>
                  <div className="ai-row">
                    <input
                      aria-label="Notebook task"
                      placeholder="Task for notebook"
                      value={task}
                      onChange={(e) => describeTask(e.target.value)}
                    />
                    <button disabled={!packageIds.length} onClick={() => run('export', { selected: packageIds, task })}>
                      Notebook package · {packageIds.length}
                    </button>
                    <button onClick={() => run('import')}>Import result</button>
                  </div>
                </>
              )}
              {data.history?.slice(0, 20).map((h: RecordValue) => (
                <p key={h.rev}>
                  r{h.rev} · {h.state} · {h.detail}
                </p>
              ))}
            </div>
          )}
        </>
      )}
      {error && <output role="alert">{error}</output>}
    </div>
  );
}

function Preview({
  data,
  close,
  run,
  show,
  pin,
  similar,
}: {
  data: RecordValue;
  close: () => void;
  run: Runner;
  show: (x: RecordValue) => void;
  pin?: (id: number) => void;
  similar?: (id: number) => void;
}) {
  const [start, from] = useState(0),
    [end, to] = useState(5),
    [channel, mix] = useState('mix');
  const [measure, result] = useState<RecordValue>();
  const go = async (offset: number) => show(await run('preview', { artifact: data.ref.id, offset }));
  return (
    <section className="ai-proof">
      <div className="ai-row">
        <b>{data.ref.title}</b>
        <button onClick={close}>
          <X size={13} />
        </button>
      </div>
      <p>{data.ref.paths.join(' · ')}</p>
      <code>
        {data.ref.digest.slice(0, 16)} · {data.record.options.depth}
      </code>
      {data.ref.webInfo && (
        <p>
          {data.ref.webInfo.url} · {when(data.ref.webInfo.fetched)}
        </p>
      )}
      <div className="ai-row">
        <button disabled={!data.start} onClick={() => go(Math.max(0, data.start - 20))}>
          Back
        </button>
        <span>
          {data.start + 1} / {data.total}
        </span>
        <button disabled={data.start + 20 >= data.total} onClick={() => go(data.start + 20)}>
          Next
        </button>
      </div>
      {data.record.name && (
        <details>
          <summary>Measure an interval</summary>
          <div className="ai-row">
            <input aria-label="Start" type="number" min={0} value={start} onChange={(e) => from(+e.target.value)} />
            <input aria-label="End" type="number" value={end} onChange={(e) => to(+e.target.value)} />
            <select value={channel} onChange={(e) => mix(e.target.value)}>
              {options(['mix', 'left', 'right'])}
            </select>
            <button
              onClick={async () =>
                result(await run('measure', { artifact: data.ref.id, options: { start, end, channel } }))
              }
            >
              Measure
            </button>
          </div>
          {measure && <small>{measure.id}</small>}
        </details>
      )}
      {[...(measure?.blocks ?? []), ...data.blocks].map((b: RecordValue, i: number) => (
        <section key={i}>
          <b>{b.address}</b>
          {b.data?.preview && <img alt={b.address} src={'data:image/jpeg;base64,' + b.data.preview} />}
          {b.data?.spectrum && (
            <svg viewBox="0 0 200 60" aria-label="Relative spectrum">
              <polyline
                fill="none"
                stroke="currentColor"
                points={b.data.spectrum.map((x: number, k: number) => k + ',' + Math.min(59, -x * 0.6)).join(' ')}
              />
            </svg>
          )}
          <p>{b.text}</p>
          {b.data && (
            <details>
              <summary>Metadata</summary>
              <pre>{JSON.stringify({ ...b.data, preview: undefined, spectrum: undefined }, null, 2)}</pre>
            </details>
          )}
          {pin && b.id && <button onClick={() => pin(b.id)}>Toggle pin</button>}{' '}
          {similar && b.id && b.data.preview && <button onClick={() => similar(b.id)}>Similar images</button>}
        </section>
      ))}
    </section>
  );
}
const toggle = (xs: any[] = [], item: any) => (xs.includes(item) ? xs.filter((x) => x !== item) : [...xs, item]);

export function AiPlain(
  props: Props & { onSpace: (value: string) => void; onAgents: () => void; onAI: () => void; onLogs: () => void }
) {
  const agent = props.kind === 'agent';
  const [chat, select] = useState('');
  const [tab, panel] = useState('Sources');
  const [query, ask] = useState('');
  const [busy, waiting] = useState(false);
  const [providers, clients] = useState<RecordValue[]>([]);
  const [grants, setGrants] = useState<AgentGrant[]>([]);
  const [preview, show] = useState<RecordValue>();
  const [filter, search] = useState('');
  const [finding, edit] = useState<RecordValue>();
  const [versions, review] = useState<RecordValue[]>([]);
  const [archived, archive] = useState(false);
  const [folder, location] = useState('');
  const [files, list] = useState<string[]>([]);
  const [content, read] = useState('');
  const browse = async (path: string) => {
    const rows = await run('browse', { path: path || '.' });
    if (rows) {
      location(path);
      list(rows);
      read('');
    }
  };
  const { data, run, error, fail } = useNode(props, chat, tab === 'Graph');
  const log = useRef<HTMLDivElement>(null);
  const current = data.chat;
  const cfg = current?.config ?? {};
  const provider = cfg.provider || 'Local';
  const client = providers.find((x) => x.id === provider);
  const grant = grants.find((x) => x.client === provider);
  useEffect(() => {
    const api = window.forge?.project;
    if (!agent || !props.active || !api) return;
    let active = true;
    const refresh = async () => {
      try {
        const response = await api.agentPermissions();
        if (active) setGrants(response.ok ? response.value.clients : []);
      } catch {
        if (active) setGrants([]);
      }
    };
    void refresh();
    const unsubscribe = api.onAgent((event) => {
      if (event.kind === 'permissions' || event.kind === 'revoke') void refresh();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [agent, props.active]);
  const model = client?.models?.find((m: RecordValue) => m.id === cfg.model) ?? client?.models?.[0];
  const selection = cfg.selected;
  const change = async (value: RecordValue) => {
    if (data.turns?.length && (value.provider || value.model)) {
      const branch = await run('modelBranch', { value });
      if (branch) select(branch);
      return;
    }
    return run('chat', { value });
  };
  useEffect(() => {
    if (props.active)
      void call({ op: 'connections' })
        .then((x) => clients(x.clients))
        .catch((e) => fail(e.message));
  }, [props.active, fail]);
  useEffect(() => {
    if (!chat && data.chats?.length) select(data.chats[0].id);
  }, [chat, data.chats]);
  useEffect(() => {
    show(undefined);
    edit(undefined);
    ask('');
    review([]);
    location('');
    list([]);
    read('');
  }, [chat]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [data.turns?.length, data.stream?.answer]);
  const open = async (artifact: string, fragment?: number, measurement?: string) => {
    const p = await run('preview', { artifact, fragment, measurement });
    if (p) {
      show(p);
      panel('Evidence');
    }
  };
  const send = async () => {
    if (!query.trim() || busy) return;
    waiting(true);
    const id = await run('ask', { question: query });
    if (id) ask('');
    waiting(false);
  };
  const start = async () => {
    const id = await run('new');
    if (id) select(id);
  };
  const propose = (t: RecordValue) => {
    panel('Findings');
    edit(t);
    review([]);
  };
  const ready = data.history?.filter((x: RecordValue) => x.state === 'ready') ?? [];
  const revision = (field: string) => (
    <select aria-label={field} value={cfg[field] || ''} onChange={(e) => change({ [field]: +e.target.value })}>
      <option value="">Revision</option>
      {ready.map((r: RecordValue) => (
        <option key={r.rev} value={r.rev}>
          r{r.rev}
        </option>
      ))}
    </select>
  );
  const sourceSelector = (items: RecordValue[]) => (
    <div className="ai-sources">
      {items?.map((x: RecordValue) => (
        <section key={x.id}>
          <div className="ai-row">
            <input
              aria-label={'Use ' + x.title}
              type="checkbox"
              checked={!selection || selection.includes(x.id)}
              onChange={() => change({ selected: toggle(selection ?? items.map((x) => x.id), x.id) })}
            />
            <button className="ai-link" onClick={() => open(x.id)}>
              {x.title}
            </button>
          </div>
          <small>
            {x.policy} · {x.paths.join(' · ')}
          </small>
        </section>
      ))}
    </div>
  );
  return (
    <div
      className="ai-kit ai-plain"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') e.stopPropagation();
      }}
    >
      <aside>
        <div className="ai-row">
          <strong>{aiLabels[props.kind]}</strong>
          <button onClick={start}>
            <Plus size={13} />
            New chat
          </button>
        </div>
        <input type="search" placeholder="Find a chat" value={filter} onChange={(e) => search(e.target.value)} />
        <label>
          Archived
          <input type="checkbox" checked={archived} onChange={(e) => archive(e.target.checked)} />
        </label>
        {data.chats
          ?.filter(
            (x: RecordValue) => !!x.archived === archived && x.title.toLowerCase().includes(filter.toLowerCase())
          )
          .sort((a: RecordValue, b: RecordValue) => b.pinned - a.pinned)
          .map((x: RecordValue) => (
            <button className="ai-chat" key={x.id} aria-pressed={chat === x.id} onClick={() => select(x.id)}>
              {x.pinned ? '★ ' : ''}
              {x.title}
            </button>
          ))}
        {current && (
          <section>
            <input
              aria-label="Chat title"
              key={current.title}
              defaultValue={current.title}
              onBlur={(e) => run('chat', { title: e.target.value })}
            />
            <div className="ai-row">
              <button onClick={() => run('chat', { pinned: !current.pinned })}>
                {current.pinned ? 'Unpin' : 'Pin'}
              </button>
              <button onClick={() => run('chat', { archived: !current.archived })}>
                {current.archived ? 'Restore' : 'Archive'}
              </button>
            </div>
          </section>
        )}
        <small>
          {agent
            ? 'Agent actions require explicit grants.'
            : 'Research has no web, console, file browser or MCP access.'}
        </small>
        {agent && cfg.mcp && (
          <small className="ai-grant-status" role="status">
            {provider} · MCP ·{' '}
            {!grant
              ? 'Status unavailable'
              : !grant.access
                ? 'Ask on first request'
                : grant.workflows
                  ? 'Project and workflows allowed'
                  : 'Project allowed · Ask before workflows'}
          </small>
        )}
        <div className="ai-row ai-shortcuts">
          <button onClick={props.onAI} data-help="Check the model connection and context limits in Settings → AI.">
            AI settings
          </button>
          {agent && (
            <button onClick={props.onAgents} data-help="Review the current client’s MCP permissions in Agents.">
              MCP access
            </button>
          )}
          <button
            onClick={props.onLogs}
            data-help={agent ? 'Open AI Workspace events, including tool requests.' : 'Review Research events in Logs.'}
          >
            Logs
          </button>
        </div>
      </aside>
      <div className="ai-dialog">
        {!current ? (
          <div className="ai-empty">
            <h2>{agent ? 'Work with your project' : 'Ask your sources'}</h2>
            <p>
              {agent
                ? 'Grant only the tools you need. Link a RAG to include research.'
                : 'Link a RAG on Space, then choose a model or inspect evidence directly.'}
            </p>
            <button className="primary" onClick={start}>
              Start a conversation
            </button>
            {error && <output>{error}</output>}
          </div>
        ) : (
          <>
            <header>
              <div className="ai-row">
                {!agent && (
                  <select
                    aria-label="Research mode"
                    value={cfg.mode || 'Grounded'}
                    onChange={(e) => change({ mode: e.target.value })}
                  >
                    {options(['Grounded', 'Evidence Only', 'Exploratory'])}
                  </select>
                )}
                <select aria-label="Provider" value={provider} onChange={(e) => change({ provider: e.target.value })}>
                  {['Codex', 'Antigravity', 'Local'].map((p) => (
                    <option key={p} disabled={!agent && p !== 'Local'} value={p}>
                      {p}
                      {!agent && p !== 'Local' ? ' · Agent only' : ''}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Model"
                  value={model?.id || ''}
                  onChange={(e) => change({ model: e.target.value, reasoning: '' })}
                >
                  {!model && <option value="">Settings → AI → Check</option>}
                  {client?.models.map((m: RecordValue) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Context budget"
                  value={cfg.window || 0}
                  onChange={(e) => change({ window: +e.target.value })}
                >
                  <option value={0}>Context · Auto</option>
                  {[
                    ...new Set(
                      [2048, 4096, 8192, 16384, 32768, 65536, 131072, cfg.window, model?.window].filter(Boolean)
                    ),
                  ]
                    .sort((a, b) => a - b)
                    .filter((n) => n <= (model?.window || 131072))
                    .map((n) => (
                      <option key={n} value={n}>
                        Context {n % 1024 === 0 ? n / 1024 + 'k' : n}
                        {n === model?.window ? ' · Max' : ''}
                      </option>
                    ))}
                </select>
                <select
                  aria-label="Verification"
                  value={cfg.verification || 'Standard'}
                  onChange={(e) => change({ verification: e.target.value })}
                >
                  {options(['Standard', 'Verified', 'Mind', 'Custom'])}
                </select>
              </div>
              {agent && (
                <div className="ai-row">
                  <select
                    value={cfg.access || 'Confirm'}
                    aria-label="Agent access"
                    onChange={(e) => change({ access: e.target.value })}
                  >
                    {options(['View', 'Confirm', 'Trusted'])}
                  </select>
                  {['files', 'web', 'command', 'mcp'].map((k) => (
                    <label key={k}>
                      <input
                        type="checkbox"
                        aria-label={k === 'mcp' ? 'Forge MCP' : k}
                        checked={!!cfg[k]}
                        onChange={(e) => change({ [k]: e.target.checked })}
                      />
                      {k === 'mcp' ? 'Forge MCP' : k}
                    </label>
                  ))}
                </div>
              )}
              <div className="ai-row">
                <small>
                  {data.rag
                    ? 'RAG · r' + data.revision + ' · ' + data.items?.length + ' sources'
                    : agent
                      ? 'No context linked'
                      : 'Connect RAG'}
                </small>
                {data.rag && (
                  <>
                    <select
                      aria-label="Revision"
                      value={cfg.revision || 'Latest'}
                      onChange={(e) => change({ revision: e.target.value, rev: data.revision })}
                    >
                      {options(['Latest', 'Pinned', 'Compare'])}
                    </select>
                    {cfg.revision === 'Compare' && revision('before')}
                    {['Compare', 'Pinned'].includes(cfg.revision) && revision('rev')}
                  </>
                )}
                <button onClick={() => panel('Context')}>Context details</button>
              </div>
            </header>
            <div className="ai-log" ref={log}>
              {!data.turns?.length && !busy && (
                <div className="ai-empty">
                  <h2>{agent ? 'What should we work on?' : 'What do you want to find?'}</h2>
                  <p>
                    {agent
                      ? 'Review proposed actions before allowing them.'
                      : 'Answers use the linked revision. Choose Evidence Only for exact passages and measurements.'}
                  </p>
                </div>
              )}
              {data.turns?.map((t: RecordValue) => (
                <section key={t.id}>
                  {t.blocked ? (
                    <output>{t.answer}</output>
                  ) : (
                    <>
                      <h3>{t.question}</h3>
                      <small>
                        {t.model} · {t.verification} · r{t.rev} · {t.elapsed} ms
                      </small>
                      <p className="ai-answer">
                        {String(t.answer)
                          .split(/(\[\d+\])/g)
                          .map((v, i) =>
                            /^\[\d+\]$/.test(v) && t.hits[+v.slice(1, -1) - 1] ? (
                              <button
                                className="ai-cite"
                                key={i}
                                onClick={() => {
                                  const h = t.hits[+v.slice(1, -1) - 1];
                                  void open(h.artifact, h.id, h.measurement);
                                }}
                              >
                                {v}
                              </button>
                            ) : (
                              v
                            )
                          )}
                      </p>
                      <div className="ai-row">
                        {t.hits.map((f: RecordValue, i: number) => (
                          <button
                            title={f.how.join(' · ')}
                            key={f.id}
                            onClick={() => open(f.artifact, f.id, f.measurement)}
                          >
                            [{i + 1}] {f.title} · {f.address}
                          </button>
                        ))}
                      </div>
                      {t.warnings.map((w: string, i: number) => (
                        <output key={i}>{w}</output>
                      ))}
                      {t.coverage?.total > 0 && (
                        <details>
                          <summary>
                            {t.coverage.field} · {t.coverage.checked}/{t.coverage.total} checked · {t.coverage.unknown}{' '}
                            unknown
                          </summary>
                          {t.coverage.rows.map((r: RecordValue) => (
                            <button key={r.artifact} onClick={() => open(r.artifact, r.fragment)}>
                              {r.title} · {r.value ?? r.reason} · {r.status}
                            </button>
                          ))}
                        </details>
                      )}
                      {t.reviews.map((r: RecordValue, i: number) => (
                        <details open={r.conflict} key={i}>
                          <summary>
                            {r.model} · {r.conflict ? 'Conflict' : 'Review'}
                          </summary>
                          <p>{r.review}</p>
                          <p>{r.resolution}</p>
                        </details>
                      ))}
                      <details>
                        <summary>Context and actions · {t.independent} independent sources</summary>
                        <pre>
                          {JSON.stringify(
                            { budget: t.info, firstChunkMs: t.first, actions: t.actions, changes: t.changes },
                            null,
                            2
                          )}
                        </pre>
                      </details>
                      <div className="ai-row">
                        <button onClick={() => navigator.clipboard.writeText(t.answer)}>
                          <Copy size={12} /> Copy
                        </button>
                        <button onClick={() => props.onSpace(t.answer)}>Add to Space</button>
                        {data.rag && (
                          <button onClick={() => propose({ turn: t.id, text: t.answer, type: 'Observation' })}>
                            <Bookmark size={12} />
                            Save as finding
                          </button>
                        )}
                        <button
                          onClick={async () => {
                            const id = await run('branch', { turn: t.id });
                            if (id) select(id);
                          }}
                        >
                          Branch
                        </button>
                        <select
                          aria-label="Publish"
                          value=""
                          onChange={(e) => run('publish', { turn: t.id, port: e.target.value })}
                        >
                          <option value="" disabled>
                            Publish…
                          </option>
                          {['Text', 'Data', 'Files', agent ? 'Report' : 'Findings'].map((p) => (
                            <option key={p} value={p.toLowerCase()}>
                              {p}
                            </option>
                          ))}
                        </select>
                        {data.targets?.length > 0 && (
                          <select
                            aria-label="Send to"
                            value=""
                            onChange={(e) => run('branch', { turn: t.id, target: e.target.value })}
                          >
                            <option value="" disabled>
                              Send to…
                            </option>
                            {data.targets.map((x: RecordValue) => (
                              <option value={x.id} key={x.id}>
                                {x.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    </>
                  )}
                </section>
              ))}
              {(busy || data.stream) && (
                <section>
                  <h3>{data.stream?.question || query}</h3>
                  <p>{data.stream?.answer || 'Preparing evidence…'}</p>
                  {data.stream?.actions?.map((x: RecordValue, i: number) => (
                    <p key={i}>
                      {x.action} · {x.state}
                    </p>
                  ))}
                </section>
              )}
            </div>
            <footer>
              {error && <output role="alert">{error}</output>}
              <textarea
                rows={3}
                aria-label="Message"
                value={query}
                placeholder="Write a message · Enter to send"
                onChange={(e) => ask(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />
              <div className="ai-row">
                <small>{data.publications?.length ?? 0} published versions</small>
                {data.rag && (
                  <button disabled={!query} onClick={() => propose({ text: query, type: 'Question' })}>
                    Pin question
                  </button>
                )}
                {busy || data.stream ? (
                  <button onClick={() => run('cancel')}>
                    <Square size={13} />
                    Stop
                  </button>
                ) : (
                  <button className="primary" disabled={!query.trim() || (!agent && !data.revision)} onClick={send}>
                    <Send size={13} /> Send
                  </button>
                )}
              </div>
            </footer>
          </>
        )}
      </div>
      <aside>
        <div className="ai-row">
          {[
            'Sources',
            'Context',
            'Graph',
            'Findings',
            ...(agent ? ['Project files', 'Changes', 'Terminal', 'Tools'] : []),
          ].map((name) => (
            <button key={name} aria-pressed={tab === name} onClick={() => panel(name)}>
              {name}
            </button>
          ))}
        </div>
        {agent && tab === 'Project files' && (
          <>
            <p>Project files are available while Files is enabled. Extra roots expire on project close.</p>
            <div className="ai-row">
              <button onClick={() => browse('')} disabled={!cfg.files}>
                Project
              </button>
              <button onClick={() => run('root')}>Add root</button>
            </div>
            {data.roots?.map((r: RecordValue) => (
              <div key={r.key} className="ai-row">
                <button disabled={!cfg.files} onClick={() => browse('@' + r.key + '/')}>
                  {r.name}
                </button>
                <button
                  onClick={() => {
                    read('');
                    list([]);
                    void run('forget', { key: r.key });
                  }}
                >
                  Revoke
                </button>
              </div>
            ))}
            {cfg.files && (
              <>
                <p>{folder}</p>
                {folder && <button onClick={() => browse(folder.replace(/[^/]+\/$/, ''))}>Up</button>}
                {files.map((f) => (
                  <button
                    className="ai-chat"
                    key={f}
                    onClick={async () =>
                      f.endsWith('/')
                        ? browse(folder + f)
                        : read((await run('browse', { path: folder + f, read: true })) || '')
                    }
                  >
                    {f}
                  </button>
                ))}
                <pre>{content}</pre>
              </>
            )}
          </>
        )}
        {agent && ['Changes', 'Tools', 'Terminal'].includes(tab) && (
          <>
            {tab === 'Tools' && (
              <p>
                Each request shows its initiator, action and result. Commands include version checks and repository
                status or diffs. Python runs in a temporary offline Docker container with approved copies only.
              </p>
            )}
            {data.turns
              ?.flatMap((t: RecordValue) => t.actions ?? [])
              .filter(
                (a: RecordValue) =>
                  tab === 'Tools' ||
                  (tab === 'Changes' ? a.action === 'write' : ['command', 'python'].includes(a.action))
              )
              .map((a: RecordValue, i: number) => (
                <section key={i}>
                  <strong>
                    {a.action} · {a.target}
                  </strong>
                  <small>
                    {when(a.time)} · {a.state}
                  </small>
                  {a.action === 'write' && (
                    <>
                      <b>Before</b>
                      <pre>{a.before}</pre>
                      <b>After</b>
                      <pre>{a.after}</pre>
                    </>
                  )}
                  {a.code && <pre>{a.code}</pre>}
                  <pre>{a.result}</pre>
                </section>
              ))}
          </>
        )}
        {tab === 'Sources' && (
          <>
            <p>{selection?.length ?? data.items?.length ?? 0} selected</p>
            {selection && <button onClick={() => change({ selected: null })}>Select all</button>}
            {data.changes?.map((x: RecordValue, i: number) => (
              <p key={i}>
                {x.change} · {x.title}
              </p>
            ))}
            {data.gaps?.map((g: string, i: number) => (
              <output key={i}>{g}</output>
            ))}
            {sourceSelector(data.items)}
          </>
        )}
        {tab === 'Evidence' && preview && data.items?.some((x: RecordValue) => x.id === preview.ref.id) && (
          <Preview
            key={preview.ref.id}
            data={preview}
            close={() => panel('Sources')}
            run={run}
            show={show}
            pin={(id) => change({ required: toggle(cfg.required, id) })}
            similar={(id) => change({ similar: id })}
          />
        )}
        {tab === 'Context' && (
          <>
            <h3>Context limits</h3>
            <small>Forge estimates the input cost. Model window · {model?.window || 'Unknown'}</small>
            <label>
              Custom context
              <input
                key={cfg.window || 0}
                type="number"
                min={1024}
                max={Math.min(model?.window || 131072, 131072)}
                placeholder="Auto"
                defaultValue={cfg.window || ''}
                onBlur={(e) => {
                  if (e.target.validity.valid && +e.target.value !== (cfg.window || 0))
                    void change({ window: +e.target.value });
                }}
              />
            </label>
            <label>
              Answer reserve
              <select value={cfg.reserve || 1024} onChange={(e) => change({ reserve: +e.target.value })}>
                <option value={256}>Short · 256</option>
                <option value={512}>512</option>
                <option value={1024}>Medium · 1024</option>
                <option value={2048}>2048</option>
                <option value={4096}>Long · 4096</option>
              </select>
            </label>
            <label>
              Reasoning
              <select value={cfg.reasoning || ''} onChange={(e) => change({ reasoning: e.target.value })}>
                <option value="">Default</option>
                {options(model?.reasoning ?? [])}
              </select>
            </label>
            <label>
              All measurements
              <input type="checkbox" checked={!!cfg.all} onChange={(e) => change({ all: e.target.checked })} />
            </label>
            <label>
              Field
              <select value={cfg.field || ''} onChange={(e) => change({ field: e.target.value })}>
                <option value="">Auto</option>
                {options(['vertices', 'triangles', 'instancedTriangles', 'peakHz'])}
              </select>
            </label>
            <label>
              Upper bound
              <input
                type="number"
                defaultValue={cfg.limit}
                onBlur={(e) => change({ limit: e.target.value ? +e.target.value : null })}
              />
            </label>
            <label>
              Include findings
              <input
                type="checkbox"
                checked={cfg.findings !== false}
                onChange={(e) => change({ findings: e.target.checked })}
              />
            </label>
            <label>
              Exact search
              <input type="checkbox" checked={!!cfg.exact} onChange={(e) => change({ exact: e.target.checked })} />
            </label>
            <p>
              {cfg.required?.length || 0} pins · {cfg.similar ? 'Visual match ' + cfg.similar : 'Text query'}
            </p>
            <button onClick={() => change({ required: [], similar: null })}>Clear pins and matches</button>
            {cfg.verification === 'Custom' &&
              providers.map((p) => (
                <label key={p.id}>
                  {p.id}
                  <input
                    type="checkbox"
                    disabled={!agent && p.id !== 'Local'}
                    checked={!!cfg.reviewers?.includes(p.id)}
                    onChange={() => change({ reviewers: toggle(cfg.reviewers, p.id) })}
                  />
                </label>
              ))}
            {data.turns?.length > 0 && <pre>{JSON.stringify(data.turns.at(-1).info, null, 2)}</pre>}
            <h3>Publication history</h3>
            {data.publications?.map((p: RecordValue) => (
              <p key={p.port + p.version}>
                {p.port} · v{p.version} · {when(p.created)}
              </p>
            ))}
          </>
        )}
        {tab === 'Graph' &&
          data.graph?.map((e: RecordValue) => (
            <section key={e.id}>
              <button className="ai-link" onClick={() => open(e.artifact)}>
                {e.title} · {e.locator}
              </button>
              <p>
                {e.a} → {e.relation} · {e.state}
              </p>
              <input
                defaultValue={e.b}
                onBlur={(event) => {
                  if (e.b !== event.target.value)
                    void run('edge', { artifact: e.artifact, edge: e.id, name: event.target.value });
                }}
              />
              <button onClick={() => run('edge', { artifact: e.artifact, edge: e.id, reject: e.state !== 'rejected' })}>
                {e.state === 'rejected' ? 'Restore' : 'Reject'}
              </button>
            </section>
          ))}
        {tab === 'Findings' && (
          <>
            <p>Experimental · shared within the linked RAG</p>
            {finding && (
              <section>
                <select value={finding.type} onChange={(e) => edit({ ...finding, type: e.target.value })}>
                  {options([
                    'Fact',
                    'Observation',
                    'Measurement',
                    'Hypothesis',
                    'Conclusion',
                    'Decision',
                    'Question',
                    'Conflict',
                  ])}
                </select>
                <textarea rows={7} value={finding.text} onChange={(e) => edit({ ...finding, text: e.target.value })} />
                <input
                  placeholder="Criteria"
                  value={finding.criteria || ''}
                  onChange={(e) => edit({ ...finding, criteria: e.target.value })}
                />
                <button
                  className="primary"
                  onClick={async () => {
                    if (
                      await run('finding', {
                        ...finding,
                        id: props.id,
                        finding: finding.id,
                        kind: finding.type,
                        status: 'Saved',
                      })
                    )
                      edit(undefined);
                  }}
                >
                  Save finding
                </button>
                <button onClick={() => edit(undefined)}>Cancel</button>
                {versions.map((v) => (
                  <p key={v.version}>
                    v{v.version} · {v.text}
                  </p>
                ))}
              </section>
            )}
            {data.findings
              ?.filter((f: RecordValue) => f.status !== 'withdrawn')
              .map((f: RecordValue) => (
                <section key={f.id}>
                  <strong>
                    {f.type} · v{f.version}
                  </strong>
                  <small>
                    {f.status} · r{f.rev} · {when(f.created)}
                  </small>
                  <p>{f.text}</p>
                  <small>{f.criteria}</small>
                  {f.hits?.map((h: RecordValue) => (
                    <button key={h.id} onClick={() => open(h.artifact, h.id, h.measurement)}>
                      {h.title} · {h.address}
                    </button>
                  ))}
                  <div className="ai-row">
                    <button
                      onClick={async () => {
                        propose(f);
                        review((await run('versions', { finding: f.id })) || []);
                      }}
                    >
                      Edit
                    </button>
                    {['Confirmed', 'withdrawn'].map((status) => (
                      <button
                        key={status}
                        onClick={() => run('finding', { finding: f.id, version: f.version, text: f.text, status })}
                      >
                        {status === 'Confirmed' ? 'Confirm' : 'Withdraw'}
                      </button>
                    ))}
                  </div>
                </section>
              ))}
          </>
        )}
      </aside>
    </div>
  );
}
