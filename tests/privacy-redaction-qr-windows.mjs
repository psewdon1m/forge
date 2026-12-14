import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';
import { chromeCommand } from './chrome-command.mjs';

// Synthetic version-1 QR for the UTF-8 string QR-PRIVATE-819.
const matrix = `111111101000101111111
100000100101001000001
101110101110101011101
101110100101001011101
101110100010101011101
100000101100001000001
111111101010101111111
000000000001000000000
101000110011100100101
011010001100010011110
010000110110000001000
010000010100101110101
000011101110010010110
000000001001000011100
111111101101111110101
100000100111011100011
101110100111101000001
101110100010001011000
101110101100011001111
100000100000100111001
111111101010011101011`.split('\n');

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-qr-'));
const title = 'Private QR review qualification';
const project = path.join(run, title);
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe')
  : process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const core = new CoreClient(executable);
const checksum = bytes => createHash('sha256').update(bytes).digest('hex');
let app;
let revision;

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } })).revision;
}
async function portal(kind, label, x, payload = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x, y: 0 }, content: {
    kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
async function connect(source, out, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: source, portId: out }, target: { nodeId: target, portId: input } });
}

function details(a) {
  const { x0, y0, x1, y1 } = a;
  return { x0: Math.floor((3 * x0 + x1) / 4), x1: Math.ceil((x0 + x1) / 2),
    y0: Math.floor((3 * y0 + y1) / 4), y1: Math.ceil((y0 + y1) / 2) };
}

