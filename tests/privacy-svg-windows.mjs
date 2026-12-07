import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { encodeRasterPng } from '../apps/desktop/privacy-raster-sequence.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-svg-'));
const title = 'Static vector privacy qualification';
const project = path.join(run, title);
const sources = path.join(project, 'sources');
const unsafe = path.join(project, 'unsafe');
const width = 160;
const height = 96;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const marker = 'PRIVATE_HOST_TEST_SVG_AUTHOR';
const embedded = encodeRasterPng({ width: 3, height: 3, pixels: Buffer.alloc(27).fill(Buffer.from([230, 190, 36])) });
const imageUri = 'data:image/png;base64,' + embedded.toString('base64');
const graphics = `<metadata><creator:name xmlns:creator="urn:qa">${marker}</creator:name></metadata>
  <title>${marker}</title><desc>private note</desc>
  <defs><rect id="secret" width="46" height="32" fill="#df4028"/>
  <linearGradient id="shading"><stop offset="0" stop-color="#20e050"/><stop offset="1" stop-color="#8040b0"/></linearGradient>
  </defs>
  <style>.blue {fill: #206080} g > .stripe {fill: url(#shading)}</style>
  <g><rect x="4" y="6" width="148" height="79" class="blue"/>
  <use xlink:href="#secret" x="36" y="22"/>
  <rect x="83" y="7" width="24" height="18" class="stripe"/>
  <image x="120" y="12" width="22" height="22" href="${imageUri}"/>
  <text x="14" y="74" font-family="Arial" font-size="13" fill="#fff">Forge QA</text></g>`;
const svg = (body, size = `width="${width}" height="${height}"`) =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${size} viewBox="0 0 ${width} ${height}">${body}</svg>`;
const raw = [Buffer.from(svg(graphics)), gzipSync(Buffer.from(svg(graphics, '')))];
const names = ['01-original.svg', '02-compressed.svgz'];
const core = new CoreClient(executable);
const policy = { requireVerification: true, policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' };
let revision;
let app;
let requests = 0;
const server = createServer((_request, response) => { requests++; response.writeHead(404).end(); });
await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
const external = `http://127.0.0.1:${server.address().port}/private.svg`;

