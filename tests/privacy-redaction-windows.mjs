import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { crc32, deflateSync } from 'node:zlib';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';
import { encodeRasterPng } from '../apps/desktop/privacy-raster-sequence.mjs';
import { chromeCommand } from './chrome-command.mjs';
import { exrFixture } from './privacy-exr-fixture.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const runDirectory = await mkdtemp(path.join(qualification, 'privacy-redaction-'));
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe')
  : process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const ffmpeg = slot ? path.join(slot, 'resources', 'bin', 'metadata-tools', 'ffmpeg.exe') : process.env.FORGE_MEDIA_FFMPEG;
let core = new CoreClient(executable);
const title = 'Content Redaction Qualification';
const project = path.join(runDirectory, title);
const sourcePath = path.join(project, 'sources', 'private-source-canary.png');
const opaquePath = path.join(project, 'opaque', 'upstream-source.png');
const strict = { cleanerOptionsSchemaVersion: 2, mode: 'uncompromising' };
const saverConfig = folder => ({ folder, requireVerification: true, policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' });
const animationPolicy = { policyId: 'privacy.verified-animations.v1',
  policyDigest: '7af0c1d687488798f2d4cbb118dec207ae2b9fbc94da12b6a656cefe18070a40' };
const dimensions = { width: 24, height: 16 };
const reviewed = [{ x0: 4, y0: 3, x1: 12, y1: 11 }];
let revision;
let app;
let jpegRedaction;

function chunk(kind, payload) {
  const tagged = Buffer.concat([Buffer.from(kind), payload]);
  const head = Buffer.alloc(4);
  const tail = Buffer.alloc(4);
  head.writeUInt32BE(payload.length);
  tail.writeUInt32BE(crc32(tagged));
  return Buffer.concat([head, tagged, tail]);
}

function png(secret, alpha = true) {
  const { width, height } = dimensions;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = alpha ? 6 : 2;
  const channels = alpha ? 4 : 3;
  const stride = 1 + width * channels;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * stride + 1 + x * channels;
      pixels.set([x === 0 ? secret : 32, 93, 177], i);
      if (alpha) pixels[i + 3] = x === 0 ? 0 : 255;
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('tEXt', Buffer.from('Comment\0PRIVATE_METADATA_CANARY')), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

function photoshop(version) {
  const { width, height } = dimensions;
  const header = Buffer.alloc(26);
  header.write('8BPS');
  header.writeUInt16BE(version, 4);
  header.writeUInt16BE(3, 12);
  header.writeUInt32BE(height, 14);
  header.writeUInt32BE(width, 18);
  header.writeUInt16BE(8, 22);
  header.writeUInt16BE(3, 24);
  const privateMetadata = Buffer.from('PRIVATE_PHOTOSHOP_METADATA_CANARY');
  const resourceHeader = Buffer.alloc(12);
  resourceHeader.write('8BIM');
  resourceHeader.writeUInt16BE(1060, 4);
  resourceHeader.writeUInt32BE(privateMetadata.length, 8);
  const resourceLength = Buffer.alloc(4);
  resourceLength.writeUInt32BE(resourceHeader.length + privateMetadata.length + privateMetadata.length % 2);
  const channelSize = width * height;
  const pixels = Buffer.concat([Buffer.alloc(channelSize, 32), Buffer.alloc(channelSize, 93), Buffer.alloc(channelSize, 177)]);
  for (let y = 0; y < height; y++) pixels[y * width] = 29;
  return Buffer.concat([header, Buffer.alloc(4), resourceLength, resourceHeader, privateMetadata,
    Buffer.alloc(privateMetadata.length % 2), Buffer.alloc(version === 2 ? 8 : 4), Buffer.alloc(2), pixels]);
}

function verifyPixels(bytes, regions, alpha = true, secret = 29) {
  const { width, height } = dimensions;
  const expected = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const hidden = regions.some(region => x >= region.x0 && x < region.x1 && y >= region.y0 && y < region.y1);
      expected.set(hidden ? [0, 0, 0] : x === 0 && alpha ? [255, 255, 255] : [x === 0 ? secret : 32, 93, 177], (y * width + x) * 3);
    }
  }
  verifyPng(bytes, width, height, expected);
}

function verifyPng(bytes, width, height, pixels) {
  const worker = spawnSync(nativeToolPath(executable), ['--verify-privacy-png', String(width), String(height), createHash('sha256').update(pixels).digest('hex')], {
    input: bytes, encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(worker.status, 0, worker.error?.message ?? worker.stderr);
  assert.equal(JSON.parse(worker.stdout).bytes, bytes.length);
}

async function avif() {
  const { width, height } = dimensions;
  const file = path.join(runDirectory, 'fixture.avif');
  const filter = `color=c=white:size=${width}x${height},format=yuv420p,` +
    'setparams=range=limited:color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709';
  const encode = spawnSync(nativeToolPath(ffmpeg), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi',
    '-i', filter, '-frames:v', '1', '-threads', '1', '-c:v', 'libaom-av1', '-still-picture', '1', '-f', 'avif', file], {
    encoding: 'utf8', timeout: 30_000, windowsHide: true,
  });
  assert.ifError(encode.error);
  assert.equal(encode.status, 0, encode.stderr);
  return readFile(file);
}

function blurredJpeg() {
  const filter = "nullsrc=size=48x32,format=gray,geq=lum='if(between(X,16,31)*between(Y,8,23),230,18)',gblur=sigma=2";
  const result = spawnSync(nativeToolPath(ffmpeg), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi',
    '-i', filter, '-frames:v', '1', '-threads', '1', '-c:v', 'mjpeg', '-pix_fmt', 'yuvj444p', '-f', 'mjpeg', 'pipe:1'], {
    timeout: 30_000, windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}

function twoFrameGif(waitForInput = false) {
  const header = Buffer.from('47494638396101000100800000206080e14811', 'hex');
  const frame = (index, packed, delay) => Buffer.from([0x21, 0xf9, 4, packed, delay, 0, 0, 0,
    0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, index === 0 ? 0x44 : 0x4c, 1, 0]);
  return Buffer.concat([header, frame(0, 4, 7), frame(1, waitForInput ? 6 : 4, 9), Buffer.from([0x3b])]);
}

async function approveGifStates(targetId, sourceVersion, bytes, maskSecondFrame) {
  const checksum = value => createHash('sha256').update(value).digest('hex');
  const colors = [Buffer.from([32, 96, 128]), Buffer.from([225, 72, 17])];
  const frames = [];
  for (const [index, rgb] of colors.entries()) {
    const originalRaster = path.join(runDirectory, `${sourceVersion}-${index}.rgb`);
    await writeFile(originalRaster, rgb);
    const binding = { kind: 'reviewRedactionPdf', targetId, sourceVersion, originalRaster };
    const makeRender = pixels => ({ page: index + 1, pageCount: colors.length, sourceSha256: checksum(bytes),
      previewSha256: checksum(encodeRasterPng({ width: 1, height: 1, pixels })), rasterOutput: 'pdf',
      pixels: { width: 1, height: 1, widthMpt: 750, heightMpt: 750, pixelSha256: checksum(pixels) },
    });
    const initial = await request({ ...binding, regions: [], render: makeRender(rgb) });
    const regions = index === 1 && maskSecondFrame ? [{ x0: 0, y0: 0, x1: 1, y1: 1 }] : [];
    const render = regions.length ? makeRender(Buffer.alloc(3)) : makeRender(rgb);
    let token = initial.approvalToken;
    if (regions.length) {
      await request({ kind: 'editRedactionDraft', targetId, sourceVersion, page: index + 1,
        binding: initial.draft.binding, revision: initial.draft.revision, action: { kind: 'replace', regions } });
      token = (await request({ ...binding, regions, render })).approvalToken;
    }
    await request({ ...binding, regions, render, approvalToken: token });
    frames.push({ delay: [index === 0 ? 7 : 9, 100], pixelSha256: render.pixels.pixelSha256 });
  }
  return { width: 1, height: 1, plays: 1, posterSha256: null, frames };
}

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function rejected(pending, code) {
  const reply = await pending;
  assert.equal(reply.ok, false, JSON.stringify(reply));
  assert.equal(reply.error.code, code, JSON.stringify(reply.error));
  assert(!JSON.stringify(reply).includes('CANARY'));
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } })).revision;
}
async function portal(kind, label, x, y, payload = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x, y }, content: {
    kind: 'portal', typeId: `forge.${kind}`, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
async function connect(node, output, target, input) {
  const id = randomUUID();
  await apply({ kind: 'connect', id, source: { nodeId: node, portId: output }, target: { nodeId: target, portId: input } });
  return id;
}
const publish = (saver, folder) => core.request({ kind: 'publishVerifiedExport', targetId: saver,
  operationId: randomUUID(), baseRevision: revision, destination: path.join(project, folder) });
const preview = (targetId, sourceVersion, regions) => request({ kind: 'redactionPreview', targetId, sourceVersion, regions });
const approve = (targetId, sourceVersion, regions, approvalToken, contextReviewed) => core.request({
  kind: 'approveRedaction', targetId, sourceVersion, regions, approvalToken, contextReviewed,
});
const redact = targetId => core.request({ kind: 'runRedaction', targetId, operationId: randomUUID() });

try {
  await request({ kind: 'createIn', parent: runDirectory, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const directory of ['sources', 'opaque', 'direct', 'chained', 'rejected']) await mkdir(path.join(project, directory));
  const original = png(29);
  await writeFile(sourcePath, original);
  await writeFile(opaquePath, png(29, false));
  const sources = await portal('directory', 'Alpha source', 0, 0, { folder: ['sources'] });
  const opaque = await portal('directory', 'Opaque source', 0, 270, { folder: ['opaque'] });
  const node = await portal('content-redaction', 'Content Redaction', 360, 0);
  const cleaner = await portal('metadata-cleaner', 'Metadata Cleaner', 360, 270, { config: strict });
  const chained = await portal('content-redaction', 'Chained Redaction', 670, 270);
  const saver = await portal('saver', 'Verified Saver', 670, 0, { config: saverConfig('direct') });
  const chainSaver = await portal('saver', 'Chained Saver', 980, 270, { config: saverConfig('chained') });
  const report = await portal('dataset', 'Public Redaction Data', 360, -240);
  const inspection = await portal('metadata', 'Output inspection', 670, -240);
  const ordinary = await portal('saver', 'Ordinary Export', 980, 0, { config: { folder: 'rejected' } });
  await connect(sources, 'files', node, 'files');
  await connect(node, 'files', saver, 'files');
  await connect(node, 'signal', saver, 'trigger');
  const ordinaryLink = await connect(node, 'files', ordinary, 'files');
  await connect(node, 'data', report, 'data');
  await connect(node, 'files', inspection, 'files');
  await connect(opaque, 'files', cleaner, 'files');
  await connect(cleaner, 'files', chained, 'files');
  await connect(chained, 'files', chainSaver, 'files');
  const { files: [input] } = await request({ kind: 'redactionInputs', targetId: node });
  assert.equal(input.regions, null);
  await rejected(redact(node), 'REDACTION_REVIEW_REQUIRED');
  await rejected(core.request({ kind: 'redactionPreview', targetId: node, sourceVersion: input.sourceVersion,
    regions: [{ x0: 0, y0: 0, x1: 99, y1: 1 }] }), 'REDACTION_MASK_INVALID');
  const before = await preview(node, input.sourceVersion, []);
  const after = await preview(node, input.sourceVersion, reviewed);
  assert.equal(after.contextReviewRequired, false);
  assert.notEqual(after.approvalToken, before.approvalToken);
  await rejected(approve(node, input.sourceVersion, reviewed, before.approvalToken), 'REDACTION_PLAN_OUTDATED');
  assert((await approve(node, input.sourceVersion, reviewed, after.approvalToken)).ok);
  const running = redact(node);
  const canceledOperation = randomUUID();
  const canceledRun = core.request({ kind: 'runRedaction', targetId: node, operationId: canceledOperation });
  await core.cancelAnalysis(canceledOperation);
  assert.equal((await running).value.count, 1);
  await rejected(canceledRun, 'CANCELLED');
  const linked = await request({ kind: 'linkedAssets', targetId: ordinary, linkId: ordinaryLink, offset: 0, limit: 5 });
  await rejected(core.request({ kind: 'exportLinkedWorkflowFile', targetId: ordinary, linkId: ordinaryLink,
    sourceRevision: linked.sourceRevision, versionId: linked.items[0].versionId, destination: path.join(project, 'rejected', 'ordinary.png') }), 'RELEASE_GATE_REJECTED');
  assert.deepEqual(await readdir(path.join(project, 'rejected')), []);
  assert.equal((await publish(saver, 'direct')).value, 1);
  const directBytes = await readFile(path.join(project, 'direct', 'publication', 'file-0001.png'));
  assert.deepEqual(directBytes, Buffer.from(after.png, 'base64'));
  verifyPixels(directBytes, reviewed);
  const inspected = await request({ kind: 'runMetadata', request: { targetId: inspection, operationId: randomUUID(), baseRevision: revision } });
  const { files: [released] } = await request({ kind: 'metadataFiles', targetId: inspection, resultId: inspected.id, offset: 0, limit: 1 });
  assert.equal(released.asset.sha256, createHash('sha256').update(directBytes).digest('hex'));
  const selection = { kind: 'metadataPreview', targetId: inspection, resultId: inspected.id, versionId: released.asset.versionId };
  const inspectedPreview = await request(selection);
  assert.equal(inspectedPreview.kind, 'image');
  assert(!Buffer.from(inspectedPreview.png).includes('PRIVATE_METADATA_CANARY'));
  assert.equal(await request({ ...selection, embedded: true }), null);
  assert.deepEqual(await readFile(sourcePath), original);
  const table = JSON.stringify(await request({ kind: 'datasetWorkbook', nodeId: report }));
  assert(table.includes('Independent verification') && table.includes('Passed'));
  for (const privateValue of ['private-source-canary', after.approvalToken, input.sourceVersion, 'previewPixelSha256', 'x0']) {
    assert(!table.includes(privateValue), privateValue);
  }
  console.log('Direct verified output matches preview and expected pixels. Private fields and ordinary export are excluded.');

  assert.equal((await request({ kind: 'runMetadataCleaner', targetId: cleaner, operationId: randomUUID() })).cleaned, 1);
  const { files: [derivative] } = await request({ kind: 'redactionInputs', targetId: chained });
  const chainPreview = await preview(chained, derivative.sourceVersion, reviewed);
  assert((await approve(chained, derivative.sourceVersion, reviewed, chainPreview.approvalToken)).ok);
  assert.equal((await redact(chained)).value.count, 1);
  assert.equal((await publish(chainSaver, 'chained')).value, 1);
  verifyPixels(await readFile(path.join(project, 'chained', 'publication', 'file-0001.png')), reviewed, false);
  await writeFile(opaquePath, png(69, false));
  await rejected(publish(chainSaver, 'rejected'), 'RELEASE_GATE_REJECTED');
  assert.deepEqual(await readdir(path.join(project, 'rejected')), []);
  console.log('Verified Saver follows the Cleaner → Redaction lineage and blocks a changed root input.');

  await mkdir(path.join(project, 'animations'));
  await mkdir(path.join(project, 'animation-output'));
  const gif = twoFrameGif();
  const gifPath = path.join(project, 'animations', '01.gif');
  await writeFile(gifPath, gif);
  const animationInput = await portal('directory', 'Animated source', 0, 920, { folder: ['animations'] });
  const animationRedaction = await portal('content-redaction', 'Animation Redaction', 360, 920, { config: { preserveAnimation: true } });
  const animationSaver = await portal('saver', 'Animation Verified Saver', 670, 920,
    { config: { ...saverConfig('animation-output'), ...animationPolicy } });
  const animationInspection = await portal('metadata', 'Animation Inspection', 980, 920);
  await connect(animationInput, 'files', animationRedaction, 'files');
  await connect(animationRedaction, 'files', animationSaver, 'files');
  await connect(animationRedaction, 'signal', animationSaver, 'trigger');
  await connect(animationRedaction, 'files', animationInspection, 'files');
  const { files: [animationFile] } = await request({ kind: 'redactionInputs', targetId: animationRedaction });
  const playbackProof = await approveGifStates(animationRedaction, animationFile.sourceVersion, gif, true);
  assert.equal((await redact(animationRedaction)).value.count, 1);
  const animationReport = await request({ kind: 'runMetadata', request: {
    targetId: animationInspection, operationId: randomUUID(), baseRevision: revision,
  } });
  const { files: [inspectedApng] } = await request({ kind: 'metadataFiles', targetId: animationInspection,
    resultId: animationReport.id, offset: 0, limit: 1 });
  assert.equal(inspectedApng.asset.name, 'file-0001.apng');
  assert.equal((await publish(animationSaver, 'animation-output')).value, 1);
  const apng = await readFile(path.join(project, 'animation-output', 'publication', 'file-0001.apng'));
  assert.equal(inspectedApng.asset.sha256, createHash('sha256').update(apng).digest('hex'));
  const playbackPlan = Buffer.from(JSON.stringify(playbackProof));
  const playbackPlanLength = Buffer.alloc(4);
  playbackPlanLength.writeUInt32BE(playbackPlan.length);
  const verifiedPlayback = spawnSync(nativeToolPath(executable), ['--verify-privacy-apng'], {
    input: Buffer.concat([playbackPlanLength, playbackPlan, apng]), encoding: 'utf8', timeout: 10_000,
  });
  assert.ifError(verifiedPlayback.error);
  assert.equal(verifiedPlayback.status, 0, verifiedPlayback.stderr);
  assert.equal(JSON.parse(verifiedPlayback.stdout).sha256, createHash('sha256').update(apng).digest('hex'));
  const waitingGif = twoFrameGif(true);
  const waitingPath = path.join(project, 'animations', '02.gif');
  await writeFile(waitingPath, waitingGif);
  const { files: animationInputs } = await request({ kind: 'redactionInputs', targetId: animationRedaction });
  const waitingInput = animationInputs.find(file => file.sourceVersion !== animationFile.sourceVersion);
  assert(waitingInput);
  await approveGifStates(animationRedaction, waitingInput.sourceVersion, waitingGif, false);
  await rejected(redact(animationRedaction), 'REDACTION_ANIMATION_TIMING_UNSUPPORTED');
  await rejected(publish(animationSaver, 'rejected'), 'RELEASE_GATE_REJECTED');
  assert.deepEqual(await readdir(path.join(project, 'rejected')), []);
  assert.deepEqual(await readFile(gifPath), gif);
  assert.deepEqual(await readFile(waitingPath), waitingGif);
  console.log('Verified animation preserves approved frame pixels and declared playback. Inspector and Saver agree on the artifact. A GIF that waits for user input blocks the batch.');

  if (ffmpeg) {
    await mkdir(path.join(project, 'jpeg-source'));
    await mkdir(path.join(project, 'jpeg-output'));
    const originalJpeg = blurredJpeg();
    const jpegPath = path.join(project, 'jpeg-source', 'blurred.jpg');
    await writeFile(jpegPath, originalJpeg);
    const jpegSource = await portal('directory', 'Blurred JPEG source', 0, 600, { folder: ['jpeg-source'] });
    jpegRedaction = await portal('content-redaction', 'JPEG Redaction', 360, 600);
    const jpegSaver = await portal('saver', 'JPEG Verified Saver', 670, 600, { config: saverConfig('jpeg-output') });
    await connect(jpegSource, 'files', jpegRedaction, 'files');
    await connect(jpegRedaction, 'files', jpegSaver, 'files');
    await connect(jpegRedaction, 'signal', jpegSaver, 'trigger');
    const { files: [{ sourceVersion }] } = await request({ kind: 'redactionInputs', targetId: jpegRedaction });
    const narrow = [{ x0: 16, y0: 8, x1: 32, y1: 24 }];
    const partial = await preview(jpegRedaction, sourceVersion, narrow);
    assert.equal(partial.contextReviewRequired, true);
    const full = [{ x0: 24, y0: 0, x1: 48, y1: 32 }, { x0: 0, y0: 0, x1: 24, y1: 32 }];
    assert.equal((await preview(jpegRedaction, sourceVersion, full)).contextReviewRequired, false);
    await rejected(approve(jpegRedaction, sourceVersion, narrow, partial.approvalToken), 'REDACTION_CONTEXT_REVIEW_REQUIRED');
    await rejected(redact(jpegRedaction), 'REDACTION_REVIEW_REQUIRED');
    assert.deepEqual(await readdir(path.join(project, 'jpeg-output')), []);
    const expanded = [{ x0: 5, y0: 0, x1: 43, y1: 32 }];
    await rejected(approve(jpegRedaction, sourceVersion, expanded, partial.approvalToken, true), 'REDACTION_PLAN_OUTDATED');
    const reviewedJpeg = await preview(jpegRedaction, sourceVersion, expanded);
    assert.equal(reviewedJpeg.contextReviewRequired, true);
    const redChannel = (preview, x, y) => {
      const result = spawnSync(nativeToolPath(ffmpeg), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'png_pipe',
        '-i', 'pipe:0', '-frames:v', '1', '-threads', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], {
        input: Buffer.from(preview.png, 'base64'), timeout: 30_000, windowsHide: true,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr.toString());
      assert.equal(result.stdout.length, preview.width * preview.height * 3);
      return result.stdout[(y * preview.width + x) * 3];
    };
    assert(redChannel(partial, 14, 16) > 35, 'The narrow mask must leave the blurred edge visible');
    assert.equal(redChannel(reviewedJpeg, 14, 16), 0);
    assert((await approve(jpegRedaction, sourceVersion, expanded, reviewedJpeg.approvalToken, true)).ok);
    assert.equal((await redact(jpegRedaction)).value.count, 1);
    assert.equal((await publish(jpegSaver, 'jpeg-output')).value, 1);
    assert.deepEqual(await readFile(path.join(project, 'jpeg-output', 'publication', 'file-0001.png')), Buffer.from(reviewedJpeg.png, 'base64'));
    assert.deepEqual(await readFile(jpegPath), originalJpeg);
    console.log('A partially masked JPEG requires a fresh context review before approval and verified publication.');
  }

  await mkdir(path.join(project, 'desktop'));
  await apply({ kind: 'editWorkflow', id: saver, config: saverConfig('desktop') });
  core.close();
  if (jpegRedaction) {
    const db = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'));
    try {
      const saved = db.prepare('SELECT plan FROM privacy_redaction_plans WHERE target_id = ?').get(jpegRedaction);
      const legacy = JSON.parse(Buffer.from(saved.plan));
      assert.equal(legacy.jpegContextReviewVersion, 1);
      delete legacy.jpegContextReviewVersion;
      assert.equal(db.prepare('UPDATE privacy_redaction_plans SET plan = ? WHERE target_id = ?')
        .run(Buffer.from(JSON.stringify(legacy)), jpegRedaction).changes, 1);
    } finally { db.close(); }
  }
  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron,
    args: slot ? [] : [root], env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : { ...process.env,
      FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(runDirectory, 'Profile') } });
  const page = await app.firstWindow();
  const images = await app.evaluate(({ nativeImage }, encodings) => encodings.map(encoded => {
    const image = nativeImage.createFromBuffer(Buffer.from(encoded, 'base64'));
    return { size: image.getSize(), pixels: image.toBitmap().toString('base64') };
  }), [directBytes.toString('base64'), Buffer.from(inspectedPreview.png).toString('base64')]);
  assert.deepEqual(images[0].size, dimensions);
  assert.deepEqual(images[1], images[0]);
  assert.deepEqual(await readdir(path.join(project, 'direct', 'publication')), ['file-0001.png']);
  console.log('Metadata Inspection preview decoded to the exact published pixels. There was no embedded preview or public sidecar.');
  const window = await app.browserWindow(page);
  await window.evaluate(win => { win.show(); win.webContents.setBackgroundThrottling(false); });
  await window.dispose();
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await page.getByRole('article', { name: 'Content Redaction', exact: true }).dblclick();
  const panel = page.getByRole('region', { name: 'Content Redaction review' });
  await expect(panel.getByRole('button', { name: 'Reopen approval' })).toBeVisible();
  await panel.getByRole('button', { name: 'Reopen approval' }).click();
  await expect(panel.getByRole('button', { name: 'Run verified redaction' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Remove mask 1' }).click();
  await panel.getByRole('button', { name: 'Rotate view' }).click();
  await panel.getByRole('button', { name: 'Zoom in' }).click();
  const canvas = panel.getByTestId('redaction-canvas');
  await expect(canvas.getByRole('img', { name: 'Canonical source preview' })).toBeVisible();
  const box = await canvas.boundingBox();
  // Rotate the canonical (4.5, 3.5)→(11.5, 10.5) mask into the viewport; use reverse drag.
  const at = (x, y) => [box.x + (1 - y / dimensions.height) * box.width, box.y + x / dimensions.width * box.height];
  await page.mouse.move(...at(11.5, 10.5));
  await page.mouse.down();
  await page.mouse.move(...at(4.5, 3.5), { steps: 8 });
  await page.mouse.up();
  await expect(panel.getByRole('heading', { name: '1 mask' })).toBeVisible();
  await panel.getByRole('button', { name: 'Preview final' }).click();
  await panel.getByRole('button', { name: 'Approve final preview' }).click();
  await expect(panel.getByRole('button', { name: 'Run verified redaction' })).toBeEnabled();
  const displayed = await panel.getByRole('img', { name: 'Final redaction preview' }).getAttribute('src');
  assert.equal(displayed, 'data:image/png;base64,' + directBytes.toString('base64'));
  await panel.getByRole('button', { name: 'Run verified redaction' }).click();
  await expect.poll(async () => {
    const value = await page.evaluate(async nodeId => window.forge.project.datasetWorkbook({ projectId: (await window.forge.project.view()).value.space.projectId, nodeId }), report);
    return JSON.stringify(value).includes('Passed');
  }).toBe(true);
  await expect(panel.getByRole('button', { name: 'Run verified redaction' })).toBeEnabled();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  assert.deepEqual(await readFile(path.join(project, 'desktop', 'publication', 'file-0001.png')), directBytes);
  console.log('Desktop approval persists across reopen. Reverse drag on the zoomed, rotated preview produced the same canonical mask and verified bytes.');
  if (jpegRedaction) {
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('article', { name: 'JPEG Redaction', exact: true }).dblclick();
    await expect(panel.getByRole('button', { name: 'Run verified redaction' })).toBeDisabled();
    await expect(panel.getByRole('heading', { name: '1 mask' })).toBeVisible();
    await panel.getByRole('button', { name: 'Preview final' }).click();
    const context = panel.getByRole('checkbox', { name: 'I reviewed the visible area outside the masks' });
    const approvePreview = panel.getByRole('button', { name: 'Approve final preview' });
    await expect(context).toBeEnabled();
    await expect(approvePreview).toBeDisabled();
    await context.check();
    await expect(approvePreview).toBeEnabled();
    await approvePreview.click();
    await expect(panel.getByRole('button', { name: 'Reopen approval' })).toBeVisible();
    console.log('Desktop retains masks from a legacy JPEG approval and requires a new context confirmation.');
  }
  await writeFile(path.join(project, 'sources', 'unreviewed.txt'), 'An extra connected file awaiting approval.');
  const blocked = await page.evaluate(async nodeId => {
    const api = window.forge.project;
    const view = await api.view();
    return api.runWorkflow({ projectId: view.value.space.projectId, nodeId });
  }, node);
  assert(blocked.ok, JSON.stringify(blocked.error));
  assert.equal(blocked.value.failed, 1);
  assert.equal(blocked.value.success, 0);
  assert.deepEqual(await readFile(path.join(project, 'desktop', 'publication', 'file-0001.png')), directBytes);
  console.log('A newly connected unreviewed input blocks the full batch and its downstream signal.');

  await app.close();
  app = undefined;
  core = new CoreClient(executable);
  await request({ kind: 'open', directory: project });
  revision = (await request({ kind: 'view' })).revision;
  for (const directory of ['raster-input', 'raster-output', 'clean-output']) await mkdir(path.join(project, directory));
  const exr = exrFixture();
  const exrMask = { x0: 1, y0: 1, x1: 3, y1: 4 };
  const redactedExr = Buffer.from(exr.pixels);
  for (let y = exrMask.y0; y < exrMask.y1; y++) {
    redactedExr.fill(0, (y * exr.width + exrMask.x0) * 3, (y * exr.width + exrMask.x1) * 3);
  }
  const white = Buffer.alloc(dimensions.width * dimensions.height * 3, 255);
  const redactedWhite = Buffer.from(white);
  for (const mask of reviewed) {
    for (let y = mask.y0; y < mask.y1; y++) {
      redactedWhite.fill(0, (y * dimensions.width + mask.x0) * 3, (y * dimensions.width + mask.x1) * 3);
    }
  }
  const rasters = [['01-source.psd', photoshop(1)], ['02-source.psb', photoshop(2)], ['03-linear.exr', exr.bytes]];
  if (ffmpeg) rasters.push(['04-source.avif', await avif()]);
  const verifyRaster = (bytes, format, masked) => {
    if (format === 'exr') verifyPng(bytes, exr.width, exr.height, masked ? redactedExr : exr.pixels);
    else if (format === 'avif') verifyPng(bytes, dimensions.width, dimensions.height, masked ? redactedWhite : white);
    else verifyPixels(bytes, masked ? reviewed : [], false);
  };
  for (const [name, bytes] of rasters) await writeFile(path.join(project, 'raster-input', name), bytes);
  const photos = await portal('directory', 'Raster source', 0, 600, { folder: ['raster-input'] });
  const photoRedaction = await portal('content-redaction', 'Raster Redaction', 360, 600);
  const photoSaver = await portal('saver', 'Raster Saver', 670, 600, { config: saverConfig('raster-output') });
  const photoCleaner = await portal('metadata-cleaner', 'Raster Cleaner', 360, 880, { config: strict });
  const cleanSaver = await portal('saver', 'Clean raster Saver', 670, 880, { config: saverConfig('clean-output') });
  await connect(photos, 'files', photoRedaction, 'files');
  await connect(photoRedaction, 'files', photoSaver, 'files');
  await connect(photos, 'files', photoCleaner, 'files');
  await connect(photoCleaner, 'files', cleanSaver, 'files');
  const { files: photoInputs } = await request({ kind: 'redactionInputs', targetId: photoRedaction });
  assert.equal(photoInputs.length, rasters.length);
  for (const { sourceVersion, format } of photoInputs) {
    const regions = format === 'exr' ? [exrMask] : reviewed;
    const before = await preview(photoRedaction, sourceVersion, []);
    const final = await preview(photoRedaction, sourceVersion, regions);
    verifyRaster(Buffer.from(before.png, 'base64'), format, false);
    verifyRaster(Buffer.from(final.png, 'base64'), format, true);
    assert((await approve(photoRedaction, sourceVersion, regions, final.approvalToken)).ok);
  }
  assert.equal((await redact(photoRedaction)).value.count, rasters.length);
  assert.equal((await publish(photoSaver, 'raster-output')).value, rasters.length);
  assert.equal((await request({ kind: 'runMetadataCleaner', targetId: photoCleaner, operationId: randomUUID() })).cleaned, rasters.length);
  assert.equal((await publish(cleanSaver, 'clean-output')).value, rasters.length);
  const names = rasters.map((_, i) => `file-000${i + 1}.png`);
  for (const [folder, masked] of [['raster-output', true], ['clean-output', false]]) {
    const publication = path.join(project, folder, 'publication');
    assert.deepEqual(await readdir(publication), names);
    for (const [i, [name, original]] of rasters.entries()) {
      const bytes = await readFile(path.join(publication, names[i]));
      verifyRaster(bytes, path.extname(name).slice(1), masked);
      assert(!bytes.includes('PRIVATE_PHOTOSHOP_METADATA_CANARY') && !bytes.includes('PRIVATE_OPENEXR_OWNER_8159'));
      assert.deepEqual(await readFile(path.join(project, 'raster-input', name)), original);
    }
  }
  console.log(`PSD, PSB, EXR${ffmpeg ? ' and AVIF' : ''} pass Cleaner, Redaction and independent publication verification.`);
  console.log(`Evidence directory: ${runDirectory}`);
} finally {
  core.close();
  await app?.close();
}
