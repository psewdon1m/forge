import assert from 'node:assert/strict';
import { PassThrough, Readable } from 'node:stream';
import test from 'node:test';
import { blocks, frameTimestamps } from '../apps/desktop/metadata-video-media.mjs';

test('streamed PCM and frame framing preserves fragmented chunks and the final audio window', async () => {
  const input = Readable.from([Buffer.from('ab'), Buffer.from('cdefgh'), Buffer.from('ijk')]);
  const output = [];
  for await (const block of blocks(input, 4)) output.push(block.toString());
  assert.deepEqual(output, ['abcd', 'efgh', 'ijk']);
});

test('decoder timestamp parsing preserves irregular times without assuming frame rate', async () => {
  const stderr = new PassThrough();
  const time = frameTimestamps(stderr);
  const first = time();
  stderr.write('[Parsed_showinfo_0 @ 000] n: 0 pts: 12 ');
  stderr.write('pts_time:0.012\n[Parsed_showinfo_0 @ 000] n: 1 pts: 46192 pts_time:46.192\n');
  stderr.end();
  assert.deepEqual(await first, { index: 0, timeMs: 12 });
  assert.deepEqual(await time(), { index: 1, timeMs: 46_192 });
  assert.equal(await time(), null);
});
