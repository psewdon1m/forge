import { ArrowUpRight, FolderOpen, Plus } from 'lucide-react';
import type { MouseEvent } from 'react';
import type { RecentProject } from './project-api';

function GraphPreview({ graph }: { graph: NonNullable<RecentProject['graph']> }) {
  if (!graph.nodes.length) return <svg viewBox="0 0 320 160" aria-hidden />;
  const boxes = new Map(graph.nodes.map(box => [box.id, box]));
  const x = Math.min(...graph.nodes.map(box => box.x));
  const y = Math.min(...graph.nodes.map(box => box.y));
  const width = Math.max(...graph.nodes.map(box => box.x + box.width)) - x;
  const height = Math.max(...graph.nodes.map(box => box.y + box.height)) - y;
  const pad = Math.max(width, height) * .08;
  return <svg viewBox={`${x - pad} ${y - pad} ${width + pad * 2} ${height + pad * 2}`} role="img" aria-label="Project canvas fit all">
    {graph.links.map(([from, to], index) => {
      const a = boxes.get(from), b = boxes.get(to);
      return a && b && <line key={index} x1={a.x + a.width} y1={a.y + a.height / 2} x2={b.x} y2={b.y + b.height / 2} />;
    })}
    {graph.nodes.map(box => <rect key={box.id} x={box.x} y={box.y} width={box.width} height={box.height} />)}
  </svg>;
}

export function Welcome({ name, recent, drafts, busy, onNew, onOpen, onRecent, onRecentMenu, onDraft, message }: {
  name: string; recent: RecentProject[]; drafts: RecentProject[]; busy: boolean;
  onNew: () => void; onOpen: () => void; onRecent: (id: string, background: boolean) => void;
  onDraft: (id: string, background: boolean) => void; message: string;
  onRecentMenu: (event: MouseEvent<HTMLButtonElement>, item: RecentProject) => void;
}) {
  const date = (value?: string) => value ? new Date(value).toLocaleDateString() : '—';
  return <main className="welcome">
    <header><h1>{name ? 'Hello, ' + name : 'Hello'}</h1>
      <div><button type="button" aria-label="Create a project" disabled={busy} className="primary" onClick={onNew}><Plus size={15} /> New project</button>
        <button type="button" disabled={busy} onClick={onOpen}><FolderOpen size={15} /> Open project</button></div>
    </header>
    {message && <p role="alert">{message}</p>}
    {recent.length > 0 && <section className="welcome-recent" aria-label="Recent projects"><h2>Recent projects</h2>
      <div className="recent-cards">{recent.map(item => <button key={item.id} type="button" aria-label={item.title} disabled={busy}
        aria-haspopup="menu" title="Ctrl-click to open in a background tab"
        onClick={event => onRecent(item.id, event.ctrlKey)} onContextMenu={event => onRecentMenu(event, item)}>
        <GraphPreview graph={item.graph ?? { nodes: [], links: [] }} />
        <strong><span>{item.title}</span><ArrowUpRight size={15} aria-hidden /></strong>
        <span>Created {date(item.createdAt)}</span><span>Last revision {date(item.revisedAt)}</span>
      </button>)}</div>
    </section>}
    {drafts.length > 0 && <section aria-label="Unsaved projects"><h2>Unsaved projects</h2>
      <div className="welcome-drafts">{drafts.map(item => <button key={item.id} disabled={busy}
        title="Ctrl-click to open in a background tab" onClick={event => onDraft(item.id, event.ctrlKey)}>{item.title}</button>)}</div>
    </section>}
  </main>;
}
