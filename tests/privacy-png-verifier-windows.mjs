import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

const root = path.resolve(import.meta.dirname, '..');
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const pixels = Buffer.from([16, 90, 212, 32, 4, 3]);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function chunk(kind, body = Buffer.alloc(0)) {
  const content = Buffer.concat([Buffer.from(kind), body]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(content));
  return Buffer.concat([length, content, checksum]);
}

function verify(input, expected = digest(pixels)) {
  const result = spawnSync(executable, ['--verify-privacy-png', '2', '1', expected], {
    input, encoding: 'utf8', timeout: 10_000, maxBuffer: 128 * 1024, windowsHide: true,
  });
  assert.ifError(result.error);
  return result;
}

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const header = chunk('IHDR', Buffer.from([0, 0, 0, 2, 0, 0, 0, 1, 8, 2, 0, 0, 0]));
const data = chunk('IDAT', deflateSync(Buffer.concat([Buffer.from([0]), pixels])));
const end = chunk('IEND');
const clean = Buffer.concat([signature, header, data, end]);
const verified = verify(clean);
assert.equal(verified.status, 0, verified.stderr);
assert.deepEqual(JSON.parse(verified.stdout), {
  profile: 'forge.privacy.rgb8-png.v1',
  width: 2,
  height: 1,
  bytes: clean.length,
  sha256: digest(clean),
  pixelSha256: digest(pixels),
});

const bad = [
  [Buffer.concat([clean, Buffer.from([0])]), digest(pixels), 'OUTPUT_STRUCTURE_INVALID'],
  [Buffer.concat([signature, header, chunk('tEXt', Buffer.from('test\0synthetic')), data, end]),
    digest(pixels), 'OUTPUT_STRUCTURE_INVALID'],
  [clean, digest(Buffer.alloc(pixels.length)), 'OUTPUT_CONTENT_MISMATCH'],
];
for (const [input, expected, reason] of bad) {
  const rejected = verify(input, expected);
  assert.notEqual(rejected.status, 0, reason);
  assert.equal(rejected.stdout, '', reason);
  assert(rejected.stderr.includes(reason), rejected.stderr);
}

console.log('Strict PNG worker Windows PASS (matched pixels, foreign chunk, appended byte, changed pixels).');
