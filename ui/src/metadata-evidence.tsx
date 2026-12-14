import { useState } from 'react';
import type { MetadataDeepStatus, MetadataImportOrigin, MetadataObservation, MetadataSelection } from './project-api';
import { readerIssueText, useMetadataReport } from './metadata-report';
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

function ProtectedTag({ selection, fileSha256, reader, tag, kind }: {
  selection: MetadataSelection; fileSha256: string; reader: string; tag: string; kind: 'path' | 'URL';
}) {
  const [value, setValue] = useState<unknown>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');

  async function toggle() {
    if (value !== undefined) {
      setValue(undefined);
      return;
    }
    setMessage('');
    setPending(true);
    try {
      const result = await window.forge?.project.metadataProtectedTag({ ...selection, fileSha256, reader, key: tag });
      if (result?.ok && result.value !== null && result.value !== undefined) setValue(result.value);
      else setMessage(result && !result.ok ? result.error.message : 'The private value is unavailable.');
    } catch {
      setMessage('The private value is unavailable.');
    } finally {
      setPending(false);
    }
  }

  return <li>
    <code>{tag}</code>{' '}
    <button type="button" disabled={pending} aria-expanded={value !== undefined} aria-label={
      (value === undefined ? 'Reveal private ' : 'Hide private ') + kind + ' for ' + tag
    } onClick={() => void toggle()}>{(value === undefined ? 'Reveal private ' : 'Hide private ') + kind}</button>
    {message && <p role="status">{message}</p>}
    {value !== undefined && <pre>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>}
  </li>;
}

export function RawMetadata({ projectId, targetId, resultId, versionId, sourceTag, canRerun }: MetadataSelection & {
  sourceTag?: string; canRerun: boolean;
}) {
  const [report, setReport] = useMetadataReport({ projectId, targetId, resultId, versionId }, 'deep');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function scan() {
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
  }

  async function exportReport() {
    setBusy(true);
    setMessage('');
    try {
      const result = await window.forge?.project.exportMetadataDeep({ projectId, targetId, resultId, versionId });
      if (result?.ok && result.value) setMessage('Inspection summary exported.');
      else if (result && !result.ok) setMessage(result.error.message);
    } catch {
      setMessage('Could not export the inspection summary.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="metadata-evidence" aria-label="Raw metadata" aria-busy={busy}>
    {(canRerun || report) && <div className="metadata-report-actions">
      {canRerun && <button type="button" disabled={busy} onClick={() => void scan()}>Re-run Deep</button>}
      {report && <button type="button" disabled={busy} onClick={() => void exportReport()}>Export inspection summary</button>}
    </div>}
    {busy && <p role="status">Reading metadata…</p>}
    {message && <p role="status">{message}</p>}
    {report?.extractors.map(({ tool, version, status, reason, tags, protectedPathTags }) => {
      const match = tool === 'ExifTool' && sourceTag && Object.entries(tags ?? {}).find(([key]) => {
        const groups = key.split(':');
        return key === sourceTag || [groups[0], groups.at(-1)].join(':') === sourceTag;
      });
      const fileSha256 = report.fileSha256;
      return <section key={tool} aria-label={tool}>
        <h3>{tool}{version ? ' ' + version : ''}</h3>
        <p>{reason ? readerIssueText[reason] : deepStatus[status]}</p>
        {match && <details open><summary>{match[0]}</summary><pre>{JSON.stringify(match[1], null, 2)}</pre></details>}
        {tags && <details><summary>Show private extracted tags</summary><pre>{JSON.stringify(tags, null, 2)}</pre></details>}
        {!!protectedPathTags?.length && fileSha256 && <section aria-label="Protected locations">
          <p>Paths and URLs can contain identifying information or tokens. Reveal them only in a private view.</p>
          <ul>{protectedPathTags.map(tag => <ProtectedTag key={fileSha256 + ':' + tag}
            selection={{ projectId, targetId, resultId, versionId }} fileSha256={fileSha256}
            reader={tool} tag={tag}
            kind={JSON.stringify(tags?.[tag])?.includes('"Private URL present"') ? 'URL' : 'path'} />)}</ul>
        </section>}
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
    <dl className="metadata-properties metadata-origin-properties">
      <div><dt>Observed</dt><dd>{new Date(observedAt).toLocaleString()}</dd></div>
      <div><dt>Original created</dt><dd>{new Date(createdAt).toLocaleString()}</dd></div>
      <div><dt>Original modified</dt><dd>{new Date(modifiedAt).toLocaleString()}</dd></div>
      <div><dt>Zone.Identifier</dt><dd>{zoneStatus[zone.status]}{zone.zoneId === undefined ? '' : ' · Zone ' + zone.zoneId}</dd></div>
      {zone.hostUrl && <div><dt>Download URL</dt><dd>{zone.hostUrl}</dd></div>}
      {zone.referrerUrl && <div><dt>Referrer URL</dt><dd>{zone.referrerUrl}</dd></div>}
      {!!sidecars?.length && <div><dt>Related sidecars</dt><dd>{sidecars.join(', ')}</dd></div>}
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
