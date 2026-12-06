import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { renderEditorMedia, sameTimelineRender } from '../apps/desktop/live-editor-media.mjs';
import { ffmpeg } from '../apps/desktop/media-decoder.mjs';

const evidence = path.resolve(import.meta.dirname, '../.local/qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'editor-grain-'));
const file = name => path.join(run, name);
const ffmpegPath = ffmpeg();
assert(ffmpegPath, 'Configure FORGE_MEDIA_FFMPEG');
const media = (args, input) => execFileSync(ffmpegPath, [
  '-v', 'error', '-nostdin', '-filter_threads', '1', '-threads', '1',
  ...args.slice(0, -1), '-threads', '1', args.at(-1),
], { cwd: run, input, windowsHide: true, timeout: 60_000, maxBuffer: 2 * 1024 * 1024 });
const render = (input, output, format, recipe) =>
  renderEditorMedia(input, output, format, recipe, run, AbortSignal.timeout(60_000));
const width = 96, height = 64;
const original = Buffer.alloc(width * height * 4);
function pixel(bytes, x, y) {
  const start = (y * width + x) * 4;
  return [...bytes.subarray(start, start + 4)];
}
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const tone = x < width / 2 ? 50 : 190;
    original.set([tone, tone, tone, x < 4 ? 128 : 255], (y * width + x) * 4);
  }
}
const photo = file('source.png');
media(['-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${width}x${height}`, '-i', '-', '-frames:v', '1', photo], original);
const samples = (source, at = 0) => media(['-ss', String(at), '-i', source, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
const grain = { grain: 1, grainThreshold: .45, grainSize: 4 };

async function renderPhoto(name, recipe) {
  const output = file(name + '.png');
  assert(await render(photo, output, 'png', recipe));
  return samples(output);
}

const mono = await renderPhoto('mono', grain);
const color = await renderPhoto('color', { ...grain, grainColored: true });
const fine = await renderPhoto('fine', { ...grain, grainSize: 1 });
let coloredPixels = 0;
let fineVariations = 0;
let coarseVariations = 0;
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const before = pixel(original, x, y);
    for (const bytes of [mono, color, fine]) {
      const after = pixel(bytes, x, y);
      assert.equal(after[3], before[3], 'Grain must preserve alpha');
      if (x < width / 2) assert.deepEqual(after, before, 'Tones below threshold must stay untouched');
    }
    if (x < width / 2) continue;
    const [r, g, b] = pixel(mono, x, y);
    assert.equal(r, g, 'Monochrome grain has equal RGB offsets');
    assert.equal(r, b);
    if (x > width / 2) {
      coarseVariations += Math.abs(r - pixel(mono, x - 1, y)[0]);
      fineVariations += Math.abs(pixel(fine, x, y)[0] - pixel(fine, x - 1, y)[0]);
    }
    const colorChannels = pixel(color, x, y).slice(0, 3);
    if (Math.max(...colorChannels) - Math.min(...colorChannels) > 5) coloredPixels++;
  }
}
assert(coloredPixels > 500);
assert(coarseVariations > 0 && fineVariations > 2 * coarseVariations, 'Larger grain must have coarser spatial variation');
const legacy = await renderPhoto('amount-only', { grain: 1 });
assert(legacy.equals(await renderPhoto('default-settings', { grain: 1, grainThreshold: 0, grainSize: 1, grainColored: false })));
assert.equal(await render(photo, file('cutoff.png'), 'png', { ...grain, grainThreshold: 1 }), false);
assert(await render(photo, file('opaque.jpg'), 'jpeg', grain));

const video = file('source.mp4');
media(['-loop', '1', '-i', photo, '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video]);
const edited = file('timeline.mp4');
const clip = { start: 0, end: .5, adjustments: grain };
const next = { start: .5, end: 1, adjustments: { ...grain, grainColored: true } };
assert.equal(sameTimelineRender({ clips: [clip] }, { clips: [{ ...clip, adjustments: { ...grain, grainSize: 2 } }] }), false);
assert(await render(video, edited, 'mp4', { clips: [clip, next] }));
function channelSpread(frame) {
  let spread = 0;
  for (let y = 8; y < height - 8; y++) {
    for (let x = 56; x < width - 8; x++) {
      const rgb = pixel(frame, x, y).slice(0, 3);
      spread += Math.max(...rgb) - Math.min(...rgb);
    }
  }
  return spread;
}
assert(channelSpread(samples(edited, .7)) > channelSpread(samples(edited, .2)) + 1000,
  'The two clips must retain their own grain color settings');
console.log('PASS: grain threshold, size, monochrome and color, alpha, and per-clip video output. Evidence:', run);

const flatWidth = 680, flatHeight = 520;
const flat = file('flat.png');
media(['-f', 'lavfi', '-i', `color=c=0x808080:s=${flatWidth}x${flatHeight},format=rgb24`, '-frames:v', '1', flat]);
const texture = file('texture.png');
assert(await render(flat, texture, 'png', { grain: 1, grainSize: 2 }));
const field = samples(texture);
function correlation(dx, dy) {
  let cross = 0, first = 0, second = 0;
  for (let y = Math.max(0, -dy); y < Math.min(flatHeight, flatHeight - dy); y++) {
    for (let x = Math.max(0, -dx); x < Math.min(flatWidth, flatWidth - dx); x++) {
      const a = field[(y * flatWidth + x) * 4] - 127.5;
      const b = field[((y + dy) * flatWidth + x + dx) * 4] - 127.5;
      cross += a * b;
      first += a * a;
      second += b * b;
    }
  }
  return cross / Math.sqrt(first * second);
}
for (const [dx, dy] of [[0, 8], [8, 0], [10, 10], [502, 0], [0, 502], [262, -142]]) {
  assert(Math.abs(correlation(dx, dy)) < .08, `Grain should have no repeating pattern at offset (${dx}, ${dy})`);
}
console.log('PASS: the grain has no short axis or diagonal repetition at 2×.');
