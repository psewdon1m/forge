import { useCallback, useEffect, useState } from 'react';
import type { MetadataDeepStatus, MetadataImportOrigin, MetadataObservation, MetadataSelection } from './project-api';
import { useMetadataReport } from './metadata-report';
import './metadata-evidence.css';

const deepStatus: Record<MetadataDeepStatus, string> = {
  complete: 'Complete',
  notApplicable: 'Not applicable to this format',
  unavailable: 'Extractor unavailable',
  inputLimit: 'Skipped because the file exceeds the reading limit',
  outputLimit: 'Skipped because the extractor exceeded the output limit',
  timedOut: 'Extractor timed out',
  error: 'Extractor failed or returned an invalid result',
};

export function RawMetadata({ projectId, targetId, resultId, versionId, sourceTag }: MetadataSelection & { sourceTag?: string }) {
  const [report, setReport] = useMetadataReport({ projectId, targetId, resultId, versionId }, 'deep');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const scan = useCallback(async () => {
    const api = window.forge?.project;
    if (!api) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await api.metadataDeep({ projectId, targetId, resultId, versionId });
      if (result.ok) setReport(result.value);
      else setMessage(result.error.message);
    } catch {
      setMessage('Could not run deep inspection.');
    } finally {
      setBusy(false);
    }
  }, [projectId, targetId, resultId, versionId, setReport]);

  useEffect(() => {
    if (sourceTag) void scan();
  }, [scan, sourceTag]);

  async function exportReport() {
    setBusy(true);
    setMessage('');
    try {
      const result = await window.forge?.project.exportMetadataDeep({ projectId, targetId, resultId, versionId });
      if (result?.ok && result.value) setMessage('Raw metadata exported.');
      else if (result && !result.ok) setMessage(result.error.message);
    } catch {
      setMessage('Could not export the raw metadata.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="metadata-evidence" aria-label="Raw metadata" aria-busy={busy}>
    <button type="button" disabled={busy} onClick={() => void scan()}>{report ? 'Read Deep result again' : 'Run Deep scan'}</button>
    {report && <button type="button" disabled={busy} onClick={() => void exportReport()}>Export raw JSON</button>}
    {busy && <p role="status">Reading metadata…</p>}
    {message && <p role="status">{message}</p>}
    {report?.extractors.map(({ tool, version, status, tags }) => {
      const match = tool === 'ExifTool' && sourceTag && Object.entries(tags ?? {}).find(([key]) => {
        const groups = key.split(':');
        return key === sourceTag || [groups[0], groups.at(-1)].join(':') === sourceTag;
      });
      return <section key={tool} aria-label={tool}>
        <h3>{tool}{version ? ' ' + version : ''}</h3>
        <p>{deepStatus[status]}</p>
        {match && <details open><summary>{match[0]}</summary><pre>{JSON.stringify(match[1], null, 2)}</pre></details>}
        {tags && <details open={!match}><summary>All extracted tags</summary><pre>{JSON.stringify(tags, null, 2)}</pre></details>}
      </section>;
    })}
  </section>;
}

const zoneStatus = {
  present: 'Present', absent: 'Absent', unsupported: 'Unsupported', unreadable: 'Unreadable', limit: 'Exceeds the reading limit',
};

function Observation({ title, data }: { title: string; data: MetadataObservation }) {
  const { state: { createdAt, modifiedAt, zone, sidecars }, observedAt } = data;
  return <section aria-label={title}>
    <h4>{title}</h4>
    <dl className="metadata-properties">
      <dt>Observed</dt><dd>{new Date(observedAt).toLocaleString()}</dd>
      <dt>Original created</dt><dd>{new Date(createdAt).toLocaleString()}</dd>
      <dt>Original modified</dt><dd>{new Date(modifiedAt).toLocaleString()}</dd>
      <dt>Zone.Identifier</dt><dd>{zoneStatus[zone.status]}{zone.zoneId === undefined ? '' : ' · Zone ' + zone.zoneId}</dd>
      {zone.hostUrl && <><dt>Download URL</dt><dd>{zone.hostUrl}</dd></>}
      {zone.referrerUrl && <><dt>Referrer URL</dt><dd>{zone.referrerUrl}</dd></>}
      {!!sidecars?.length && <><dt>Related sidecars</dt><dd>{sidecars.join(', ')}</dd></>}
    </dl>
  </section>;
}

export function ImportedOrigin({ projectId, targetId, resultId, versionId }: MetadataSelection) {
  const [origins, setOrigins] = useState<MetadataImportOrigin[]>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');

  async function reveal() {
    if (origins) {
      setOrigins(undefined);
      return;
    }
    setPending(true);
    setMessage('');
    try {
      const result = await window.forge?.project.metadataOrigin({ projectId, targetId, resultId, versionId });
      if (result?.ok) setOrigins(result.value);
      else setMessage(result?.error.message ?? 'Could not read the import source.');
    } catch {
      setMessage('Could not read the import source.');
    } finally {
      setPending(false);
    }
  }

  return <section className="metadata-evidence" aria-label="Import source">
    <button type="button" aria-expanded={!!origins} disabled={pending} onClick={() => void reveal()}>
      {origins ? 'Hide import source' : 'Show import source'}
    </button>
    {message && <p role="status">{message}</p>}
    {origins?.length === 0 && <p>No source observations are saved for this version in this profile.</p>}
    {origins?.map(origin => <section key={origin.file}>
      <h3>{origin.file}</h3>
      <Observation title="First observation" data={origin.first} />
      {origin.last.observedAt !== origin.first.observedAt && <Observation title="Latest observation" data={origin.last} />}
    </section>)}
  </section>;
}
