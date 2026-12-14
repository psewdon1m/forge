import { createContext, useEffect, useMemo, useState } from 'react';
import type { useLiveMetadata } from './metadata-plain';
import type { useLivePalettes } from './palette-plain';
import type { DataLink, DatasetWorkbook } from './project-api';

type Source = [linkId: string, resultId?: string];
type DatasetInputs = [nodeId: string, sources: Source[]][];
const parallelRefreshes = 4;
const retryable = new Set(['CORE_BUSY', 'PROJECT_BUSY', 'REVISION_CONFLICT']);
export const LiveDatasets = createContext<ReadonlyMap<string, DatasetWorkbook>>(new Map());

export function useLiveDatasetWorkbooks(projectId: string, links: DataLink[], palettes: ReturnType<typeof useLivePalettes>,
  metadata: ReturnType<typeof useLiveMetadata>, sourceVersions: ReadonlyMap<string, string>, revision: number, paused: boolean) {
  const [cache, setCache] = useState<{ projectId: string; revision: number; key: string; workbooks: Map<string, DatasetWorkbook> }>();
  const [reportRevision, updateReports] = useState(0);
  useEffect(() => window.forge?.project.onMetadataReport(changed => {
    if (changed === projectId) updateReports(value => value + 1);
  }), [projectId]);
  const inputs = new Map<string, Source[]>();
  for (const link of links) {
    const liveFiles = link.dataType === 'FileCollection' || (link.dataType === 'TableSource' && link.source.portId === 'out');
    if (link.target.portId !== 'data' ||
      (!liveFiles && !['TabularData', 'ColorPalette', 'ChecklistCompletionRecords', 'MetadataCollection', 'CalendarRecords'].includes(link.dataType))) continue;
    const id = link.target.nodeId;
    const list = inputs.get(id) ?? [];
    const result = link.dataType === 'MetadataCollection' ? metadata.get(link.source.nodeId) : undefined;
    const resultId = liveFiles ? sourceVersions.get(link.source.nodeId) : link.dataType === 'ColorPalette' ? palettes.get(link.source.nodeId)?.summary?.id
      : result ? (!result.pending ? result.summary?.id : undefined)
      : link.dataType === 'MetadataCollection' ? sourceVersions.get(link.source.nodeId) : undefined;
    list.push([link.id, resultId]);
    inputs.set(id, list);
  }
  const key = JSON.stringify([...inputs]);

  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !projectId || paused || key === '[]') return;
    let active = true;
    const datasets: DatasetInputs = JSON.parse(key);
    const pending = datasets.values();

    async function refresh(nodeId: string) {
      try {
        while (active) {
          const reply = await api!.datasetWorkbook({ projectId, nodeId });
          if (!active) return;
          if (reply.ok) {
            setCache(previous => {
              const matches = previous?.projectId === projectId && previous.revision === revision && previous.key === key;
              const workbooks = new Map(matches ? previous.workbooks : undefined);
              workbooks.set(nodeId, reply.value.workbook);
              return { projectId, revision, key, workbooks };
            });
            return;
          }
          if (!retryable.has(reply.error.code)) return;
          await new Promise(resolve => window.setTimeout(resolve, 200));
        }
      } catch {
        // The workbook's saved sheets are still available if the project closes during the read.
      }
    }
    async function refreshPending() {
      for (const [nodeId] of pending) {
        if (!active) return;
        await refresh(nodeId);
      }
    }
    for (let worker = 0; worker < Math.min(parallelRefreshes, datasets.length); worker++) void refreshPending();
    return () => { active = false; };
  }, [key, paused, projectId, reportRevision, revision]);

  return useMemo(() => cache?.projectId === projectId && cache.revision === revision && cache.key === key
    ? cache.workbooks : new Map<string, DatasetWorkbook>(), [cache, key, projectId, revision]);
}
