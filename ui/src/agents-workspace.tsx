import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, CircleHelp, Copy, FileText, Grid2X2, History, Plug, ShieldCheck, Zap } from 'lucide-react';
import { agentArticles } from './agent-guide';
import { DocumentationOutline, DocumentationSection } from './documentation-workspace';
import type { AgentGrant } from './project-api';
import './agents-workspace.css';

type Props = { page: string; onPage: (id: string) => void; onLogs: () => void; onGuide: (id: string) => void };
const groups = [
  { title: 'Access', articles: agentArticles.slice(0, 2) },
  { title: 'Guide', articles: agentArticles.slice(2, 5) },
  { title: 'Reference', articles: agentArticles.slice(5) },
];
const icons: Record<string, typeof ShieldCheck> = {
  'agent-bridge': ShieldCheck, 'agent-connect': Plug, 'agent-start': BookOpen, 'agent-canvases': Grid2X2,
  'agent-workflows': Zap, 'agent-tools': FileText, 'agent-troubleshooting': CircleHelp,
};
type Access = { profile: string; clients: AgentGrant[] };

export function AgentsWorkspace({ page, onPage, onLogs, onGuide }: Props) {
  const article = agentArticles.find(item => item.id === page) ?? agentArticles[0];
  const Icon = icons[article.id];
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    scroll.current?.scrollTo({ top: 0 });
    setMessage('');
  }, [page]);
  const [access, setAccess] = useState<Access>();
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
              <button type="button" onClick={onLogs} data-help="Review permission decisions, agent activity and workflow outcomes.">
                <History size={15} aria-hidden /> Logs
              </button>
            </div>
          </header>
          {(permissions || connect) && (!api ? <p>Open Forge Desktop to connect local agents.</p> :
            !access ? <p>{message || 'Loading agent settings…'}</p> : permissions ?
            <section className="documentation-section" aria-label="Permissions">
              <div className="agent-grants">
                {access.clients.map(item => <article key={item.client}>
                  <strong>{item.client}</strong>
                  <dl>
                    <dt>Project access</dt><dd>{item.access ? 'Allowed' : 'Not granted'}</dd>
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
                data-help="Revoke both clients’ permissions, cancel pending requests and stop running agent scripts.">Disconnect agents</button>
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
