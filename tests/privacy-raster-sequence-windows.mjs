import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { readRasterSequence } from '../apps/desktop/privacy-raster-sequence.mjs';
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
const publication = path.join(project, 'released', 'publication');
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
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: node, portId: output }, target: { nodeId: target, portId: input } });
}
function sample(page, x, y) {
  const start = (y * page.width + x) * 3;
  return [...page.pixels.subarray(start, start + 3)];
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
  for (const directory of [sources, unsafe, path.join(project, 'released')]) await mkdir(directory);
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

  const originals = await Promise.all(fixtures.map(item => readFile(path.join(sources, item.name))));
  const input = await portal('directory', 'Raster files', 0, 0, { folder: ['sources'] });
  const rejected = await portal('directory', 'Incomplete states', 0, 370, { folder: ['unsafe'] });
  const node = await portal('content-redaction', 'Content Redaction', 350, 0);
  const negative = await portal('content-redaction', 'Blocked state files', 350, 370);
  const saver = await portal('saver', 'Verified Saver', 700, 0, { config: { folder: 'released', requireVerification: true,
    policyId: 'privacy.strict-raster.v1', policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' } });
  await wire(input, 'files', node, 'files');
  await wire(rejected, 'files', negative, 'files');
  await wire(node, 'files', saver, 'files');
  await wire(node, 'signal', saver, 'trigger');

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
    for (let number = 1; number <= fixture.pages; number++) {
      const button = editor.getByRole('button', { name: `${label} ${number} Needs review` });
      await expect(button).toBeVisible();
      if (number > 1) await button.click();
      await expect(preview).toBeEnabled();
      if (index === 0 && number === 2) {
        const box = await canvas.boundingBox();
        assert(box);
        await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.18);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.7, { steps: 6 });
        await page.mouse.up();
        await expect(editor.getByRole('heading', { name: '1 mask' })).toBeVisible();
      }
      await preview.click();
      await expect(approve).toBeEnabled();
      const pixels = await capture(canvas.getByRole('img', { name: 'Final redaction preview' }));
      if (index === 0 && number === 2) {
        assert.deepEqual(sample(pixels, 48, 39), [0, 0, 0]);
        assert.deepEqual(sample(pixels, 2, 3), base);
      } else assert.deepEqual(pixels.pixels, decoded[index][number - 1].pixels);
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
  console.log(JSON.stringify({ outcome: 'PASS', run, files: names, approvedStates: approved.map(pages => pages.length),
    gifIntermediateMask: true, apngPosterAndDisposal: true, negative: blocked, allOriginalsIntact: true, exactPixelsVerified: true }));
} finally {
  core.close();
  await app?.close();
}
