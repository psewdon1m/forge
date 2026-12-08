import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { unzipSync, zipSync } from 'fflate';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { readRasterSequence } from '../apps/desktop/privacy-raster-sequence.mjs';
import { encodePrivacyPdf } from '../apps/desktop/privacy-pdf.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const python = process.env.FORGE_TEST_PDF_PYTHON ?? 'python';
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-raster-'));
const title = 'Raster state qualification';
const project = path.join(run, title);
const sources = path.join(project, 'sources');
const unsafe = path.join(project, 'unsafe');
const extras = path.join(project, 'cleaner-extras');
const cleanerUnsafe = path.join(project, 'cleaner-unsafe');
const publication = path.join(project, 'released', 'publication');
const animationPublication = path.join(project, 'released-apng', 'publication');
const rasterPolicy = { requireVerification: true, policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' };
const animationPolicy = { requireVerification: true, policyId: 'privacy.verified-animations.v1',
  policyDigest: '7af0c1d687488798f2d4cbb118dec207ae2b9fbc94da12b6a656cefe18070a40' };
const archivePolicy = { requireVerification: true, policyId: 'privacy.verified-archives.v1',
  policyDigest: 'a228dd16adbe58bf1a258c0df2f7b2baab485056b0c228fc3277ca0ecde8d8fd' };
const fixtures = [
  { name: '01-states.gif', format: 'gif', pages: 4, animated: true },
  { name: '02-poster.apng', format: 'png', pages: 4, animated: true },
  { name: '03-states.webp', format: 'webp', pages: 3, animated: true },
  { name: '04-pages.tiff', format: 'tiff', pages: 2, animated: false },
  { name: '05-static.webp', format: 'webp', pages: 1, animated: false },
  { name: '06-lossy-alpha.webp', format: 'webp', pages: 3, animated: true },
];
const digest = pixels => createHash('sha256').update(pixels).digest('hex');
const core = new CoreClient(executable);
let revision;
let app;

function tool(program, args, options = {}) {
  const result = spawnSync(program, args, { windowsHide: true, timeout: 30_000, ...options });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}
async function request(command) {
  const result = await core.request(command);
  assert(result.ok, JSON.stringify(result.error));
  return result.value;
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
async function wire(node, output, target, input) {
  const id = randomUUID();
  await apply({ kind: 'connect', id, source: { nodeId: node, portId: output }, target: { nodeId: target, portId: input } });
  return id;
}
function sample(page, x, y) {
  const start = (y * page.width + x) * 3;
  return [...page.pixels.subarray(start, start + 3)];
}
function be32(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}
function pngChunk(type, data) {
  const chunk = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([be32(data.length), chunk, be32(crc32(chunk))]);
}
function declaredApngDelays(bytes) {
  const delays = [];
  for (let offset = 8; offset < bytes.length; offset += 12 + bytes.readUInt32BE(offset)) {
    if (bytes.toString('ascii', offset + 4, offset + 8) === 'fcTL') {
      delays.push([bytes.readUInt16BE(offset + 28), bytes.readUInt16BE(offset + 30) || 100]);
    }
  }
  return delays;
}
function pngInputs() {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = pngChunk('IHDR', Buffer.concat([be32(3), be32(1), Buffer.from([8, 6, 0, 0, 0])]));
  const metadata = pngChunk('tEXt', Buffer.from('Author\0HOST-TEST-123'));
  const pixels = pngChunk('IDAT', deflateSync(Buffer.from([0, 77, 89, 101, 0, 10, 20, 30, 128, 9, 10, 11, 255])));
  const end = pngChunk('IEND', Buffer.alloc(0));
  const animation = pngChunk('acTL', Buffer.concat([be32(1), be32(3)]));
  const frame = pngChunk('fcTL', Buffer.concat([be32(0), be32(3), be32(1), Buffer.alloc(8), Buffer.from([0, 1, 0, 10, 0, 0])]));
  return {
    still: Buffer.concat([signature, header, metadata, pixels, end]),
    oneFrame: Buffer.concat([signature, header, metadata, animation, frame, pixels, end]),
    lateControl: Buffer.concat([signature, header, metadata, pixels, animation, frame, end]),
  };
}
function approvedPlan(pages) {
  return pages.map(({ width, height, pixels }) => ({ width, height, widthMpt: width * 750,
    heightMpt: height * 750, pixelSha256: digest(pixels) }));
}
function verifyRasters(bytes, pages, format) {
  const plan = approvedPlan(pages);
  assert(!bytes.includes('HOST-TEST-123'));
  if (format === 'pdf') {
    const json = Buffer.from(JSON.stringify(plan));
    const result = JSON.parse(tool(executable, ['--verify-privacy-pdf'], {
      input: Buffer.concat([be32(json.length), json, bytes]), encoding: 'utf8',
    }));
    assert.deepEqual(result.pages, plan);
    assert.equal(result.sha256, digest(bytes));
  } else {
    const expected = plan[0];
    const result = JSON.parse(tool(executable, ['--verify-privacy-png', `${expected.width}`, `${expected.height}`, expected.pixelSha256], {
      input: bytes, encoding: 'utf8',
    }));
    assert.equal(result.sha256, digest(bytes));
  }
}
async function capture(image) {
  const { width, height, rgb } = await image.evaluate(img => {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const rgb = new Uint8Array(canvas.width * canvas.height * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      rgb[j] = rgba[i]; rgb[j + 1] = rgba[i + 1]; rgb[j + 2] = rgba[i + 2];
    }
    return { width: canvas.width, height: canvas.height, rgb: rgb.toBase64() };
  });
  return { width, height, pixels: Buffer.from(rgb, 'base64') };
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const directory of [sources, unsafe, extras, cleanerUnsafe, ...['released', 'released-apng', 'cleaned', 'blocked'].map(name => path.join(project, name))]) await mkdir(directory);
  tool(python, ['-c', `from pathlib import Path
from PIL import Image, ImageDraw
import sys
root=Path(sys.argv[1]); target=Path(sys.argv[2])
base=Image.new('RGB',(128,96),(32,96,128))
secret=base.copy(); ImageDraw.Draw(secret).rectangle((32,24,71,55), fill=(225,72,17))
other=base.copy(); ImageDraw.Draw(other).rectangle((90,67,110,84), fill=(16,204,102))
late=base.copy(); ImageDraw.Draw(late).rectangle((10,6,22,20), fill=(222,192,80))
base.save(root/'01-states.gif', save_all=True, append_images=[secret,other,late], disposal=[1,3,2,1], duration=[70,90,45,100], loop=2, comment=b'HOST-TEST-123')
poster=Image.new('RGBA',base.size,(144,90,30,255))
anim=base.convert('RGBA')
overlay=Image.new('RGBA',base.size,(38,88,17,0)); ImageDraw.Draw(overlay).rectangle((32,24,71,55),fill=(210,100,20,128))
last=Image.new('RGBA',base.size,(0,0,0,0)); ImageDraw.Draw(last).rectangle((90,67,110,84), fill=(16,204,102,255))
poster.save(root/'02-poster.apng',format='PNG', save_all=True, default_image=True, append_images=[anim,overlay,last], disposal=[0,2,0], blend=[0,1,1], duration=[25,50,100], loop=4)
base.save(root/'03-states.webp', save_all=True, append_images=[secret,other], lossless=True, duration=[70,90,45], loop=1)
second=Image.new('RGB',(82,54),(140,32,77))
base.save(root/'04-pages.tiff', save_all=True, append_images=[second], compression='tiff_adobe_deflate')
other.save(root/'05-static.webp', lossless=True)
transparent=Image.new('RGBA',base.size,(250,20,100,0))
visible=transparent.copy(); ImageDraw.Draw(visible).rectangle((32,24,71,55),fill=(40,100,204,255))
transparent.save(root/'06-lossy-alpha.webp',save_all=True,append_images=[visible,last],duration=[70,90,45],quality=92,lossless=False,loop=1)
missing=(root/'01-states.gif').read_bytes()[:-1]; (target/'missing-trailer.gif').write_bytes(missing)
many=[Image.new('RGB',(2,2),(i,0,255-i)) for i in range(129)]
many[0].save(target/'over-budget.gif',save_all=True,append_images=many[1:],duration=25,loop=0)
(target/'concatenated.webp').write_bytes((root/'05-static.webp').read_bytes()*2)`, sources, unsafe]);
  const alphaPng = pngInputs();
  const flattened = [{ width: 3, height: 1, pixels: Buffer.from([255, 255, 255, 132, 137, 142, 9, 10, 11]) }];
  const singleGif = Buffer.from('47494638396101000100800000206080ffffff2c00000000010001000002024401003b', 'hex');
  const singleGifPixels = [{ width: 1, height: 1, pixels: Buffer.from([32, 96, 128]) }];

  const originals = await Promise.all(fixtures.map(item => readFile(path.join(sources, item.name))));
  await Promise.all([
    writeFile(path.join(extras, '07-alpha.png'), alphaPng.still),
    writeFile(path.join(extras, '08-one-state.png'), alphaPng.oneFrame),
    writeFile(path.join(extras, '09-one-state.gif'), singleGif),
    writeFile(path.join(extras, '10-states.zip'), zipSync({ 'private.gif': originals[0], 'private.webp': originals[2], 'one-frame.gif': singleGif })),
    writeFile(path.join(cleanerUnsafe, 'late-apng.png'), alphaPng.lateControl),
    writeFile(path.join(cleanerUnsafe, 'healthy.png'), alphaPng.still),
    ...((await readdir(unsafe)).map(async name => writeFile(path.join(cleanerUnsafe, name), await readFile(path.join(unsafe, name))))),
  ]);
  const input = await portal('directory', 'Raster files', 0, 0, { folder: ['sources'] });
  const rejected = await portal('directory', 'Incomplete states', 0, 370, { folder: ['unsafe'] });
  const node = await portal('content-redaction', 'Content Redaction', 350, 0);
  const negative = await portal('content-redaction', 'Blocked state files', 350, 370);
  const saver = await portal('saver', 'Verified Saver', 700, 0, { config: { folder: 'released', ...rasterPolicy } });
  const redactionData = await portal('dataset', 'Raster redaction results', 1020, 0);
  await wire(input, 'files', node, 'files');
  await wire(rejected, 'files', negative, 'files');
  await wire(node, 'files', saver, 'files');
  await wire(node, 'signal', saver, 'trigger');
  await wire(node, 'data', redactionData, 'data');
  const extraInput = await portal('directory', 'Extra raster files', 0, 620, { folder: ['cleaner-extras'] });
  const cleaner = await portal('metadata-cleaner', 'Raster Cleaner', 350, 620, { config: { cleanerOptionsSchemaVersion: 2,
    mode: 'uncompromising', rebuildZipMembers: true } });
  const cleanerSaver = await portal('saver', 'Cleaned images', 700, 620, { config: { folder: 'cleaned', ...archivePolicy } });
  const cleanerData = await portal('dataset', 'Raster cleaning results', 1020, 620);
  await wire(input, 'files', cleaner, 'files');
  await wire(extraInput, 'files', cleaner, 'files');
  await wire(cleaner, 'files', cleanerSaver, 'files');
  await wire(cleaner, 'signal', cleanerSaver, 'trigger');
  await wire(cleaner, 'data', cleanerData, 'data');
  const badCleanerInput = await portal('directory', 'Incomplete Cleaner inputs', 0, 875, { folder: ['cleaner-unsafe'] });
  const badCleaner = await portal('metadata-cleaner', 'Incomplete Cleaner', 350, 875, { config: { cleanerOptionsSchemaVersion: 2, mode: 'safe' } });
  const badSaver = await portal('saver', 'Blocked export', 700, 875, { config: { folder: 'blocked', ...archivePolicy } });
  await wire(badCleanerInput, 'files', badCleaner, 'files');
  const badLink = await wire(badCleaner, 'files', badSaver, 'files');
  await wire(badCleaner, 'signal', badSaver, 'trigger');

  const { files: bad } = await request({ kind: 'redactionInputs', targetId: negative });
  assert.equal(bad.length, 3);
  const blocked = [];
  for (const file of bad) {
    const reply = await core.request({ kind: 'stageRedactionDocument', targetId: negative, sourceVersion: file.sourceVersion,
      destination: path.join(run, 'must-not-stage') });
    blocked.push(reply.error?.code);
  }
  assert.deepEqual(blocked.sort(), ['LIMIT_EXCEEDED', 'REDACTION_RENDER_UNSUPPORTED', 'REDACTION_RENDER_UNSUPPORTED']);
  assert(!(await readdir(run)).includes('must-not-stage'));
  const { files } = await request({ kind: 'redactionInputs', targetId: node });
  assert.deepEqual(files.map(file => [file.format, file.supported, file.paginated]), fixtures.map(file => [file.format, true, true]));
  const decoded = [];
  for (const [index, file] of files.entries()) {
    const destination = path.join(run, `raster-${index}.snapshot`);
    const staged = await request({ kind: 'stageRedactionDocument', targetId: node, sourceVersion: file.sourceVersion, destination });
    const bytes = await readFile(destination);
    assert.equal(digest(bytes), staged.stagedSha256);
    assert.equal(digest(originals[index]), staged.sha256);
    assert.equal(staged.rasterSequence, true);
    const result = readRasterSequence(bytes);
    assert.equal(result.pages.length, fixtures[index].pages, fixtures[index].name);
    assert.equal(result.animated, fixtures[index].animated);
    decoded.push(result.pages);
  }
  const base = [32, 96, 128];
  const secret = [225, 72, 17];
  for (const index of [0, 2]) {
    assert.deepEqual(sample(decoded[index][0], 48, 39), base);
    assert.deepEqual(sample(decoded[index][1], 48, 39), secret);
    assert.deepEqual(sample(decoded[index][2], 48, 39), base);
  }
  assert.deepEqual(sample(decoded[0][3], 101, 75), base, 'GIF background disposal removed the preceding tile');
  assert.deepEqual(sample(decoded[1][0], 48, 39), [144, 90, 30]);
  assert.deepEqual(sample(decoded[1][1], 48, 39), base);
  assert.deepEqual(sample(decoded[1][2], 48, 39), [121, 98, 74], 'APNG alpha-over');
  assert.deepEqual(sample(decoded[1][3], 48, 39), base, 'APNG previous disposal');
  assert.deepEqual([decoded[3][1].width, decoded[3][1].height], [82, 54]);
  assert(originals[5].includes('ALPH'));
  assert.deepEqual(sample(decoded[5][0], 48, 39), [255, 255, 255], 'transparent WebP RGB is discarded');
  assert(sample(decoded[5][1], 48, 39)[2] > 150, 'visible lossy alpha tile');
  assert.deepEqual(sample(decoded[5][2], 48, 39), [255, 255, 255], 'disposed WebP tile');
  const stagedPath = path.join(run, 'cleaner-apng.snapshot');
  const staged = await request({ kind: 'stageCleanerRasterSequence', targetId: cleaner, sourceVersion: files[1].sourceVersion,
    destination: stagedPath });
  assert.equal(staged.sha256, digest(originals[1]));
  assert.equal(staged.stagedSha256, digest(await readFile(stagedPath)));
  const forged = path.join(run, 'reordered-frames.pdf');
  await writeFile(forged, encodePrivacyPdf(decoded[1].slice().reverse()));
  const rejection = await request({ kind: 'runMetadataCleaner', targetId: cleaner, operationId: randomUUID(),
    preparedRasters: { [files[1].sourceVersion]: { sha256: staged.sha256, stagedSha256: staged.stagedSha256, destination: forged } } });
  assert(rejection.failed > 0);
  const badTable = (await request({ kind: 'datasetWorkbook', nodeId: cleanerData })).workbook.sheets.flatMap(sheet => sheet.rows.map(row => row.cells));
  assert.match(JSON.stringify(badTable), /PRIVACY_VERIFIER_UNAVAILABLE|RELEASE_GATE_REJECTED/u);
  const plan = (await request({ kind: 'metadataCleanerStatus', targetId: cleaner })).plan;
  assert.deepEqual([plan.candidates, plan.blocked], [10, 0]);
  assert.match(plan.formats.find(format => format.input === 'webp').warning, /timing and looping/u);
  console.log('Native inventories, canvas compositing and incomplete-source refusals passed.');
  core.close();

  app = await _electron.launch({ executablePath: electron, args: [root], env: { ...process.env,
    FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') } });
  const page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(window => { window.show(); window.webContents.setBackgroundThrottling(false); });
  await window.dispose();
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await page.getByRole('article', { name: 'Content Redaction', exact: true }).dblclick();
  const editor = page.getByRole('region', { name: 'Content Redaction review' });
  const canvas = editor.getByTestId('redaction-canvas');
  const preview = editor.getByRole('button', { name: 'Preview final' });
  const approve = editor.getByRole('button', { name: 'Approve final preview' });
  const execute = editor.getByRole('button', { name: 'Run verified redaction' });
  await expect(execute).toBeDisabled();

  const approved = [];
  for (const [index, fixture] of fixtures.entries()) {
    await editor.getByRole('button', { name: new RegExp(`^Source ${index + 1} ·`) }).click();
    const pages = [];
    const label = fixture.animated ? 'State' : 'Page';
    if (fixture.animated) await expect(editor.getByText(/Animation timing and looping are removed/)).toBeVisible();
    let copiedMask;
    if (index === 0) {
      const previews = editor.getByRole('navigation', { name: 'Animation states' }).getByTestId('redaction-page-thumbnail');
      await expect(previews).toHaveCount(1);
      await editor.getByRole('button', { name: 'Load thumbnails', exact: true }).click();
      await expect(previews).toHaveCount(fixture.pages, { timeout: 25_000 });
      await editor.getByRole('button', { name: 'State 2 Needs review', exact: true }).click();
      await expect(canvas).toHaveClass(/editable/);
      await canvas.scrollIntoViewIfNeeded();
      await expect.poll(() => canvas.evaluate(element => {
        const { left, top, width, height } = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(left + width * 0.2, top + height * 0.18));
      })).toBe(true);
      const box = await canvas.boundingBox();
      assert(box);
      await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.18);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.7, { steps: 6 });
      await page.mouse.up();
      await expect(editor.getByRole('heading', { name: '1 mask' })).toBeVisible();
      const current = await page.evaluate(async ({ targetId, sourceVersion }) => {
        const api = window.forge.project;
        const { space } = (await api.view()).value;
        return api.redactionPreview({ projectId: space.projectId, targetId, sourceVersion, page: 2, regions: [] });
      }, { targetId: node, sourceVersion: files[0].sourceVersion });
      assert(current.ok, JSON.stringify(current.error));
      [copiedMask] = current.value.draft.regions;
      await editor.getByRole('button', { name: 'Copy mask 1', exact: true }).click();
      await editor.getByLabel('Apply to', { exact: true }).selectOption('all');
      await editor.getByRole('button', { name: 'Apply mask', exact: true }).click();
      await expect(editor.getByRole('status').filter({ hasText: 'Mask applied to 3 of 3 destinations' })).toBeVisible();
    }
    for (let number = 1; number <= fixture.pages; number++) {
      const button = editor.getByRole('button', { name: `${label} ${number} Needs review` });
      await expect(button).toBeVisible();
      if (number > 1 || copiedMask) await button.click();
      await expect(preview).toBeEnabled();
      if (copiedMask) await expect(editor.getByRole('heading', { name: '1 mask' })).toBeVisible();
      await preview.click();
      await expect(approve).toBeEnabled();
      const pixels = await capture(canvas.getByRole('img', { name: 'Final redaction preview' }));
      const expected = Buffer.from(decoded[index][number - 1].pixels);
      if (copiedMask) {
        const { x0, y0, x1, y1 } = copiedMask;
        for (let row = y0; row < y1; row++) expected.fill(0, (row * pixels.width + x0) * 3, (row * pixels.width + x1) * 3);
      }
      assert.deepEqual(pixels.pixels, expected);
      pages.push({ width: pixels.width, height: pixels.height, widthMpt: pixels.width * 750,
        heightMpt: pixels.height * 750, pixelSha256: digest(pixels.pixels) });
      await approve.click();
      await expect(editor.getByRole('button', { name: `${label} ${number} Approved` })).toBeVisible();
      if (index < fixtures.length - 1 || number < fixture.pages) await expect(execute).toBeDisabled();
    }
    approved.push(pages);
  }
  await expect(execute).toBeEnabled();
  await execute.click();
  const names = ['file-0001.pdf', 'file-0002.pdf', 'file-0003.pdf', 'file-0004.pdf', 'file-0005.png', 'file-0006.pdf'];
  await expect.poll(() => readdir(publication).catch(() => []), { timeout: 60_000 }).toEqual(names);
  for (const [index, name] of names.entries()) {
    const file = path.join(publication, name);
    const bytes = await readFile(file);
    if (name.endsWith('.pdf')) {
      const plan = Buffer.from(JSON.stringify(approved[index]));
      const size = Buffer.alloc(4);
      size.writeUInt32BE(plan.length);
      const verification = JSON.parse(tool(executable, ['--verify-privacy-pdf'], { input: Buffer.concat([size, plan, bytes]), encoding: 'utf8' }));
      assert.equal(verification.sha256, digest(bytes));
      assert.deepEqual(verification.pages, approved[index]);
      tool(process.env.FORGE_TEST_PDFTOPPM ?? 'pdftoppm', ['-r', '96', '-png', file, path.join(run, `published-${index}`)]);
    } else {
      const expected = approved[index][0];
      const verification = JSON.parse(tool(executable, ['--verify-privacy-png', `${expected.width}`, `${expected.height}`, expected.pixelSha256], { input: bytes, encoding: 'utf8' }));
      assert.equal(verification.sha256, digest(bytes));
    }
    assert.deepEqual(await readFile(path.join(sources, fixtures[index].name)), originals[index]);
  }

  const changeSaverPolicy = policy => page.evaluate(async ({ saver, policy }) => {
    const api = window.forge.project;
    const { space, revision } = (await api.view()).value;
    return api.apply({ projectId: space.projectId, operationId: crypto.randomUUID(), baseRevision: revision,
      change: { kind: 'editWorkflow', id: saver, config: { folder: 'released-apng', ...policy } } });
  }, { saver, policy });
  const runWorkflow = target => page.evaluate(async nodeId => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    return api.runWorkflow({ projectId: space.projectId, nodeId });
  }, target);
  const playback = editor.getByRole('checkbox', { name: 'Preserve animation' });
  await playback.click();
  await expect(playback).toBeChecked();
  await expect(editor.getByText(/Verified APNG preserves frame timing/)).toBeVisible();
  assert((await changeSaverPolicy(rasterPolicy)).ok);
  const stalePdf = await runWorkflow(saver);
  assert(stalePdf.ok && stalePdf.value.failed === 1, JSON.stringify(stalePdf));
  assert.deepEqual(await readdir(path.dirname(animationPublication)), []);
  const blockedApng = await runWorkflow(node);
  assert(blockedApng.ok && blockedApng.value.success === 1 && blockedApng.value.failed === 1, JSON.stringify(blockedApng));
  assert.deepEqual(await readdir(path.dirname(animationPublication)), []);
  assert((await changeSaverPolicy(animationPolicy)).ok);
  const publishedApng = await runWorkflow(saver);
  assert(publishedApng.ok && publishedApng.value.success === 1 && publishedApng.value.failed === 0, JSON.stringify(publishedApng));
  const animationNames = names.map((name, index) => fixtures[index].animated ? name.replace(/\.pdf$/u, '.apng') : name);
  assert.deepEqual(await readdir(animationPublication), animationNames);
  const apngDelays = declaredApngDelays(originals[1]);
  assert.deepEqual(apngDelays.map(([numerator, denominator]) => numerator / denominator), [0.025, 0.05, 0.1]);
  const expectedPlayback = [
    { plays: 3, delays: [[7, 100], [9, 100], [4, 100], [10, 100]] },
    { plays: 4, delays: apngDelays, poster: true },
    { plays: 1, delays: [[7, 100], [9, 100], [9, 200]] },
    null, null,
    { plays: 1, delays: [[7, 100], [9, 100], [9, 200]] },
  ];
  for (const [index, name] of animationNames.entries()) {
    const bytes = await readFile(path.join(animationPublication, name));
    const expected = expectedPlayback[index];
    if (!expected) {
      assert.deepEqual(bytes, await readFile(path.join(publication, names[index])));
      continue;
    }
    const [{ width, height }] = approved[index];
    const offset = expected.poster ? 1 : 0;
    const plan = Buffer.from(JSON.stringify({ width, height, plays: expected.plays,
      posterSha256: expected.poster ? approved[index][0].pixelSha256 : null,
      frames: expected.delays.map((delay, frame) => ({ delay, pixelSha256: approved[index][frame + offset].pixelSha256 })),
    }));
    const verification = JSON.parse(tool(executable, ['--verify-privacy-apng'], {
      input: Buffer.concat([be32(plan.length), plan, bytes]), encoding: 'utf8',
    }));
    assert.equal(verification.sha256, digest(bytes));
    assert(!bytes.includes('HOST-TEST-123'));
  }
  const animationData = await page.evaluate(async nodeId => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    return (await api.datasetWorkbook({ projectId: space.projectId, nodeId })).value;
  }, redactionData);
  assert.match(JSON.stringify(animationData), /All approved animation states and playback timing/u);
  assert(!JSON.stringify(animationData).includes('HOST-TEST-123'));
  await playback.click();
  await expect(playback).not.toBeChecked();
  const staleApng = await runWorkflow(saver);
  assert(staleApng.ok && staleApng.value.failed === 1, JSON.stringify(staleApng));
  console.log('Opt-in APNG matches approved frame and poster pixels and exact declared playback. Default Saver and stale PDF and APNG receipts blocked release.');

  const runCleaner = nodeId => page.evaluate(async node => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    const workflow = await api.runWorkflow({ projectId: space.projectId, nodeId: node });
    const status = await api.metadataCleanerStatus({ projectId: space.projectId, targetId: node });
    return { last: status.value?.last, workflowFailures: workflow.value?.failed, error: workflow.error ?? status.error };
  }, nodeId);
  // Return to Space so both Saver chains run through the same renderer entry point.
  await page.keyboard.press('Escape');
  const cleaned = await runCleaner(cleaner);
  assert.deepEqual([cleaned.last?.total, cleaned.last?.cleaned, cleaned.last?.failed, cleaned.workflowFailures], [10, 10, 0, 0], JSON.stringify(cleaned));
  const cleanDirectory = path.join(project, 'cleaned', 'publication');
  const cleanNames = [...names, 'file-0007.png', 'file-0008.pdf', 'file-0009.pdf', 'file-0010.zip'];
  await expect.poll(() => readdir(cleanDirectory).catch(() => []), { timeout: 60_000 }).toEqual(cleanNames);
  const cleanerPages = [...decoded, flattened, flattened, singleGifPixels];
  for (const [index, pages] of cleanerPages.entries()) {
    const name = cleanNames[index];
    verifyRasters(await readFile(path.join(cleanDirectory, name)), pages, name.split('.').at(-1));
  }
  const zip = await readFile(path.join(cleanDirectory, 'file-0010.zip'));
  const members = unzipSync(zip);
  assert.deepEqual(Object.keys(members), ['file-0001.pdf', 'file-0002.pdf', 'file-0003.pdf']);
  for (const [index, bytes] of Object.values(members).entries()) {
    verifyRasters(Buffer.from(bytes), [decoded[0], decoded[2], singleGifPixels][index], 'pdf');
  }
  assert(!zip.includes('one-frame.gif') && !zip.includes('private.webp'));

  const incomplete = await runCleaner(badCleaner);
  assert.deepEqual([incomplete.last?.total, incomplete.last?.cleaned, incomplete.last?.failed], [5, 1, 4], JSON.stringify(incomplete));
  const evidence = await page.evaluate(async ([nodeId, targetId, linkId]) => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    const workbook = (await api.datasetWorkbook({ projectId: space.projectId, nodeId })).value;
    const privateOutput = (await api.linkedAssets({ projectId: space.projectId, targetId, linkId, offset: 0, limit: 10 })).value;
    return { workbook, privateOutput };
  }, [cleanerData, badSaver, badLink]);
  assert.equal(evidence.privateOutput?.total, 1);
  const table = JSON.stringify(evidence.workbook);
  assert.match(table, /Verified pages or states/u);
  assert.match(table, /Playback timing and looping were discarded/u);
  assert(!table.includes('HOST-TEST-123') && !table.includes('02-poster.apng'));
  assert.equal(await stat(path.join(project, 'blocked', 'publication')).then(() => true, () => false), false);
  for (const [index, fixture] of fixtures.entries()) {
    assert.deepEqual(await readFile(path.join(sources, fixture.name)), originals[index]);
  }
  assert.deepEqual(await readFile(path.join(extras, '07-alpha.png')), alphaPng.still);
  console.log(JSON.stringify({ outcome: 'PASS', run, files: names, approvedStates: approved.map(pages => pages.length),
    gifMaskCopiedToAllStates: true, gifThumbnails: 4, apngPosterAndDisposal: true, negative: blocked, allOriginalsIntact: true, exactPixelsVerified: true,
    cleanerOutputs: cleanNames, cleanedNestedSequences: 3, reorderedStatesRejected: true, singleFrameApngAndGifAsPdf: true,
    hiddenRgbAndTextRemoved: true, noReleaseSignalOnFourIncompleteSources: true,
    redactedApngOutputs: animationNames, exactApprovedPlayback: true, rejectedIncompatibleSaverAndStaleReceipts: true }));
} finally {
  core.close();
  await app?.close();
}
