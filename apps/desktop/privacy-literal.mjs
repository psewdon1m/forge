export const maxLiteralBytes = 2 * 1024 * 1024;
export const maxStagedLiteralBytes = 3 * maxLiteralBytes;

export function literalDocumentInput(format) {
  return ['txt', 'md', 'csv', 'tsv', 'json'].includes(format);
}

export function literalDocumentMarkup(bytes, limit = maxLiteralBytes) {
  if (bytes.byteLength > limit) {
    throw Object.assign(new Error('The text source exceeds the rendering limit.'), { code: 'LIMIT' });
  }
  let encoding = 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
  let text;
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch {
    throw Object.assign(new Error('Use valid UTF-8 or UTF-16 with a byte-order mark to review this text document.'), { code: 'REDACTION_TEXT_ENCODING' });
  }
  const literal = text.replace(/\r\n?/gu, '\n').replace(/[\p{Cc}\p{Cf}]/gu, character => {
    if (character === '\n' || character === '\t') return character;
    return '\\u{' + character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0') + '}';
  }).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return '<style>@page{size:A4;margin:17mm}pre{margin:0;font:10pt/1.5 Consolas,monospace;white-space:pre-wrap;' +
    'overflow-wrap:anywhere;tab-size:4;orphans:1;widows:1}code{font:inherit}</style><pre><code>' + literal + '</code></pre>';
}
