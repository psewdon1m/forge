import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe')
  : process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const fixtureRoot = process.env.FORGE_METADATA_TEST_FIXTURES
  ?? path.join(root, '.local', 'qualification', 'file-intelligence-stage3');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-mask-suggestions-'));
const title = 'Private mask search';
const project = path.join(run, title);
const sources = path.join(project, 'sources');
const publication = path.join(project, 'released', 'publication');
const visible = 'EMPLOYEE IDENTIFIER 20947';
const hidden = 'ALTERNATE TEXT MARKER 79583';
const core = new CoreClient(executable);
let application, revision;

async function command(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function change(change) {
  revision = (await command({ kind: 'apply', request: { change, operationId: randomUUID(), baseRevision: revision } })).revision;
}
async function node(kind, label, x, payload = {}) {
  const id = randomUUID();
  await change({ kind: 'add', node: { id, label, position: { x, y: 0 }, content: {
    kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
const connect = (source, output, target, input) => change({ kind: 'connect', id: randomUUID(),
  source: { nodeId: source, portId: output }, target: { nodeId: target, portId: input } });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function portraitForRedaction(png) {
  assert.equal(png.toString('ascii', 12, 16), 'IHDR');
  assert.equal(png[25], 2, 'The portrait fixture is RGB');
  const chunks = [png.subarray(0, 8)];
  for (let offset = 8; offset < png.length;) {
    const end = offset + 12 + png.readUInt32BE(offset);
    assert(end <= png.length);
    if (['IHDR', 'IDAT', 'IEND'].includes(png.toString('ascii', offset + 4, offset + 8))) chunks.push(png.subarray(offset, end));
    offset = end;
  }
  return Buffer.concat(chunks);
}
function verify(args, input) {
  const result = spawnSync(nativeToolPath(executable), args, { input, encoding: 'utf8', windowsHide: true, timeout: 15_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
async function capture(image) {
  const result = await image.evaluate(img => {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(img, 0, 0);
    const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const rgb = new Uint8Array(canvas.width * canvas.height * 3);
    for (let i = 0; i < rgb.length / 3; i++) rgb.set(rgba.subarray(i * 4, i * 4 + 3), i * 3);
    return { width: canvas.width, height: canvas.height, rgb: rgb.toBase64() };
  });
  return { width: result.width, height: result.height, pixelSha256: sha(Buffer.from(result.rgb, 'base64')) };
}

try {
  await command({ kind: 'createIn', parent: run, title });
  const initial = await command({ kind: 'view' });
  const projectId = initial.space.projectId;
  revision = initial.revision;
  await Promise.all([mkdir(sources), mkdir(path.dirname(publication))]);
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (let number = 1; number <= 5; number++) {
    const page = pdf.addPage([360, 180]);
    page.drawText(number === 5 ? visible : `PUBLIC REPORT PAGE ${number}`, { x: 32, y: 83, size: 19, font });
    if (number === 5) page.drawText(hidden, { x: 28, y: 30, size: 19, font, opacity: 0 });
  }
  const pdfBytes = Buffer.from(await pdf.save());
  const faceBytes = portraitForRedaction(await readFile(path.join(fixtureRoot, 'astronaut.png')));
  const pdfInput = path.join(sources, '01-record.pdf');
  const photoInput = path.join(sources, '02-portrait.png');
  await Promise.all([writeFile(pdfInput, pdfBytes), writeFile(photoInput, faceBytes)]);
  const directory = await node('directory', 'Sources', 0, { folder: ['sources'] });
  const targetId = await node('content-redaction', 'Content Redaction', 340);
  const saver = await node('saver', 'Verified Saver', 680, { config: { folder: 'released', requireVerification: true,
    policyId: 'privacy.strict-raster.v1', policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' } });
  const dataset = await node('dataset', 'Public report', 1010);
  await connect(directory, 'files', targetId, 'files');
  await connect(targetId, 'files', saver, 'files');
  await connect(targetId, 'signal', saver, 'trigger');
  await connect(targetId, 'data', dataset, 'data');
  const { files } = await command({ kind: 'redactionInputs', targetId });
  core.close();

  application = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    } });
  const page = await application.firstWindow();
  const window = await application.browserWindow(page);
  await window.evaluate(window => { window.show(); window.webContents.setBackgroundThrottling(false); });
  await window.dispose();
  await application.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await page.getByRole('article', { name: 'Content Redaction', exact: true }).dblclick();
  const editor = page.getByRole('region', { name: 'Content Redaction review' });
  const canvas = editor.getByTestId('redaction-canvas');
  const panel = editor.getByRole('region', { name: 'Find mask suggestions' });
  const masks = count => expect(editor.getByRole('heading', { name: `${count} ${count === 1 ? 'mask' : 'masks'}`, exact: true })).toBeVisible();
  const runButton = editor.getByRole('button', { name: 'Run verified redaction' });
  const invoke = (method, input) => page.evaluate(([name, data]) => window.forge.project[name](data), [method, input]);
  const pdfPage = number => ({ projectId, targetId, sourceVersion: files[0].sourceVersion, page: number });
  const pick = number => editor.getByRole('button', { name: new RegExp(`^Page ${number} `) }).click();
  async function approve() {
    await editor.getByRole('button', { name: 'Preview final' }).click();
    const button = editor.getByRole('button', { name: 'Approve final preview' });
    await expect(button).toBeEnabled();
    const proof = await capture(canvas.getByRole('img', { name: 'Final redaction preview' }));
    await button.click();
    await expect(editor.getByRole('button', { name: 'Reopen approval' })).toBeVisible();
    return proof;
  }

  await pick(5);
  const search = panel.getByRole('button', { name: 'Find text', exact: true });
  await expect(search).toBeEnabled();
  await panel.getByLabel('Text or keyword').fill('IDENTIFIER');
  await search.click();
  if (process.env.FORGE_TEST_EXPECT_MISSING_OCR === '1') {
    await expect(panel.getByRole('status').filter({ hasText: 'OCR is unavailable' })).toBeVisible();
    await masks(0);
    await expect(runButton).toBeDisabled();
    console.log(JSON.stringify({ outcome: 'PASS', run, missingOcrExplicit: true, automaticApproval: false }));
  } else {
    const suggestion = panel.getByRole('button', { name: /Mask line 1.*EMPLOYEE IDENTIFIER 20947/i });
    await expect(suggestion).toBeEnabled({ timeout: 25_000 });
    await expect(panel.getByRole('alert')).toContainText('text layer differs');
    await expect(panel.getByRole('status').filter({ hasText: 'OCR coverage is incomplete' })).toBeVisible();
    await masks(0);
    await expect(runButton).toBeDisabled();
    const preview = await invoke('redactionPreview', { ...pdfPage(5), regions: [] });
    assert(preview.ok, JSON.stringify(preview.error));
    const scan = { ...pdfPage(5), binding: preview.value.draft.binding, kind: 'text', query: 'identifier' };
    const scanResult = await invoke('redactionFindMasks', { ...scan, operationId: randomUUID() });
    assert(scanResult.ok, JSON.stringify(scanResult.error));
    assert.equal(scanResult.value.alternativeText, 'different');
    assert.equal(scanResult.value.suggestions.length, 1);
    const [found] = scanResult.value.suggestions;
    assert(!JSON.stringify(scanResult.value).includes(hidden));
    const stale = await invoke('redactionFindMasks', { ...scan, binding: '0'.repeat(64), operationId: randomUUID() });
    assert.equal(stale.error?.code, 'REDACTION_DRAFT_CHANGED');
    const cancellation = await page.evaluate(async input => {
      const job = { ...input, operationId: crypto.randomUUID() };
      const pending = window.forge.project.redactionFindMasks(job);
      const canceled = await window.forge.project.redactionCancelScan(job);
      return { canceled, reply: await pending };
    }, scan);
    assert.deepEqual(cancellation.canceled, { ok: true, value: true });
    assert.equal(cancellation.reply.error?.code, 'CANCELLED');
    await canvas.scrollIntoViewIfNeeded();
    const bounds = await canvas.boundingBox();
    assert(bounds);
    const { width, height } = preview.value;
    const { x0, x1, y0, y1 } = found.region;
    await page.mouse.move(bounds.x + bounds.width * x0 / width, bounds.y + bounds.height * y0 / height);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * ((x0 + x1) / 2) / width, bounds.y + bounds.height * y1 / height, { steps: 5 });
    await page.mouse.up();
    await masks(1);
    const edgeWarning = panel.getByRole('alert').filter({ hasText: 'A mask edge crosses detected text.' });
    await expect(edgeWarning).toBeVisible();
    await editor.getByLabel('Expansion (px)').fill(String(Math.ceil((x1 - x0) / 2) + 2));
    await editor.getByRole('button', { name: 'Expand mask 1', exact: true }).click();
    await expect(edgeWarning).toHaveCount(0);
    const undo = editor.getByRole('button', { name: 'Undo mask change' });
    await undo.click();
    await expect(edgeWarning).toBeVisible();
    await undo.click();
    await masks(0);
    await suggestion.click();
    await masks(1);
    const draft = await invoke('redactionPreview', { ...pdfPage(5), regions: [] });
    assert.deepEqual(draft.value.draft.regions, [found.region]);
    const proofs = [];
    for (let number = 1; number <= 5; number++) {
      await pick(number);
      await masks(number === 5 ? 1 : 0);
      proofs.push({ ...await approve(), widthMpt: 360000, heightMpt: 180000 });
    }

    await editor.getByRole('button', { name: /^Source 2 · PNG/ }).click();
    const findFaces = panel.getByRole('button', { name: 'Find faces', exact: true });
    await expect(findFaces).toBeEnabled();
    await findFaces.click();
    const face = panel.getByRole('button', { name: 'Mask face 1', exact: true });
    const unavailable = panel.getByRole('status').filter({ hasText: 'Face detection is unavailable' });
    if (process.env.FORGE_TEST_REQUIRE_FACE === '1') await expect(face).toBeEnabled({ timeout: 25_000 });
    else await expect(face.or(unavailable)).toBeVisible({ timeout: 25_000 });
    const faceSuggested = await face.isVisible();
    await masks(0);
    if (faceSuggested) {
      await face.click();
      await masks(1);
    }
    const picture = await approve();
    await expect(runButton).toBeEnabled();
    await runButton.click();
    await expect.poll(() => readdir(publication).catch(() => []), { timeout: 45_000 }).toEqual(['file-0001.pdf', 'file-0002.png']);
    const publishedPdf = await readFile(path.join(publication, 'file-0001.pdf'));
    const publishedPng = await readFile(path.join(publication, 'file-0002.png'));
    const plan = Buffer.from(JSON.stringify(proofs));
    const header = Buffer.alloc(4);
    header.writeUInt32BE(plan.length);
    assert.deepEqual(verify(['--verify-privacy-pdf'], Buffer.concat([header, plan, publishedPdf])).pages, proofs);
    assert.equal(verify(['--verify-privacy-png', String(picture.width), String(picture.height), picture.pixelSha256], publishedPng).sha256, sha(publishedPng));
    const report = JSON.stringify((await invoke('datasetWorkbook', { projectId, nodeId: dataset })).value);
    for (const privateValue of [visible, hidden, '20947', '79583', 'IDENTIFIER', '"x0"']) assert(!report.includes(privateValue), privateValue);
    assert.deepEqual(await readFile(pdfInput), pdfBytes);
    assert.deepEqual(await readFile(photoInput), faceBytes);
    console.log(JSON.stringify({ outcome: 'PASS', run, installed: Boolean(slot), keywordMatched: true, faceSuggested,
      alternatePdfTextWarned: true, textNearMaskEdge: true, canceled: true, staleBindingRejected: true, manualMaskAndApproval: true,
      publicReportPrivate: true, exactVerifiedPdfPages: proofs.length, exactVerifiedPng: true }));
  }
} catch (error) {
  console.error('Private mask search evidence: ' + run);
  throw error;
} finally {
  core.close();
  if (application) await application.close();
}
