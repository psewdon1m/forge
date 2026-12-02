import { useState } from 'react';
import { formatBytes } from './byte-size';
import type { MetadataForensic, MetadataSelection } from './project-api';

const confidence: Record<MetadataForensic['findings'][number]['confidence'], string> = {
  observed: 'Observed',
  computed: 'Computed',
  recorded: 'Recorded assertion',
  verified: 'Verified',
  hypothesis: 'Hypothesis',
};

const statuses: Record<MetadataForensic['checks'][number]['status'], string> = {
  complete: 'Complete',
  partial: 'Partial',
  unsupported: 'Unsupported',
  limit: 'Limit reached',
  unavailable: 'Unavailable',
};
const c2paState: Record<string, string> = {
  trusted: 'Valid asset binding and trusted signer',
  validUntrusted: 'Valid asset binding, signer untrusted',
  invalid: 'Invalid manifest or asset binding',
  incomplete: 'Verification incomplete',
};

export function ForensicEvidence(selection: MetadataSelection) {
  const [report, setReport] = useState<MetadataForensic>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function run() {
    setBusy(true);
    setMessage('');
    try {
      const result = await window.forge?.project.metadataForensic(selection);
      if (result?.ok) setReport(result.value);
      else setMessage(result?.error.message ?? 'Forensic analysis is unavailable.');
    } catch {
      setMessage('Could not run forensic analysis.');
    } finally {
      setBusy(false);
    }
  }

  async function exportReport(item?: MetadataForensic['recovered'][number]) {
    setBusy(true);
    setMessage('');
    try {
      const result = item
        ? await window.forge?.project.exportMetadataRecovered({ ...selection, resourceId: item.id, name: item.name })
        : await window.forge?.project.exportMetadataForensic(selection);
      if (!result?.ok) setMessage(result?.error.message ?? 'The export is unavailable.');
      else if (result.value) setMessage(item ? 'Recovered resource exported.' : 'Forensic report exported.');
    } catch {
      setMessage('Could not save the export.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="metadata-structure" aria-label="Forensic analysis">
    <button type="button" disabled={busy} onClick={() => void run()}>
      {busy && !report ? 'Analyzing…' : report ? 'Run again' : 'Run forensic scan'}
    </button>
    {report && <button type="button" disabled={busy} onClick={() => void exportReport()}>Export forensic report</button>}
    <p role="status">{message}</p>
    {report && <>
      {report.fileSha256 && <p>SHA-256 <code>{report.fileSha256}</code></p>}
      <h3>Findings</h3>
      {report.findings.length ? <ul>{report.findings.map((finding, index) => <li key={finding.code + '-' + index}>
        <details><summary>{finding.title} · {finding.code === 'c2paValidation'
          ? c2paState[String(finding.evidence.outcome)] ?? confidence[finding.confidence] : confidence[finding.confidence]}</summary>
          <p>{finding.source}</p><pre>{JSON.stringify(finding.evidence, null, 2)}</pre>
        </details>
      </li>)}</ul> : <p>No findings from the completed checks.</p>}
      {report.recovered.length > 0 && <><h3>Recovered resources</h3>
        <ul>{report.recovered.map(item => <li key={item.id}>
          <strong>{item.name}</strong> · {formatBytes(item.bytes)} · Offset {item.offset.toLocaleString()}
          <button type="button" disabled={busy} onClick={() => void exportReport(item)}>Export {item.name}</button>
          <p><code>{item.sha256}</code></p>
        </li>)}</ul>
      </>}
      {report.origin.length > 0 && <><h3>Import observations</h3>
        <ul>{report.origin.map((item, index) => <li key={index}>
          <p>First observed {new Date(item.firstObservedAt).toLocaleString()} · Last observed {new Date(item.lastObservedAt).toLocaleString()}</p>
          <p>Zone.Identifier {item.zoneStatus}{item.zoneChanged && ' · changed'}
            {item.timesChanged && ' · timestamps changed'}{item.sidecarsChanged && ' · sidecar list changed'}</p>
        </li>)}</ul>
      </>}
      <h3>Check coverage</h3>
      <ul>{report.checks.map(check => <li key={check.name}>
        <details><summary>{check.name} · {statuses[check.status]}</summary><p>{check.detail}</p></details>
      </li>)}</ul>
    </>}
  </section>;
}
