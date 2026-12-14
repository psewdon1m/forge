import { useState } from 'react';
import { formatBytes } from './byte-size';
import { ComparisonStage, comparisonFit, comparisonModes, type ComparisonMode } from './comparison-stage';
import { ForensicComparison } from './metadata-forensic-comparison';
import { readerIssueText, useMetadataReport } from './metadata-report';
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

function PdfLayerEvidence({ pdfLayers, pdfLayerImages }: MetadataForensic) {
  const [selected, setSelected] = useState(0);
  const [mode, setMode] = useState<ComparisonMode>('sideBySide');
  const [amount, setAmount] = useState(50);
  const [camera, setCamera] = useState(comparisonFit);
  if (!pdfLayers) return null;
  const rasterOnly = pdfLayers.rasterOnlyPages ?? 0;
  const index = Math.min(selected, pdfLayers.regions.length - 1);
  const region = pdfLayers.regions[index];
  const fragments = pdfLayerImages?.[index];
  const raster = (src: string) => src.startsWith('data:image/jpeg;base64,') ? { src } : { error: 'Fragment unavailable' };
  return <section className="metadata-report-panel metadata-pdf-layers" aria-label="PDF page layers">
    <h3>PDF page layers <small>{pdfLayers.regions.length} changed regions</small></h3>
    {rasterOnly > 0 && <p>{rasterOnly} of {pdfLayers.pages} pages contain a single raster and no separate page overlays.</p>}
    {(pdfLayers.comparablePages > 0 || pdfLayers.partial) && <p>Compared {pdfLayers.comparablePages} of {pdfLayers.pages} pages with a page-sized embedded image.
      {pdfLayers.partial && ' The scan reached a page or evidence limit.'}</p>}
    {region && fragments ? <>
      <div className="metadata-report-actions">
        <label>Changed region <select value={index} data-help="Inspect a detected difference between the embedded image and the visible PDF page."
          onChange={event => { setSelected(Number(event.target.value)); setCamera(comparisonFit); }}>
          {pdfLayers.regions.map((item, i) => <option key={i} value={i}>Page {item.page} · {item.label ?? `Region ${i + 1}`}</option>)}
        </select></label>
        <label>Comparison <select value={mode} data-help="Compare the selected fragments side by side, with a split, or as an overlay."
          onChange={event => setMode(event.target.value as ComparisonMode)}>
          {comparisonModes.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select></label>
        {mode === 'opacity' && <label>Opacity <input type="range" min={0} max={100} value={amount}
          onChange={event => setAmount(event.target.valueAsNumber)} /></label>}
      </div>
      <div className="metadata-pdf-comparison">
        <ComparisonStage pair={[
          { name: 'Embedded image', kind: 'image', rendered: raster(fragments.before), key: `${index}:before` },
          { name: 'Rendered page', kind: 'image', rendered: raster(fragments.after), key: `${index}:after` },
        ]} compact={false} mode={mode} amount={amount} onAmount={setAmount} camera={camera} onCamera={setCamera} />
      </div>
      {(region.beforeText || region.afterText) && <dl className="metadata-properties">
        <dt>Embedded image (OCR)</dt><dd>{region.beforeText ?? 'Unreadable'}</dd>
        <dt>Rendered page (OCR)</dt><dd>{region.afterText ?? 'Unreadable'}</dd>
      </dl>}
    </> : (pdfLayers.comparablePages > 0 || !rasterOnly) &&
      <p>{pdfLayers.comparablePages ? 'No localized differences detected in the compared pages.' : 'No comparable embedded image found.'}</p>}
  </section>;
}

export function ForensicEvidence({ canRerun, visual, ...selection }: MetadataSelection & { canRerun: boolean; visual: boolean }) {
  const [report, setReport] = useMetadataReport(selection, 'forensic');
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
      else if (result.value) setMessage(item ? 'Recovered resource exported.' : 'Evidence summary exported.');
    } catch {
      setMessage('Could not save the export.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="metadata-report" aria-label="Forensic analysis" aria-busy={busy}>
    <div className="metadata-report-actions">
      {canRerun && <button type="button" disabled={busy} data-help="Check signatures, file structure and recoverable resources for this version."
        onClick={() => void run()}>
        Re-run Forensic
      </button>}
      {report && <button type="button" disabled={busy} onClick={() => void exportReport()}>Export evidence summary</button>}
    </div>
    <p className="metadata-report-message" role="status">{message}</p>
    {report && <>
      {report.fileSha256 && <p className="metadata-report-hash"><span>SHA-256</span><code>{report.fileSha256}</code></p>}
      {visual && <ForensicComparison selection={selection} report={report} />}
      <PdfLayerEvidence key={report.fileSha256} {...report} />
      <div className="metadata-report-grid">
        <div className="metadata-report">
          <section className="metadata-report-panel">
            <h3>Findings <small>{report.findings.length}</small></h3>
            {report.findings.length ? <ul className="metadata-report-list">{report.findings.map((finding, index) => <li key={finding.code + '-' + index}>
              <details>
                <summary>{finding.title} <span className="metadata-report-status">{finding.code === 'c2paValidation'
                  ? c2paState[String(finding.evidence.outcome)] ?? confidence[finding.confidence] : confidence[finding.confidence]}</span></summary>
                <p>{finding.source}</p>
                <pre>{JSON.stringify(finding.evidence, null, 2)}</pre>
              </details>
            </li>)}</ul> : <p>No findings from the completed checks.</p>}
          </section>
          {report.recovered.length > 0 && <section className="metadata-report-panel">
            <h3>Recovered resources <small>{report.recovered.length}</small></h3>
            <ul className="metadata-report-list">{report.recovered.map(item => <li key={item.id}>
              <div className="metadata-report-actions">
                <strong>{item.name}</strong><span>{formatBytes(item.bytes)} · Offset {item.offset.toLocaleString()}</span>
                <button type="button" disabled={busy} data-help="Save the recovered bytes as a separate file."
                  onClick={() => void exportReport(item)}>Export {item.name}</button>
              </div>
              <p><code>{item.sha256}</code></p>
            </li>)}</ul>
          </section>}
          {report.origin.length > 0 && <section className="metadata-report-panel">
            <h3>Import observations</h3>
            <ul className="metadata-report-list">{report.origin.map((item, index) => <li key={index}>
              <p>First observed {new Date(item.firstObservedAt).toLocaleString()} · Last observed {new Date(item.lastObservedAt).toLocaleString()}</p>
              <p>Zone.Identifier {item.zoneStatus}{item.zoneChanged && ' · changed'}
                {item.timesChanged && ' · timestamps changed'}{item.sidecarsChanged && ' · sidecar list changed'}</p>
            </li>)}</ul>
          </section>}
        </div>
        <section className="metadata-report-panel">
          <h3>Check coverage</h3>
          <ul className="metadata-report-list">{report.checks.map(check => <li key={check.name}>
            <details>
              <summary>{check.name} <span className="metadata-report-status" data-status={check.status}>
                {check.reason ? readerIssueText[check.reason] : statuses[check.status]}
              </span></summary>
              <p>{check.detail}</p>
            </details>
          </li>)}</ul>
        </section>
      </div>
    </>}
  </section>;
}
