import { ArrowUpRight, FolderOpen, Plus } from 'lucide-react';
import type { MouseEvent } from 'react';
import { getSmoothStepPath, Position } from '@xyflow/react';
import { arrowPathData } from './space-arrows';
import { schemeLabels } from './scheme-canvas';
import type { RecentProject } from './project-api';

export function GraphPreview({ graph, label = 'Project canvas fit all', atScale = false }: {
  graph: NonNullable<RecentProject['graph']>; label?: string; atScale?: boolean;
}) {
  const groups = graph.groups ?? [];
  const shapes = [...groups, ...graph.nodes];
  if (!shapes.length) return <svg viewBox="0 0 320 160" aria-hidden />;
  const boxes = new Map(graph.nodes.map(box => [box.id, box]));
  const x = Math.min(...shapes.map(box => box.x));
  const y = Math.min(...shapes.map(box => box.y));
  const width = Math.max(...shapes.map(box => box.x + box.width)) - x;
  const height = Math.max(...shapes.map(box => box.y + box.height)) - y;
  const pad = Math.max(width, height, 1) * .06;
  const origin = groups[0] ?? { x, y, width, height };
  const viewBox = atScale ? `${origin.x} ${origin.y} ${origin.width} ${origin.height}`
    : `${x - pad} ${y - pad} ${width + pad * 2} ${height + pad * 2}`;
  return <svg viewBox={viewBox} width={atScale ? origin.width : undefined} height={atScale ? origin.height : undefined}
    overflow={atScale ? 'visible' : undefined} role="img" aria-label={label}>
    {groups.map(box => <rect key={box.id} className="minimap-node minimap-group" data-space-color={box.color} data-group-id={box.id}
      vectorEffect="non-scaling-stroke" x={box.x} y={box.y} width={box.width} height={box.height} />)}
    {graph.links.map(([from, to], index) => {
      const source = boxes.get(from), target = boxes.get(to);
      if (!source || !target) return null;
      const [path] = getSmoothStepPath({ sourceX: source.x + source.width, sourceY: source.y + source.height / 2,
        sourcePosition: Position.Right, targetX: target.x, targetY: target.y + target.height / 2, targetPosition: Position.Left, borderRadius: 0 });
      return <path className="minimap-edge" vectorEffect="non-scaling-stroke" key={index} d={path} fill="none" />;
    })}
    {graph.nodes.map(box => box.arrow ? <path key={box.id} className="minimap-arrow" data-node-id={box.id}
      data-space-color={box.color} vectorEffect="non-scaling-stroke"
      d={arrowPathData(box.arrow.points.map(point => ({ x: box.x + point.x * box.width, y: box.y + point.y * box.height })))} />
      : <g key={box.id} data-space-color={box.color}>
        <rect className="minimap-node" data-node-id={box.id} data-space-color={box.color}
          vectorEffect="non-scaling-stroke" x={box.x} y={box.y} width={box.width} height={box.height} />
        {atScale && <svg x={box.x} y={box.y} width={box.width} height={box.height} overflow="hidden">
          <text className="template-preview-title" x={10} y={Math.min(21, box.height - 4)}>
            {box.label || (box.kind && Object.hasOwn(schemeLabels, box.kind) ? schemeLabels[box.kind as keyof typeof schemeLabels] : '')}
          </text>
          {box.height > 34 && <path className="template-preview-header" d={'M0 32 H' + box.width} />}
        </svg>}
      </g>)}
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
