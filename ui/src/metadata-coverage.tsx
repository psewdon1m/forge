import { useEffect, useState } from 'react';
import type { MetadataAutoStatus, MetadataSelection } from './project-api';

const stageNames = {
  basic: 'Basic', origin: 'Origin', deep: 'Deep', rawTags: 'Raw tags', structure: 'Structure',
  embeddedAssets: 'Embedded assets', forensic: 'Forensic', intelligence: 'Intelligence', privacyRisk: 'Privacy risks',
} as const;

const stateNames = {
  queued: 'Queued', running: 'Running', ready: 'Ready', partial: 'Partial',
  unavailable: 'Unavailable', failed: 'Failed', unsupported: 'Unsupported', canceled: 'Canceled',
};

const riskNames: Record<string, string> = {
  location: 'Location metadata', alternateImage: 'An alternate image or preview', deviceIdentifier: 'A device identifier',
  unexaminedSurface: 'Unexamined content or structures', embeddedResource: 'Embedded resources',
  embeddedPath: 'Embedded filesystem path',
  resourceReference: 'Resource references', cryptographicProvenance: 'Content credentials',
  documentHistory: 'Document revision history', trailingData: 'Data after the logical end of the file',
  recoverableResource: 'Recoverable resources', readableContent: 'Readable content', faceRegion: 'Possible face regions',
  importObservation: 'Private import observations',
};

const riskActions: Record<string, string> = {
  removeMetadata: 'Review metadata removal', reviewRepresentations: 'Review embedded representations',
  reviewCoverage: 'Check coverage before publication', rebuild: 'Review a fresh reconstruction',
  reviewProvenance: 'Review provenance', reviewContent: 'Review the visible or audible content',
};

function useAutoStatus({ projectId, targetId, resultId, versionId }: MetadataSelection) {
  const [snapshot, setSnapshot] = useState<{ versionId: string; resultId: string; status: MetadataAutoStatus | null }>();
  useEffect(() => {
    const api = window.forge?.project;
    if (!api) return;
    let active = true;
    let timer: number | undefined;
    let readId = 0;
    async function read() {
      window.clearTimeout(timer);
      const id = ++readId;
      const result = await api?.metadataAutoStatus({ projectId, targetId, resultId, versionId }).catch(() => undefined);
      if (!active || id !== readId) return;
      if (result?.ok) setSnapshot({ resultId, versionId, status: result.value });
      timer = window.setTimeout(read, result?.ok && result.value?.finished ? 6000 : 750);
    }
    void read();
    const remove = api.onMetadataReport(changed => { if (changed === projectId) void read(); });
    return () => { active = false; window.clearTimeout(timer); remove(); };
  }, [projectId, targetId, resultId, versionId]);
  return snapshot?.versionId === versionId && snapshot.resultId === resultId ? snapshot.status : undefined;
}

export function MetadataAutoCoverage({ risks, ...selection }: MetadataSelection & { risks?: boolean }) {
  const status = useAutoStatus(selection);
  if (!status) return <p role="status">Waiting for the current analysis queue…</p>;

  if (risks) {
    const scan = status.stages.privacyRisk;
    return <section className="metadata-evidence" aria-label="Privacy risks">
      <p role="status">{stateNames[scan.status]}</p>
      {scan.detail && <p>{scan.detail}</p>}
      {!!status.risks.length && <ul>{status.risks.map(risk => <li key={risk.kind}>
        <strong>{riskNames[risk.kind] ?? risk.kind}</strong>
        {' · '}{stageNames[risk.observedBy]}{' · '}{riskActions[risk.action]}
      </li>)}</ul>}
      {!status.risks.length && scan.status === 'ready' && <p>No risks in the inspected categories were detected.</p>}
    </section>;
  }

  return <section className="metadata-evidence" aria-label="Automatic analysis coverage">
    <p role="status">{status.completed.toLocaleString()} of {status.total.toLocaleString()} files processed</p>
    <table aria-label="Metadata analysis passes">
      <thead><tr><th scope="col">Pass</th><th scope="col">Coverage</th><th scope="col">Detail</th></tr></thead>
      <tbody>{(Object.keys(stageNames) as (keyof typeof stageNames)[]).map(pass => {
        const stage = status.stages[pass];
        return <tr key={pass}>
          <th scope="row">{stageNames[pass]}</th><td>{stateNames[stage.status]}</td><td>{stage.detail}</td>
        </tr>;
      })}</tbody>
    </table>
  </section>;
}
