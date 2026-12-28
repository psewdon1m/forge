import { useLayoutEffect } from 'react';
import { getViewportForBounds, useReactFlow, useStoreApi, ViewportPortal } from '@xyflow/react';
import type { AgentPlan } from './agent-graph';
import './agent-viewport.css';

export type Preview = { plan: AgentPlan; count: number; client: string };

export function AgentViewport({ preview }: { preview: Preview }) {
  const flow = useReactFlow();
  const store = useStoreApi();
  const { plan, count } = preview;
  useLayoutEffect(() => {
    const boxes = [...plan.nodes, ...plan.links.flatMap(link => [link.from, link.to])];
    const { width, height, minZoom, maxZoom } = store.getState();
    if (!boxes.length || !width || !height) return;
    const left = Math.min(...boxes.map(box => box.x));
    const top = Math.min(...boxes.map(box => box.y));
    const right = Math.max(...boxes.map(box => box.x + box.width));
    const bottom = Math.max(...boxes.map(box => box.y + box.height));
    const viewport = flow.getViewport();
    if (left * viewport.zoom + viewport.x >= 0 && top * viewport.zoom + viewport.y >= 0 &&
        right * viewport.zoom + viewport.x <= width && bottom * viewport.zoom + viewport.y <= height) return;
    const bounds = { x: left, y: top, width: right - left, height: bottom - top };
    void flow.setViewport(getViewportForBounds(bounds, width, height, minZoom, Math.min(maxZoom, 1), .15));
  }, [plan, flow, store]);
  const nodes = plan.nodes.slice(0, count);
  const links = plan.links.slice(0, Math.max(0, count - plan.nodes.length));
  return <ViewportPortal><div className="agent-preview" aria-hidden="true">
    {nodes.map(node => <div key={node.id} style={{ left: node.x, top: node.y, width: node.width, height: node.height }}>{node.label}</div>)}
    <svg width="1" height="1">
      <defs><marker id="agent-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
        <path d="M0 0L8 4L0 8Z" fill="currentColor" />
      </marker></defs>
      {links.map(({ from, to, label }, index) => {
        const x = from.x + from.width, y = from.y + from.height / 2;
        const end = to.x, bottom = to.y + to.height / 2;
        const middle = (x + end) / 2;
        return <g key={index}>
          <path d={'M' + x + ' ' + y + 'H' + middle + 'V' + bottom + 'H' + end} markerEnd="url(#agent-arrow)" />
          <text x={middle} y={(bottom + y) / 2 - 6}>{label}</text>
        </g>;
      })}
    </svg>
  </div></ViewportPortal>;
}
