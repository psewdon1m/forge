import assert from 'node:assert/strict';
import test from 'node:test';
import { literalDocumentMarkup } from '../apps/desktop/privacy-literal.mjs';

test('literal document markup preserves whitespace and renders markup and formulas as text', () => {
  const input = Buffer.from('\n  <script>alert(1)</script>\t=SUM(A1:A2)\r\nname\u202e.csv\0');
  const markup = literalDocumentMarkup(input);
  assert(markup.includes('<code>\n  &lt;script&gt;alert(1)&lt;/script&gt;\t=SUM(A1:A2)\nname\\u{202E}.csv\\u{0000}</code>'));
  assert(!markup.includes('<script>'));
});

test('literal documents accept explicit UTF-16 and refuse undecodable byte sequences', () => {
  const encoded = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Текст ≥ 5', 'utf16le')]);
  assert(literalDocumentMarkup(encoded).includes('Текст ≥ 5'));
  assert.throws(() => literalDocumentMarkup(Buffer.from([0xff, 0x10, 0x80])), { code: 'REDACTION_TEXT_ENCODING' });
});