function verifyWorker(args, bytes) {
  const result = spawnSync(nativeToolPath(executable), args, { input: bytes, encoding: 'utf8', windowsHide: true, timeout: 15_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

try {
  await request({ kind: 'createIn', parent: run, title });
  const space = await request({ kind: 'view' });
  revision = space.revision;
  const projectId = space.space.projectId;
  const sources = path.join(project, 'sources');
  const destination = path.join(project, 'released');
  await Promise.all([mkdir(sources), mkdir(destination)]);
  const source = await portal('directory', 'QR fixtures', 0, { folder: ['sources'] });
  const targetId = await portal('content-redaction', 'Content Redaction', 340);
  const saver = await portal('saver', 'Verified Saver', 680, { config: { folder: 'released', requireVerification: true,
    policyId: 'privacy.strict-raster.v1', policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' } });
  await connect(source, 'files', targetId, 'files');
  await connect(targetId, 'files', saver, 'files');
  await connect(targetId, 'signal', saver, 'trigger');
  core.close();

  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    } });
  const page = await app.firstWindow();
  const main = await app.browserWindow(page);
  await main.evaluate(window => { window.show(); window.webContents.setBackgroundThrottling(false); });
  await main.dispose();
  const png = Buffer.from(await page.evaluate(rows => {
    const canvas = document.createElement('canvas');
    canvas.width = 510;
    canvas.height = 248;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#006080';
    ctx.fillRect(0, 0, 24, 24);
    for (const [origin, inverted] of [[61, false], [315, true]]) {
      ctx.fillStyle = inverted ? 'black' : 'white';
      ctx.fillRect(origin - 30, 46, 186, 186);
      ctx.fillStyle = inverted ? 'white' : 'black';
      rows.forEach((row, y) => [...row].forEach((dark, x) => {
        if (dark === '1') ctx.fillRect(origin + x * 6, 76 + y * 6, 6, 6);
      }));
    }
    return canvas.toDataURL('image/png').split(',')[1];
  }, matrix), 'base64');
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const sheet = pdf.addPage([240, 200]);
  const ink = rgb(0, 0, 0);
  for (const [y, row] of matrix.entries()) for (const [x, dark] of [...row].entries()) {
    if (dark === '1') sheet.drawRectangle({ x: 89 + 4 * x, y: 57 + 4 * (20 - y), width: 4, height: 4, color: ink });
  }
  sheet.drawRectangle({ x: 0, y: 186, width: 15, height: 14, color: rgb(0, 0.38, 0.5) });
  const originals = { '01-codes.png': png, '02-codes.pdf': Buffer.from(await pdf.save()) };
  for (const [name, bytes] of Object.entries(originals)) await writeFile(path.join(sources, name), bytes);
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await page.getByRole('article', { name: 'Content Redaction', exact: true }).dblclick();

  const invoke = (method, input) => page.evaluate(([name, args]) => window.forge.project[name](args), [method, input]);
  const reply = await invoke('redactionInputs', { projectId, targetId });
  assert(reply.ok, JSON.stringify(reply.error));
  const editor = page.getByRole('region', { name: 'Content Redaction review' });
  const canvas = editor.getByTestId('redaction-canvas');
  const start = editor.getByRole('button', { name: 'Render', exact: true });
  const proofs = new Map();

  for (const format of ['png', 'pdf']) {
    const file = reply.value.files.find(item => item.format === format);
    assert(file);
    const selection = { projectId, targetId, sourceVersion: file.sourceVersion, ...(format === 'pdf' ? { page: 1 } : {}) };
    await editor.getByRole('button', { name: new RegExp(`\\b${format.toUpperCase()}\\b`) }).click();
    const suggestions = editor.getByRole('button', { name: /^Mask full QR code /u });
    await expect(suggestions).toHaveCount(format === 'png' ? 2 : 1, { timeout: 30_000 });
    const initial = await invoke('redactionPreview', { ...selection, regions: [] });
    assert(initial.ok, JSON.stringify(initial.error));
    const scan = initial.value.qrReview;
    assert.equal(scan.blocking, false);
    assert(!JSON.stringify(scan).includes('QR-PRIVATE-819'));
    const masks = scan.findings.map(finding => finding.mask);
    if (format === 'png') {
      const first = masks[0];
      assert(first.x0 <= 61 - 24 && first.x1 >= 61 + 126 + 24 && first.y0 <= 76 - 24 && first.y1 >= 76 + 126 + 24);
      const repeat = await invoke('redactionPreview', { ...selection, regions: [first] });
      assert.deepEqual(repeat.value.qrReview.findings.map(item => item.requiresFullMask), [false, true]);
      const noQuietZone = { x0: 61, y0: 76, x1: 187, y1: 202 };
      const near = await invoke('redactionPreview', { ...selection, regions: [noQuietZone, masks[1]] });
      assert.equal(near.value.qrReview.blocking, true);
    }
    const region = details(masks[0]);
    const partial = await invoke('redactionPreview', { ...selection, regions: [region] });
    assert(partial.ok, JSON.stringify(partial.error));
    assert.equal(partial.value.qrReview.blocking, true);
    const blocked = await invoke('redactionApprove', { ...selection, regions: [region], approvalToken: partial.value.approvalToken });
    assert.equal(blocked.error?.code, 'REDACTION_QR_INCOMPLETE');

    await editor.getByRole('button', { name: 'Black box' }).click();
    const box = await canvas.boundingBox();
    assert(box);
    const { width, height } = initial.value;
    await page.mouse.move(box.x + region.x0 * box.width / width, box.y + region.y0 * box.height / height);
    await page.mouse.down();
    await page.mouse.move(box.x + region.x1 * box.width / width, box.y + region.y1 * box.height / height, { steps: 4 });
    await expect(canvas.locator('.redaction-region')).toBeVisible();
    await page.mouse.up();
    const preview = editor.getByRole('button', { name: 'Preview final' });
    await preview.click();
    await expect(editor.getByRole('alert')).toContainText('quiet zone');
    const refused = await invoke('runWorkflow', { projectId, nodeId: targetId });
    assert.equal(refused.value?.failed, 1);
    await editor.getByRole('button', { name: 'Black box' }).click();
    for (const suggestion of await suggestions.all()) await suggestion.click();
    await preview.click();
    await expect(editor.getByRole('img', { name: 'Final redaction preview' })).toBeVisible({ timeout: 30_000 });
    const proof = await editor.getByRole('img', { name: 'Final redaction preview' }).evaluate((img, masks) => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const rgb = new Uint8Array(canvas.width * canvas.height * 3);
      for (let index = 0; index < rgb.length / 3; index++) rgb.set(data.subarray(index * 4, index * 4 + 3), index * 3);
      const black = masks.every(({ x0, y0, x1, y1 }) => {
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
          const i = (y * canvas.width + x) * 3;
          if (rgb[i] || rgb[i + 1] || rgb[i + 2]) return false;
        }
        return true;
      });
      return { rgb: rgb.toBase64(), black, retained: rgb[1] > 0 || rgb[2] > 0 };
    }, masks);
    assert(proof.black && proof.retained);
    proofs.set(format, { width, height, pixelSha256: checksum(Buffer.from(proof.rgb, 'base64')) });
    const current = await invoke('redactionPreview', { ...selection, regions: [] });
    const regions = current.value.draft.regions;
    const final = await invoke('redactionPreview', { ...selection, regions });
    const legacy = await invoke('redactionApprove', { ...selection, regions, approvalToken: final.value.approvalToken });
    assert(legacy.ok, JSON.stringify(legacy.error));
  }
  await start.click();
  const publication = path.join(destination, 'publication');
  let files;
  await expect.poll(async () => (files = await readdir(publication).catch(() => [])).length, { timeout: 45_000 }).toBe(2);
  for (const name of files) {
    const format = path.extname(name).slice(1);
    const bytes = await readFile(path.join(publication, name));
    const proof = proofs.get(format);
    assert(proof);
    if (format === 'png') {
      const verified = verifyWorker(['--verify-privacy-png', String(proof.width), String(proof.height), proof.pixelSha256], bytes);
      assert.equal(verified.bytes, bytes.length);
    } else {
      const plan = [{ ...proof, widthMpt: 240000, heightMpt: 200000 }];
      const record = Buffer.from(JSON.stringify(plan));
      const length = Buffer.alloc(4);
      length.writeUInt32BE(record.length);
      const verified = verifyWorker(['--verify-privacy-pdf'], Buffer.concat([length, record, bytes]));
      assert.deepEqual(verified.pages, plan);
      assert.equal(verified.sha256, checksum(bytes));
    }
    assert(!bytes.includes(Buffer.from('QR-PRIVATE-819')));
  }
  for (const [name, bytes] of Object.entries(originals)) assert.deepEqual(await readFile(path.join(sources, name)), bytes);
  await app.close();
  app = undefined;
  const db = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'));
  try {
    for (const table of ['privacy_redaction_plans', 'privacy_redaction_pdf_pages']) {
      const row = db.prepare(`SELECT plan FROM ${table} WHERE target_id = ?`).get(targetId);
      const legacy = JSON.parse(Buffer.from(row.plan));
      legacy.schemaVersion = 1;
      delete legacy.originalPixelSha256;
      const changed = db.prepare(`UPDATE ${table} SET plan = ? WHERE target_id = ?`).run(Buffer.from(JSON.stringify(legacy)), targetId);
      assert.equal(changed.changes, 1);
    }
  } finally { db.close(); }
  const reopened = new CoreClient(executable);
  try {
    assert((await reopened.request({ kind: 'open', directory: project })).ok);
    const inputs = await reopened.request({ kind: 'redactionInputs', targetId });
    assert(inputs.ok);
    const pngInput = inputs.value.files.find(file => file.format === 'png');
    const pdfInput = inputs.value.files.find(file => file.format === 'pdf');
    assert.equal(pngInput.regions, null);
    assert(!pdfInput.reviewedPages?.length);
    const old = await reopened.request({ kind: 'redactionPreview', targetId, sourceVersion: pngInput.sourceVersion, regions: [] });
    assert(old.ok && old.value.approvalOutdated && old.value.approvedRegions.length === 3);
    const oldRun = await reopened.request({ kind: 'runRedaction', targetId, operationId: randomUUID() });
    assert.equal(oldRun.ok, false);
  } finally { reopened.close(); }
  console.log(JSON.stringify({ outcome: 'PASS', run, installed: Boolean(slot), published: files, candidates: 3, invertedQr: true, partialQrBlocked: true,
    quietZoneRequired: true, matchingCodesRequired: true, exactOutput: true, originalsUnchanged: true, legacyApprovalExpired: true }));
} catch (error) {
  console.error('Private QR evidence: ' + run);
  throw error;
} finally {
  core.close();
  if (app) await app.close();
}
