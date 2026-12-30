import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, Bot, BookOpen, CircleHelp, Copy, FileText, Grid2X2, History, Plug, ShieldCheck, Zap } from 'lucide-react';
import { agentArticles } from './agent-guide';
import { DocumentationOutline, DocumentationSection } from './documentation-workspace';
import type { AgentGrant } from './project-api';
import './agents-workspace.css';

type Props = { page: string; onPage: (id: string) => void; onLogs: () => void; onAI: () => void; onGuide: (id: string) => void };
const groups = [
  { title: 'Access', articles: agentArticles.slice(0, 2) },
  { title: 'Guide', articles: agentArticles.slice(2, 6) },
  { title: 'Reference', articles: agentArticles.slice(6) },
];
const icons: Record<string, typeof ShieldCheck> = {
  'agent-bridge': ShieldCheck, 'agent-connect': Plug, 'agent-start': BookOpen, 'agent-canvases': Grid2X2,
  'agent-ai': Bot, 'agent-workflows': Zap, 'agent-tools': FileText, 'agent-troubleshooting': CircleHelp,
};
type Access = { profile: string; clients: AgentGrant[] };

export function AgentsIcon() {
  return <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"
    fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
    <path strokeWidth="1.8" d="M6.9 16.1Q3 15.4 3 11.1C1.7 5.6 5.9 1.5 12 1.5S22.3 5.6 21 11.1Q21 15.4 17.1 16.1L16.6 19.6Q16.2 22.4 12 22.4T7.4 19.6Z" />
    <g fill="currentColor" stroke="none">
      <path d="M5.3 10.6Q5.4 7.5 8.4 8.1Q11.5 8.6 10.3 11.8Q9.6 14 7.3 13.2Q5.1 12.6 5.3 10.6Z" />
      <path d="M18.7 10.6Q18.6 7.5 15.6 8.1Q12.5 8.6 13.7 11.8Q14.4 14 16.7 13.2Q18.9 12.6 18.7 10.6Z" />
      <path d="M12 12.6L13.7 15.7Q13.8 16.8 12 16.1Q10.2 16.8 10.3 15.7Z" />
    </g>
    <path strokeWidth="1.35" d="M9.6 18.8L10 21.9M12 18.8V22M14.4 18.8L14 21.9" />
  </svg>;
}

