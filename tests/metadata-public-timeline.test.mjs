import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { writePublicTimeline } from '../apps/desktop/metadata-public-timeline.mjs';

test('the published timeline retains coverage and drops source, speech and observation values', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'timeline-projection-'));
  const source = path.join(directory, 'source.ndjson');
  const output = path.join(directory, 'public.ndjson');
  const privateFact = 'C:\\Users\\PRIVATE_CANARY\\ HOST-TEST-123 proxy.test.invalid';
  try {
    const records = [
      { type: 'source', versionId: privateFact, sha256: privateFact, durationMs: 2_000, visualMode: 'everyFrame', speechLimitMs: 1_000 },
      { type: 'frame', track: 1, frame: 1, timeMs: 20, objects: [{ label: privateFact, box: [1, 2, 3, 4] }] },
      { type: 'text', track: 1, method: 'ocr', timeMs: 20, text: privateFact },
      { type: 'speechProvenance', track: 2, startMs: 0, endMs: 1_000, responseSha256: privateFact },
      { type: 'summary', status: 'partial', speechLimitMs: 1_000, tracks: [{ index: 2, kind: 'audio', status: 'partial',
        audioWindows: 1, transcriptWindows: 1, extra: privateFact,
        speech: { status: 'partial', decodedMs: 2_000, asrMs: 1_000, skippedLimitMs: 1_000, rawText: privateFact } }] },
    ];
    await writeFile(source, records.map(record => JSON.stringify(record) + '\n').join(''));
    await writePublicTimeline(source, output);
    const projected = await readFile(output, 'utf8');
    assert.doesNotMatch(projected, /PRIVATE_CANARY|HOST-TEST-123|proxy\.test\.invalid|sha256|versionId|responseSha256/u);
    assert.deepEqual(projected.trimEnd().split('\n').map(line => JSON.parse(line)), [
      { type: 'source', schemaVersion: 1, durationMs: 2_000, speechLimitMs: 1_000, visualMode: 'everyFrame' },
      { type: 'frame', track: 1, timeMs: 20, frame: 1, observedObjects: 1 },
      { type: 'textObservation', track: 1, timeMs: 20 },
      { type: 'speechWindow', track: 2, startMs: 0, endMs: 1_000 },
      { type: 'summary', status: 'partial', speechLimitMs: 1_000, tracks: [{ kind: 'audio', status: 'partial', index: 2,
        audioWindows: 1, transcriptWindows: 1, speech: { status: 'partial', decodedMs: 2_000, asrMs: 1_000, skippedLimitMs: 1_000 } }] },
    ]);
    await writeFile(source, JSON.stringify(records[0]) + '\n');
    await assert.rejects(writePublicTimeline(source, path.join(directory, 'incomplete.ndjson')), /Incomplete timeline/u);
  } finally {
    for (const name of ['source.ndjson', 'public.ndjson', 'incomplete.ndjson']) await rm(path.join(directory, name), { force: true });
    await rmdir(directory);
  }
});