async function request(command) {
  const response = await core.request(command);
  assert(response.ok, JSON.stringify(response.error));
  return response.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } })).revision;
}
async function portal(type, label, x, y, options = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x, y }, content: {
    kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(options),
  } } });
  return id;
}
async function wire(node, port, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: node, portId: port }, target: { nodeId: target, portId: input } });
}
async function saver(target, label, folder, y) {
  const id = await portal('saver', label, 700, y, { config: { ...policy, folder } });
  await wire(target, 'files', id, 'files');
  await wire(target, 'signal', id, 'trigger');
}
function verify(bytes, expected) {
  assert(!bytes.includes(marker) && !bytes.includes('<svg'));
  const result = spawnSync(executable, ['--verify-privacy-png', `${width}`, `${height}`, digest(expected)], {
    input: bytes, encoding: 'utf8', windowsHide: true, timeout: 20_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const proof = JSON.parse(result.stdout);
  assert.equal(proof.sha256, digest(bytes));
  assert.equal(proof.pixelSha256, digest(expected));
}
function pixel(page, x, y) {
  const start = (y * width + x) * 3;
  return [...page.subarray(start, start + 3)];
}
async function capture(img) {
  const encoded = await img.evaluate(image => {
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const rgb = new Uint8Array(canvas.width * canvas.height * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      rgb[j] = rgba[i]; rgb[j + 1] = rgba[i + 1]; rgb[j + 2] = rgba[i + 2];
    }
    return rgb.toBase64();
  });
  const bytes = Buffer.from(encoded, 'base64');
  assert.equal(bytes.length, width * height * 3);
  return bytes;
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const folder of [sources, unsafe, 'redacted', 'safe', 'uncompromising'].map(name => path.resolve(project, name))) await mkdir(folder);
  for (const [index, name] of names.entries()) await writeFile(path.join(sources, name), raw[index]);
  const bad = {
    '01-script.svg': svg('<script>document.documentElement.setAttribute("width", "1")</script>'),
    '02-event.svg': svg('<rect width="25" height="25" onload="this.remove()"/>'),
    '03-foreign.svg': svg('<foreignObject width="100" height="100"><div xmlns="http://www.w3.org/1999/xhtml">Foreign</div></foreignObject>'),
    '04-remote.svg': svg(`<image width="25" height="25" href="${external}"/>`),
    '05-import.svg': svg(`<style>@import "${external}";</style>`),
    '06-paint.svg': svg(`<rect width="25" height="25" fill="url(${external}#paint)"/>`),
    '07-doctype.svg': `<!DOCTYPE svg SYSTEM "${external}">${svg('<g/>')}`,
    '08-missing.svg': svg('<use href="#missing"/>'),
    '09-recursion.svg': svg('<g id="cycle"><use href="#cycle"/></g>'),
    '10-animation.svg': svg('<rect width="20" height="30"><animate attributeName="y" from="0" to="25" dur="1s"/></rect>'),
    '11-base.svg': svg(`<g xml:base="${external}"><use href="#missing"/></g>`),
    '12-second-member.svgz': Buffer.concat([raw[1], gzipSync(Buffer.from('<svg/>'))]),
    '13-size.svg': svg('<g/>', 'width="40000" height="40000"'),
  };
  for (const [name, value] of Object.entries(bad)) await writeFile(path.join(unsafe, name), value);

  const source = await portal('directory', 'Static vector files', 5, 25, { folder: ['sources'] });
  const rejected = await portal('directory', 'Unsupported vector files', 5, 830, { folder: ['unsafe'] });
  const redaction = await portal('content-redaction', 'Content Redaction', 350, 25);
  const negative = await portal('content-redaction', 'Blocked vector inputs', 350, 830);
  const signal = await portal('signal-button', 'Clean SVG files', 0, 410);
  const safe = await portal('metadata-cleaner', 'Safe cleaner', 350, 345, { config: { cleanerOptionsSchemaVersion: 2, mode: 'safe' } });
  const strict = await portal('metadata-cleaner', 'Uncompromising cleaner', 350, 580, { config: { cleanerOptionsSchemaVersion: 2, mode: 'uncompromising' } });
  for (const target of [redaction, safe, strict]) await wire(source, 'files', target, 'files');
  await wire(rejected, 'files', negative, 'files');
  await wire(signal, 'signal', safe, 'trigger');
  await wire(signal, 'signal', strict, 'trigger');
  await saver(redaction, 'Redacted release', 'redacted', 25);
  await saver(safe, 'Safe release', 'safe', 345);
  await saver(strict, 'Uncompromising release', 'uncompromising', 580);

  const { files } = await request({ kind: 'redactionInputs', targetId: redaction });
  assert.deepEqual(files.map(file => [file.format, file.supported, file.paginated]), [['svg', true, true], ['svgz', true, true]]);
  for (const [index, file] of files.entries()) {
    const destination = path.join(run, `prepared-${index}.svg`);
    const staged = await request({ kind: 'stageRedactionDocument', targetId: redaction, sourceVersion: file.sourceVersion, destination });
    const bytes = await readFile(destination);
    assert.deepEqual(staged.svgViewport, { width, height });
    assert.equal(staged.stagedSha256, digest(bytes));
    assert.equal(staged.sha256, digest(raw[index]));
    assert(bytes.includes('Forge QA') && !bytes.includes(marker));
  }
  const { files: rejectedInputs } = await request({ kind: 'redactionInputs', targetId: negative });
  assert.equal(rejectedInputs.length, Object.keys(bad).length);
  const rejections = [];
  for (const file of rejectedInputs) {
    const reply = await core.request({ kind: 'stageRedactionDocument', targetId: negative,
      sourceVersion: file.sourceVersion, destination: path.join(run, 'must-not-stage.svg') });
    rejections.push(reply.error?.code);
  }
  assert.deepEqual(rejections.sort(), ['LIMIT_EXCEEDED', ...Array(12).fill('SVG_RENDER_UNSUPPORTED')]);
  assert(!(await readdir(run)).includes('must-not-stage.svg'));
  core.close();
  console.log('SVG and SVGZ staging and all negative profile cases passed.');

  app = await _electron.launch({ executablePath: electron, args: [root], env: { ...process.env,
    FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') } });
  const page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(win => { win.show(); win.webContents.setBackgroundThrottling(false); });
  await window.dispose();
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await page.getByRole('article', { name: 'Clean SVG files', exact: true }).getByRole('button', { name: 'Send signal' }).click();
  const outputNames = ['file-0001.png', 'file-0002.png'];
  const released = folder => path.join(project, folder, 'publication');
  for (const profile of ['safe', 'uncompromising']) {
    await expect.poll(() => readdir(released(profile)).catch(() => []), { timeout: 45_000 }).toEqual(outputNames);
  }
  await page.getByRole('article', { name: 'Content Redaction', exact: true }).dblclick();
  const editor = page.getByRole('region', { name: 'Content Redaction review' });
  const canvas = editor.getByTestId('redaction-canvas');
  const runRedaction = editor.getByRole('button', { name: 'Run verified redaction' });
  await expect(runRedaction).toBeDisabled();
  const original = [];
  const approved = [];
  for (const [index] of names.entries()) {
    await editor.getByRole('button', { name: new RegExp(`^Source ${index + 1} ·`) }).click();
    const image = canvas.getByRole('img', { name: 'Canonical source preview' });
    await expect(image).toBeVisible();
    const pixels = await capture(image);
    assert.deepEqual(pixel(pixels, 12, 14), [32, 96, 128], 'CSS class');
    assert.deepEqual(pixel(pixels, 48, 34), [223, 64, 40], 'local use');
    assert.deepEqual(pixel(pixels, 125, 18), [230, 190, 36], 'embedded RGB png');
    assert.deepEqual(pixel(pixels, 158, 92), [255, 255, 255], 'opaque canvas');
    assert(pixel(pixels, 87, 13)[1] > 170, 'CSS local gradient');
    original.push(pixels);
    if (index === 0) {
      const box = await canvas.boundingBox();
      assert(box);
      await page.mouse.move(box.x + box.width * 0.19, box.y + box.height * 0.18);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.59, { steps: 6 });
      await page.mouse.up();
      await expect(editor.getByRole('heading', { name: '1 mask' })).toBeVisible();
    }
    await editor.getByRole('button', { name: 'Preview final' }).click();
    const approve = editor.getByRole('button', { name: 'Approve final preview' });
    await expect(approve).toBeEnabled();
    const final = await capture(canvas.getByRole('img', { name: 'Final redaction preview' }));
    if (index === 0) {
      assert.deepEqual(pixel(final, 48, 34), [0, 0, 0]);
      assert.deepEqual(pixel(final, 125, 18), [230, 190, 36]);
    } else assert.deepEqual(final, pixels);
    approved.push(final);
    await approve.click();
    await expect(editor.getByRole('button', { name: 'Page 1 Approved' })).toBeVisible();
    if (index === 0) await expect(runRedaction).toBeDisabled();
  }
  assert.deepEqual(original[1], original[0]);
  await expect(runRedaction).toBeEnabled();
  await runRedaction.click();
  await expect.poll(() => readdir(released('redacted')).catch(() => []), { timeout: 45_000 }).toEqual(outputNames);
  for (const [index, name] of outputNames.entries()) {
    for (const profile of ['safe', 'uncompromising']) verify(await readFile(path.join(released(profile), name)), original[index]);
    verify(await readFile(path.join(released('redacted'), name)), approved[index]);
    assert.deepEqual(await readFile(path.join(sources, names[index])), raw[index]);
  }
  assert.equal(requests, 0);
  console.log(JSON.stringify({ outcome: 'PASS', run, formats: ['SVG', 'SVGZ'], verifiedPngFiles: 6,
    blockedInputs: rejections.length, externalRequests: requests, exactRgb: true, originalsIntact: true, maskedSource: 'SVG' }));
} finally {
  core.close();
  await app?.close();
  await new Promise(resolve => server.close(resolve));
}
