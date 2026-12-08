import { printWorkflowPdf } from './workflow-pdf.mjs';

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
  if (!document || Object.keys(document).length !== 4) {
    throw Object.assign(new Error('The report payload is outside the approved template.'), { code: 'UNSUPPORTED_CLAIM' });
  }
  const { language, processing, receiptConfirmed, removedSection } = document;
  if (!['ru', 'en'].includes(language) || ![null, 'complete', 'pending', 'declined'].includes(processing)
    || typeof receiptConfirmed !== 'boolean' || typeof removedSection !== 'boolean') {
    throw Object.assign(new Error('The report contains an unsupported fact value.'), { code: 'UNSUPPORTED_CLAIM' });
  }
  const words = templates[language];
  const lines = [];
  if (processing !== null) lines.push(words[processing]);
  if (receiptConfirmed) lines.push(words.receipt);
  if (removedSection) lines.push('[DELETED]');
  if (!lines.length) lines.push(words.empty);
  return '<style>@page{size:A4;margin:25mm}main{font:12pt/1.6 Arial,sans-serif}h1{font:700 19pt/1.3 Arial,sans-serif;margin:0 0 15mm}'
    + 'p{margin:0 0 4mm}</style><main><h1>' + words.heading + '</h1>' + lines.map(line => `<p>${line}</p>`).join('') + '</main>';
}

// The static report takes a closed set of public facts. It never receives
// source text, paths, filenames, excerpts, page positions or policy notes.
export function printSemanticDocument(document, destination) {
  return printWorkflowPdf(markup(document), destination);
}