export function AgentsWorkspace({ page, onPage, onLogs, onAI, onGuide }: Props) {
  const article = agentArticles.find(item => item.id === page) ?? agentArticles[0];
  const Icon = icons[article.id];
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    scroll.current?.scrollTo({ top: 0 });
    setMessage('');
  }, [page]);
  const [access, setAccess] = useState<Access>();
  const [models, setModels] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const api = window.forge?.project;
  useEffect(() => {
    if (!api) return;
    let active = true;
    const refresh = () => {
      void api.agentPermissions().then(result => {
        if (active && result.ok) setAccess(result.value);
      }).catch(() => { if (active) setMessage('Could not read agent permissions.'); });
    };
    refresh();
    void api.ai({ op: 'connections' }).then(result => {
      if (!active || !result.ok) return;
      const values: Record<string, string> = {};
      for (const item of result.value.clients) {
        values[item.id] = !item.enabled ? 'Disconnected' : item.models.length
          ? item.models.length + (item.models.length === 1 ? ' model' : ' models')
          : item.status === 'Stopped' ? 'Stopped' : item.status ? 'Check failed' : 'Not checked';
      }
      setModels(values);
    }).catch(() => { if (active) setMessage('Model status unavailable.'); });
    const unsubscribe = api.onAgent(event => {
      if (event.kind === 'permissions' || event.kind === 'revoke') refresh();
    });
    return () => { active = false; unsubscribe(); };
  }, [api]);

  async function revoke(client?: AgentGrant['client'], workflowsOnly = false) {
    if (!api || !access || busy) return;
    setBusy(true);
    try {
      const result = await api.agentRevoke(client ? { client, workflowsOnly } : undefined);
      if (!result.ok) throw new Error(result.error.message);
      setAccess({ ...access, clients: result.value });
      setMessage(workflowsOnly ? 'Workflow permission revoked.' : 'Access revoked.');
    } catch {
      setMessage('Could not save the permission change.');
    } finally { setBusy(false); }
  }
  const launcher = access && access.profile + '\\MCP\\forge-mcp.mjs';
  const codex = access && 'codex mcp add forge -- node "' + launcher + '" Codex "' + access.profile + '"';
  const antigravity = access && JSON.stringify({ mcpServers: {
    forge: { command: 'node', args: [launcher, 'Antigravity', access.profile] },
  } }, null, 2);
  function snippet(title: string, value: string) {
    return <div className="agents-snippet">
      <header><strong>{title}</strong><button type="button" data-help="Copy the configuration for this Forge profile."
        onClick={() => void navigator.clipboard.writeText(value).then(() => setMessage(title + ' copied.'), () => setMessage('Select the text to copy it.'))}>
        <Copy size={14} /> Copy
      </button></header>
      <pre>{value}</pre>
    </div>;
  }

  const permissions = page === 'agent-bridge';
  const connect = page === 'agent-connect';
  return <main className="documentation-workspace agents-workspace">
    <aside className="documentation-sidebar">
      <h1>Agents</h1>
      <select className="documentation-mobile" aria-label="Agent section" value={page}
        onChange={event => onPage(event.currentTarget.value)}>
        {agentArticles.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select>
      <nav aria-label="Agent sections">
        {groups.map(group => <div className="documentation-nav-group" key={group.title}>
          <h2>{group.title}</h2>
          {group.articles.map(item => {
            const SectionIcon = icons[item.id];
            return <button type="button" key={item.id} aria-current={page === item.id ? 'page' : undefined}
              data-help={item.summary} onClick={() => onPage(item.id)}>
              <SectionIcon size={16} aria-hidden />{item.title}
            </button>;
          })}
        </div>)}
      </nav>
    </aside>
    <div className="documentation-scroll" ref={scroll} tabIndex={0} aria-label={article.title}>
      <div className="documentation-reader">
        <article className="documentation-article">
          <header className="documentation-header">
            <div className="documentation-title"><Icon size={24} aria-hidden /><h2>{article.title}</h2></div>
            <p>{article.summary}</p>
            <div className="agent-actions">
              <button type="button" onClick={() => onGuide(article.id)} data-help="Open this topic in Documentation.">
                <BookOpen size={15} aria-hidden /> Documentation <ArrowUpRight size={14} aria-hidden />
              </button>
              <button type="button" onClick={onAI} data-help="Open Settings → AI to sign in, check a local engine or review the available models.">
                <Bot size={15} aria-hidden /> AI settings
              </button>
              <button type="button" onClick={onLogs} data-help="Review permissions, agent link checks, denied network requests and workflow outcomes.">
                <History size={15} aria-hidden /> Logs
              </button>
            </div>
          </header>
          {(permissions || connect) && (!api ? <p>Open Forge Desktop to connect local agents.</p> :
            !access ? <p>{message || 'Loading agent settings…'}</p> : permissions ?
            <section className="documentation-section" aria-label="Permissions">
              <p>Model counts come from the last connection check. Project and workflow permissions apply to MCP across this profile. Choose tools separately in each Agent chat. Project access allows creating starter documents through Project Setup. Create SSH keys on the card in Forge.</p>
              <div className="agent-grants">
                {access.clients.map(item => <article key={item.client}>
                  <strong>{item.client}</strong>
                  <dl>
                    <dt>Last model check</dt><dd>{models[item.client] ?? '—'}</dd>
                    <dt>Project access</dt><dd>{item.access ? 'Allowed' : 'Not granted'}</dd>
                    <dt>Link Inspection</dt><dd>Local checks and saved reports</dd>
                    <dt>Project Setup</dt><dd>{item.access ? 'Starter documents' : 'Not granted'}</dd>
                    <dt>Workflow runs</dt><dd>{item.workflows ? 'Allowed for profile' : item.access ? 'Ask each time' : 'Not granted'}</dd>
                    {item.running && <><dt>Current request</dt><dd>Workflow in progress</dd></>}
                  </dl>
                  <div className="agent-grant-actions">
                    <button type="button" disabled={busy || (!item.workflows && !item.running)}
                      data-help="Cancel the current workflow and ask before the next run. Project access stays enabled."
                      onClick={() => void revoke(item.client, true)}>{item.running && !item.workflows ? 'Cancel workflow' : 'Reset workflow permission'}</button>
                    <button type="button" disabled={busy || !item.access}
                      data-help="Cancel this client’s pending requests and revoke both permissions. Other clients keep their access."
                      onClick={() => void revoke(item.client)}>Revoke access</button>
                  </div>
                </article>)}
              </div>
              <button type="button" disabled={busy || !access.clients.some(item => item.access)} onClick={() => void revoke()}
                data-help="Revoke MCP access for all three clients and stop pending agent work. Model sign-ins stay connected.">Disconnect agents</button>
            </section> :
            <section className="documentation-section" aria-label="Client configurations">
              {snippet('Codex', codex!)}
              {snippet('Antigravity', antigravity!)}
            </section>)}
          {article.sections.map((section, index) =>
            <DocumentationSection key={section.title} section={section} index={index} />)}
          {message && access && <output role="status">{message}</output>}
        </article>
        <DocumentationOutline
          topics={article.sections.map((section, i) => ({ title: section.title, id: 'doc-section-' + i }))}
          onSelect={id => {
            const heading = scroll.current?.querySelector<HTMLElement>('#' + id);
            heading?.scrollIntoView({ block: 'start' });
            heading?.focus({ preventScroll: true });
          }} />
      </div>
    </div>
  </main>;
}
