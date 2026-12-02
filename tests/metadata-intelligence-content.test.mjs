import assert from 'node:assert/strict';
import test from 'node:test';
import { captionUnits, compareContent, contentReport, generationEvidence, pcmMetrics, wavForSpeech } from '../apps/desktop/metadata-intelligence-content.mjs';

test('text classification, keyword and entity evidence reference the sampled lines', () => {
  const report = contentReport({ sha256: 'fixture' });
  report.add('The invoice and payment for the approved budget.', 'fileText', { line: 2 });
  report.add('Please email finance@example.test by 2026-12-15.', 'fileText', { line: 4 });
  report.add('Payment after the approval of this invoice.', 'fileText', { line: 6 });
  const output = report.finish();
  assert.equal(output.language.label, 'en');
  assert.deepEqual(output.categories.map(item => item.label), ['finance']);
  assert.deepEqual(output.keywords.find(item => item.term === 'invoice').evidence, [1, 3]);
  assert.deepEqual(output.entities.map(item => [item.type, item.evidence]), [['email', [2]], ['isoDate', [2]]]);
  assert.deepEqual(output.units.map(item => item.location.line), [2, 4, 6]);
});

test('caption timing validates both formats and discards invalid cues', () => {
  const units = captionUnits(['WEBVTT', '', '1', '00:01.250 --> 00:02.400 align:start', '<b>Text</b>', '',
    '2', '00:00:03,000 --> 00:00:02,000', 'bad', '', '3', '00:00:04,000 --> 00:00:05,000', 'Second'], 1);
  assert.deepEqual(units.map(({ text, location }) => [text, location]), [
    ['Text', { startMs: 1250, endMs: 2400, track: 1 }], ['Second', { startMs: 4000, endMs: 5000, track: 1 }],
  ]);
});

test('bounded PCM metrics preserve signed samples and produce a canonical WAV', () => {
  const pcm = Buffer.alloc(3200 * 2);
  for (let i = 0; i < 1600; i++) pcm.writeInt16LE(-16384, i * 2);
  assert.deepEqual(pcmMetrics(pcm), { startMs: 0, endMs: 200, sampleRate: 16000, rmsDbfs: -9, peakDbfs: -6,
    nearClippedSamples: 0, quietPercent: 50 });
  const wave = wavForSpeech(pcm);
  assert.equal(wave.readUInt32LE(40), pcm.length);
  assert.deepEqual(wave.subarray(44), pcm);
});

test('recorded workflows and inferred text links keep their source identity', () => {
  const raw = { kind: 'recordedGenerationMetadata', method: 'PNG text chunk', key: 'prompt', byteOffset: 42,
    value: JSON.stringify({ 1: { class_type: 'Loader' }, 2: { class_type: 'Sampler', inputs: { model: ['1', 0] } } }) };
  assert.deepEqual(generationEvidence([raw])[0].links, [{ from: '1', to: '2' }]);
  const sentence = 'The financial report was prepared for review before the payment records and project invoices were qualified.';
  const left = { units: [{ text: sentence }], source: { versionId: 'left' } };
  const right = { units: [{ text: sentence + ' Please review.' }], source: { versionId: 'right', name: 'copy.txt' } };
  assert.equal(compareContent(left, right).sourceVersionId, 'right');
  assert.equal(compareContent(left, { units: [{ text: 'Small unrelated text.' }] }), null);
});
