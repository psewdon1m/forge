import { useEffect, useState } from 'react';
import type { MetadataReaderIssue, MetadataReports, MetadataSelection } from './project-api';

export const readerIssueText: Record<MetadataReaderIssue, string> = {
  tool_missing: 'Tool missing',
  input_limit: 'Input exceeds the reader limit',
  output_limit: 'Reader exceeded the output limit',
  timed_out: 'Reader timed out',
  reader_failed: 'Reader failed',
};

export function useMetadataReport<K extends keyof MetadataReports>(
  { projectId, targetId, resultId, versionId }: MetadataSelection, reportKind: K,
) {
  const [report, setReport] = useState<MetadataReports[K]>();
  useEffect(() => {
    const api = window.forge?.project;
    if (!api) return;
    let active = true;
    let readId = 0;
    async function read() {
      const id = ++readId;
      const result = await api?.metadataReport({ projectId, targetId, resultId, versionId, reportKind }).catch(() => undefined);
      if (active && id === readId && result?.ok) setReport(result.value ?? undefined);
    }
    void read();
    const remove = api.onMetadataReport(changed => { if (changed === projectId) void read(); });
    return () => { active = false; remove(); };
  }, [projectId, targetId, resultId, versionId, reportKind]);
  return [report, setReport] as const;
}
