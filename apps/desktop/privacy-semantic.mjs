import { createHash } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { encodePrivacyPdf } from './privacy-pdf.mjs';
import { encodeRasterPng } from './privacy-raster-sequence.mjs';
import { inspectSemanticPdf, printWorkflowPdf } from './workflow-pdf.mjs';

const templates = {
  ru: {
    heading: 'Публичная сводка', complete: 'Обработка документа завершена.', pending: 'Обработка документа продолжается.',
    declined: 'Обработка документа отклонена.', receipt: 'Получение документа подтверждено.', empty: 'Публичные сведения отсутствуют.',
  },
  en: {
    heading: 'Public summary', complete: 'Document processing is complete.', pending: 'Document processing is in progress.',
    declined: 'Document processing was declined.', receipt: 'Receipt of the document was confirmed.', empty: 'No public details are available.',
  },
};

function markup(document) {
  if (!document || Object.keys(document).some(key =>
    !['language', 'processing', 'receiptConfirmed', 'removedSection', 'reportOrder'].includes(key))) {
    throw Object.assign(new Error('The report payload is outside the approved template.'), { code: 'UNSUPPORTED_CLAIM' });
  }
  const { language, processing, receiptConfirmed, removedSection, reportOrder = 'processing-first' } = document;
  if (!['ru', 'en'].includes(language) || ![null, 'complete', 'pending', 'declined'].includes(processing)
    || typeof receiptConfirmed !== 'boolean' || typeof removedSection !== 'boolean'
    || (reportOrder !== 'processing-first' && !(reportOrder === 'receipt-first' && processing !== null && receiptConfirmed))) {
    throw Object.assign(new Error('The report contains an unsupported fact value.'), { code: 'UNSUPPORTED_CLAIM' });
  }
  const words = templates[language];
  const lines = [];
  if (processing !== null) lines.push(words[processing]);
  if (receiptConfirmed) lines.push(words.receipt);
  if (reportOrder === 'receipt-first') lines.reverse();
  if (removedSection) lines.push('[DELETED]');
  if (!lines.length) lines.push(words.empty);
  return '<style>@page{size:A4;margin:25mm}main{font:12pt/1.6 Arial,sans-serif}h1{font:700 19pt/1.3 Arial,sans-serif;margin:0 0 15mm}'
    + 'p{margin:0 0 4mm}</style><main><h1>' + words.heading + '</h1>' + lines.map(line => `<p>${line}</p>`).join('') + '</main>';
}

// The static report takes a closed set of public facts. It never receives
// source text, paths, filenames, excerpts, page positions or policy notes.
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export async function prepareSemanticReport(rendererDirectory, scratch, { document, counterfactualVariants }, destination) {
  if (!Array.isArray(counterfactualVariants) || counterfactualVariants.length !== 2) {
    throw Object.assign(new Error('The counterfactual render cases are incomplete.'), { code: 'COUNTERFACTUAL_LEAK' });
  }
  const reports = [{ id: 'baseline', document }, ...counterfactualVariants];
  const proofs = [];
  let png;
  for (const [index, report] of reports.entries()) {
    const staging = path.join(scratch, `render-${index}.pdf`);
    try {
      const sha256 = await printWorkflowPdf(markup(report.document), staging);
      const { pageCount, text, page } = await inspectSemanticPdf(rendererDirectory, staging, sha256);
      if (!page) {
        proofs.push({ id: report.id, proof: { pageCount } });
        continue;
      }
      const { pixels, ...geometry } = page;
      const pdf = encodePrivacyPdf([page]);
      const proof = { pageCount, text, pixels: { ...geometry, pixelSha256: digest(pixels) }, artifactSha256: digest(pdf) };
      proofs.push({ id: report.id, proof });
      if (index === 0) {
        png = encodeRasterPng(page);
        if (destination) await writeFile(destination, pdf, { flag: 'wx', mode: 0o600 });
      }
    } finally { await unlink(staging).catch(() => {}); }
  }
  return {
    png: destination ? undefined : png?.toString('base64'),
    render: { previewSha256: png && digest(png), baseline: proofs[0].proof, variants: proofs.slice(1) },
  };
}
