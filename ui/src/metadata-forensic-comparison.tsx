import { useEffect, useState } from 'react';
import { ComparisonStage, comparisonFit, comparisonModes, type ComparisonMode, type ComparisonStageFile } from './comparison-stage';
import { previewBytes } from './file-thumbnail';
import type { MetadataComparisonSide, MetadataForensic, MetadataPreview, MetadataSelection } from './project-api';

type ReferenceSource = { page: number } | { side: Exclude<MetadataComparisonSide, { kind: 'current' }> };
type Reference = { key: string; label: string; names: [string, string] } & ReferenceSource;
type Preview = Extract<MetadataPreview, { kind: 'image' | 'pdf' }>;
type Pair = [Preview, Preview];
type Frame = { src?: string; error?: string; pages?: number };
type Selection = MetadataSelection & { fileSha256: string };

function references(report: MetadataForensic, versionId: string): Reference[] {
  const choices: Reference[] = [];
  const catalog = report.findings.find(finding => finding.code === 'forgeVersions')?.evidence.versions;
  if (Array.isArray(catalog)) {
    const current = catalog.findIndex(item => item?.versionId === versionId);
    if (current >= 0) for (const [index, item] of catalog.slice(current + 1).entries()) {
      if (typeof item?.versionId !== 'string' || item.sha256 === report.fileSha256) continue;
      choices.push({ key: item.versionId, label: 'Forge version ' + (index + 1) + ' back',
        side: { kind: 'version', id: item.versionId }, names: ['Earlier Forge version', 'Selected version'] });
    }
  }
  const revisions = report.recovered.filter(item => item.format.toLowerCase() === 'pdf' && item.name.startsWith('revision-'));
  for (const [index, item] of revisions.entries()) {
    choices.push({ key: item.id, label: 'PDF revision ' + (index + 1) + ' back',
      side: { kind: 'pdfRevision', id: item.id }, names: ['Recovered PDF revision', 'Selected PDF'] });
  }
  const pages = report.pdfLayers?.changedPages ?? report.pdfLayers?.regions.map(region => region.page) ?? [];
  for (const page of new Set(pages)) {
    choices.push({ key: 'page-' + page, label: 'Page ' + page + ' · Embedded image and rendered page', page,
      names: ['Page with embedded image', 'Rendered page with overlays'] });
  }
  const thumbnail = report.findings.find(finding => finding.code === 'alternateThumbnailAppearance')?.evidence.thumbnailSha256;
  if (typeof thumbnail === 'string') {
    choices.push({ key: thumbnail, label: 'Embedded EXIF thumbnail', side: { kind: 'thumbnail', id: thumbnail },
      names: ['Embedded EXIF thumbnail', 'Displayed image'] });
  }
  return choices;
}

async function loadPair(selection: Selection, reference: ReferenceSource): Promise<Pair> {
  const api = window.forge?.project;
  if (!api) throw new Error('Comparison is unavailable.');
  if ('page' in reference) {
    const reply = await api.metadataLayerPage({ ...selection, page: reference.page });
    if (!reply.ok) throw new Error(reply.error.message);
    return [{ kind: 'image', src: reply.value.before }, { kind: 'image', src: reply.value.after }];
  }
  const [before, after] = await Promise.all([
    api.metadataComparisonPreview({ ...selection, side: reference.side }),
    api.metadataComparisonPreview({ ...selection, side: { kind: 'current' } }),
  ]);
  if (!before.ok) throw new Error(before.error.message);
  if (!after.ok) throw new Error(after.error.message);
  const a = before.value, b = after.value;
  if (a.kind === 'pdf' && b.kind === 'pdf' || a.kind === 'image' && b.kind === 'image') return [a, b];
  throw new Error('A compatible preview could not be opened for both versions.');
}

async function frame(preview: Preview, page: number, signal: AbortSignal): Promise<Frame> {
  if (preview.kind === 'image') return { src: preview.src };
  const { renderPdfPagePreview } = await import('./metadata-pdf-preview');
  const result = await renderPdfPagePreview(previewBytes(preview.base64), signal, page);
  return result.src ? result : { ...result, error: page > result.pages ? 'This version has no page here.' : 'Page unavailable.' };
}

