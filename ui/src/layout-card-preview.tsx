import { createContext, useContext, useMemo } from 'react';
import { layoutCanvasId, type LayoutLayer } from '../../apps/desktop/layout-artwork.mjs';
import { paintBackground, readLayoutPaint } from '../../apps/desktop/layout-paint.mjs';
import { useLayoutArtworkMedia } from './layout-artwork-media';
import { LayoutArtworkView } from './layout-artwork-view';
import { useLayoutImports, type LayoutInput } from './layout-import-panel';
import { layoutExtents, readCanvasLayers, readLayout } from './layout-model';
import type { WorkflowConfig } from './workflow-controls';

export const LayoutPreviewInputs = createContext<{
  byNode: ReadonlyMap<string, { inputs: LayoutInput[]; revision: string }>;
  directoryEpoch: number;
}>({ byNode: new Map(), directoryEpoch: 0 });

export function LayoutCardPreview({ projectId, nodeId, config, importRevision, ready, active }: {
  projectId: string; nodeId: string; config: WorkflowConfig; importRevision: string; ready: boolean; active: boolean;
}) {
  const { canvas, canvasLayers, canvasColor } = config;
  const { byNode, directoryEpoch } = useContext(LayoutPreviewInputs);
  const input = byNode.get(nodeId);
  const frames = useMemo(() => ready ? [...readLayout(canvas), readCanvasLayers(canvasLayers)] : [], [ready, canvas, canvasLayers]);
  const bounds = useMemo(() => layoutExtents(frames), [frames]);
  const usedSources = useMemo(() => {
    const ids = new Set<string>();
    function collect(layers: LayoutLayer[]) {
      for (const layer of layers) {
        if (layer.hidden) continue;
        if ((layer.kind === 'image' || layer.kind === 'video') && layer.source) ids.add(layer.source);
        if (layer.children) collect(layer.children);
      }
    }
    for (const frame of frames) collect(frame.items);
    return ids;
  }, [frames]);
  const { catalog } = useLayoutImports(projectId, nodeId, input?.inputs ?? [], importRevision, input?.revision ?? '',
    directoryEpoch, active && !!usedSources.size, usedSources);
  const { images } = useLayoutArtworkMedia(projectId, nodeId, catalog.filter(source => usedSources.has(source.id)), active, 512);
  const padding = bounds ? Math.max(bounds.width, bounds.height) * .05 : 0;
  return <div className="layout-card-preview" style={{ background: paintBackground(readLayoutPaint(canvasColor, '#ffffff')) }}>
    <svg role="img" aria-label="Framework canvas preview" preserveAspectRatio="xMidYMid meet"
      viewBox={bounds ? `${bounds.x - padding} ${bounds.y - padding} ${bounds.width + 2 * padding} ${bounds.height + 2 * padding}` : '0 0 1 1'}>
      {bounds && frames.filter(frame => frame.id !== layoutCanvasId || frame.items.length).map(frame => <g key={frame.id}
        data-frame-id={frame.id} transform={`translate(${frame.x} ${frame.y})`}>
        <LayoutArtworkView frame={frame} images={images}/>
      </g>)}
    </svg>
  </div>;
}
