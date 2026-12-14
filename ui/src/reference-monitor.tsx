import { usePipelineView } from './pipeline-view';
import type { AssetRef } from './project-api';

export function ReferenceMonitor({ projectId, nodeId, asset, active, expanded = false }: {
  projectId: string; nodeId: string; asset?: AssetRef; active: boolean; expanded?: boolean;
}) {
  const family = projectId + ':' + nodeId;
  const image = usePipelineView(asset && {
    key: family + ':' + asset.versionId, family, name: 'Reference chart',
    selection: { projectId, nodeId, versionId: asset.versionId },
  }, active);
  return <div className={expanded ? 'reference-monitor reference-monitor-expanded' : 'reference-monitor'} aria-label="Reference Monitor image">
    <div ref={image.output} />
    {image.error && <p role="status">{image.error}</p>}
  </div>;
}