function BeforeAfterStage({ selection, reference, mode, amount, onAmount }: {
  selection: Selection; reference: Reference; mode: ComparisonMode; amount: number; onAmount: (amount: number) => void;
}) {
  const [pair, setPair] = useState<Pair>();
  const [failure, setFailure] = useState('');
  const [page, setPage] = useState(1);
  const [frames, setFrames] = useState<{ page: number; items: [Frame, Frame] }>();
  const [camera, setCamera] = useState(comparisonFit);
  const { projectId, targetId, resultId, versionId, fileSha256 } = selection;
  const pageReference = 'page' in reference ? reference.page : undefined;
  const sideKind = 'side' in reference ? reference.side.kind : undefined;
  const sideId = 'side' in reference ? reference.side.id : undefined;
  useEffect(() => {
    const choice = pageReference !== undefined ? { page: pageReference }
      : sideKind && sideId ? { side: { kind: sideKind, id: sideId } } : undefined;
    if (!choice) return;
    let active = true;
    void loadPair({ projectId, targetId, resultId, versionId, fileSha256 }, choice).then(value => {
      if (active) setPair(value);
    }).catch(error => {
      if (active) setFailure(error instanceof Error ? error.message : 'Comparison could not be opened.');
    });
    return () => { active = false; };
  }, [projectId, targetId, resultId, versionId, fileSha256, pageReference, sideKind, sideId]);

  useEffect(() => {
    if (!pair) return;
    const controller = new AbortController();
    void Promise.all([frame(pair[0], page, controller.signal), frame(pair[1], page, controller.signal)]).then(items => {
      if (!controller.signal.aborted) setFrames({ page, items });
    }).catch(() => {
      if (!controller.signal.aborted) setFailure('The selected PDF page could not be rendered.');
    });
    return () => controller.abort();
  }, [pair, page]);

  const [before, after] = frames?.items ?? [];
  const pages = Math.max(before?.pages ?? 0, after?.pages ?? 0);
  const stage: [ComparisonStageFile, ComparisonStageFile] | undefined = frames?.page === page ? [
    { key: 'before', kind: 'image', name: reference.names[0], rendered: frames.items[0] },
    { key: 'after', kind: 'image', name: reference.names[1], rendered: frames.items[1] },
  ] : undefined;
  function changePage(number: number) {
    setFailure('');
    setPage(number);
    setCamera(comparisonFit);
  }
  return <>
    <div className="metadata-report-actions">
      <span>{reference.names[0]}</span><span aria-hidden>→</span><span>{reference.names[1]}</span>
      {pages > 1 && <>
        <button type="button" aria-label="Previous comparison page" disabled={page === 1} onClick={() => changePage(page - 1)}>‹</button>
        <span>Page {page} / {pages}</span>
        <button type="button" aria-label="Next comparison page" disabled={page === pages} onClick={() => changePage(page + 1)}>›</button>
      </>}
    </div>
    {failure ? <p role="alert">{failure}</p> : stage ? <div className="metadata-whole-comparison">
      <ComparisonStage key={page} pair={stage} compact={false} mode={mode} amount={amount} onAmount={onAmount}
        camera={camera} onCamera={setCamera} />
    </div> : <p role="status">Loading comparison…</p>}
  </>;
}

export function ForensicComparison({ selection, report }: { selection: MetadataSelection; report: MetadataForensic }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const [mode, setMode] = useState<ComparisonMode>('sideBySide');
  const [amount, setAmount] = useState(50);
  const options = references(report, selection.versionId);
  const reference = options.find(option => option.key === selected) ?? options[0];
  if (!report.fileSha256 || !reference) return null;
  return <section className="metadata-report-panel metadata-before-after" aria-label="Before and after comparison">
    <div className="metadata-report-actions">
      <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        {open ? 'Close comparison' : 'Compare before and after'}
      </button>
      {open && options.length > 1 && <label>Reference <select value={reference.key} onChange={event => setSelected(event.target.value)}>
        {options.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
      </select></label>}
    </div>
    {open && <>
      <div className="metadata-report-actions" role="group" aria-label="Comparison mode">
        {comparisonModes.map(([key, label]) =>
          <button type="button" key={key} aria-pressed={mode === key} onClick={() => setMode(key)}>{label}</button>)}
        {mode === 'opacity' && <label>Opacity <input type="range" min={0} max={100} value={amount}
          onChange={event => setAmount(event.target.valueAsNumber)} /></label>}
      </div>
      <BeforeAfterStage key={report.fileSha256 + reference.key}
        selection={{ ...selection, fileSha256: report.fileSha256 }} reference={reference} mode={mode} amount={amount} onAmount={setAmount} />
    </>}
  </section>;
}
