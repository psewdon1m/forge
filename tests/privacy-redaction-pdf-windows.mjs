import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand, zoomDocument } from './chrome-command.mjs';
import { pdfAuthorRevision } from './document-fixtures.mjs';

const root = path.resolve(import.meta.dirname, '..');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-redaction-pdf-'));
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const title = 'PDF Redaction Qualification';
const project = path.join(run, title);
const source = path.join(project, 'sources', 'private-document.pdf');
const publication = path.join(project, 'released', 'publication');
const output = path.join(publication, 'file-0001.pdf');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
let core = new CoreClient(executable);
let app;
let revision;

async function fixture(rotation = 90) {
  const document = await PDFDocument.create({ updateMetadata: false });
  document.setAuthor('PRIVATE_PREVIOUS_AUTHOR');
  await document.attach(Buffer.from('PRIVATE_ATTACHMENT_PAYLOAD'), 'private-attachment.txt');
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let index = 1; index <= 3; index++) {
    const page = document.addPage(index === 2 ? [144, 108] : [108, 72]);
    if (index === 2) {
      page.setCropBox(9, 12, 108, 72);
      page.setRotation(degrees(rotation));
    }
    page.drawRectangle({ x: index === 2 ? 42 : 21, y: 23, width: index === 2 ? 34 : 52, height: 25, color: rgb(0.89, 0.75, 0.12) });
    page.drawText(index === 1 ? 'MASK SECRET' : index === 2 ? 'SECOND SECRET' : 'Visible page 3',
      { x: index === 2 ? 43 : 20, y: 34, size: index === 2 ? 4 : 8, font });
    if (index === 1) {
      const text = 'LEGACY OVERLAY SECRET';
      page.drawText(text, { x: 22, y: 46, size: 4, font });
      page.drawRectangle({ x: 20, y: 44, width: font.widthOfTextAtSize(text, 4) + 4, height: 8, color: rgb(0, 0, 0) });
    }
    page.drawRectangle({ x: index === 2 ? 11 : 3, y: index === 2 ? 15 : 3, width: 6, height: 6, color: rgb(0.17, 0.67, 0.45) });
  }
  const bytes = Buffer.from(await document.save({ useObjectStreams: false }));
  return pdfAuthorRevision(bytes, 'PRIVATE_CURRENT_AUTHOR');
}

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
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
async function connect(node, outputPort, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: node, portId: outputPort }, target: { nodeId: target, portId: input } });
}
function runTool(variable, name, args, options = {}) {
  const result = spawnSync(process.env[variable] ?? name, args, { windowsHide: true, timeout: 20_000, ...options });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}
async function capture(image) {
  return image.evaluate(img => {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const input = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const pixels = [];
    for (let index = 0; index < input.length; index += 4) pixels.push(input[index], input[index + 1], input[index + 2]);
    return { width: canvas.width, height: canvas.height, pixels };
  });
}

async function stagePdfRenderer() {
  const directory = path.join(run, 'renderer');
  await cp(process.env.FORGE_DEV_RENDERER_DIR ?? path.join(root, 'dist'), directory, { recursive: true });
  const entry = await readFile(path.join(directory, 'workflow-pdf.html'), 'utf8');
  const asset = entry.match(/<script type="module" crossorigin src="\.\/assets\/(workflow-pdf-[a-z0-9_-]+\.js)">/iu)?.[1];
  assert(asset, 'The PDF renderer entry must identify a bundled module');
  const file = path.join(directory, 'assets', asset);
  const original = await readFile(file, 'utf8');
  const density = /Math\.min\(200\s*\/\s*72,\s*4096\s*\//gu;
  assert.equal([...original.matchAll(density)].length, 1, 'Change only the PDF viewport density');
  return { directory, file, original, highDensity: original.replace(density, 'Math.min(300/72,4096/') };
}

try {
  const renderer = await stagePdfRenderer();
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const directory of ['sources', 'released', 'rejected']) await mkdir(path.join(project, directory));
  const original = await fixture();
  await writeFile(source, original);
  const input = await portal('directory', 'PDF source', 0, 0, { folder: ['sources'] });
  const node = await portal('content-redaction', 'Content Redaction', 360, 0);
  const saver = await portal('saver', 'Verified Saver', 680, 0, { config: { folder: 'released', requireVerification: true,
    policyId: 'privacy.strict-raster.v1', policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' } });
  const report = await portal('dataset', 'Public Redaction Data', 360, 260);
  await connect(input, 'files', node, 'files');
  await connect(node, 'files', saver, 'files');
  await connect(node, 'signal', saver, 'trigger');
  await connect(node, 'data', report, 'data');
  const initial = await request({ kind: 'redactionInputs', targetId: node });
  const { sourceVersion } = initial.files[0];
  assert.equal(initial.files[0].supported, true);
  core.close();
  app = await _electron.launch({ executablePath: electron, args: [root], env: { ...process.env,
    FORGE_DEV_RENDERER_DIR: renderer.directory, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') } });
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
  await page.getByRole('article', { name: 'Content Redaction', exact: true }).dblclick();
  const panel = page.getByRole('region', { name: 'Content Redaction review' });
  const canvas = panel.getByTestId('redaction-canvas');
  const finalImg = canvas.getByRole('img', { name: 'Final redaction preview' });
  const originalImg = canvas.getByRole('img', { name: 'Canonical source preview' });
  const runButton = panel.getByRole('button', { name: 'Render', exact: true });
  const firstPage = panel.getByRole('button', { name: /^Page 1(?:$| ·)/ });
  await expect(firstPage).toBeVisible({ timeout: 15_000 });
  const pdfView = panel.getByLabel('PDF view', { exact: true });
  await expect(originalImg).toBeVisible();
  await expect(runButton).toBeEnabled();
  await zoomDocument(page, pdfView, -120);
  await expect(panel.getByLabel('PDF zoom level')).not.toHaveText('100%');
  await pdfView.focus();
  await expect(pdfView).toHaveCSS('outline-style', 'none');
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await expect(panel.getByLabel('PDF zoom level')).toHaveText('100%');
  const pageNavigation = panel.getByRole('group', { name: 'Page navigation' });
  await expect(pageNavigation).toContainText('1 / 3');
  await pageNavigation.getByRole('button', { name: 'Next page' }).click();
  await expect(pageNavigation).toContainText('2 / 3');
  await pageNavigation.getByRole('button', { name: 'Previous page' }).click();
  async function approvePage(number) {
    await panel.getByRole('button', { name: new RegExp(`^Page ${number}(?:$| ·)`) }).click();
    await expect.poll(() => originalImg.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    const before = await capture(originalImg);
    if (number !== 3) {
      const blackBox = panel.getByRole('button', { name: 'Black box' });
      if (await blackBox.getAttribute('aria-pressed') === 'false') await blackBox.click();
      await expect(canvas).toHaveClass(/editable/);
      const bounds = await canvas.boundingBox();
      await page.mouse.move(bounds.x + bounds.width * 0.82, bounds.y + bounds.height * 0.68);
      await page.mouse.down();
      await page.mouse.move(bounds.x + bounds.width * 0.10, bounds.y + bounds.height * 0.26, { steps: 8 });
      await expect(canvas.locator('.redaction-region')).toBeVisible();
      await page.mouse.up();
      await expect(panel.getByRole('heading', { name: '1 mask' })).toBeVisible();
    }
    await panel.getByRole('button', { name: 'Preview final' }).click();
    await expect(finalImg).toBeVisible({ timeout: 15_000 });
    const final = await capture(finalImg);
    const pixel = (image, x, y) => image.pixels.slice((Math.floor(image.height * y) * image.width + Math.floor(image.width * x)) * 3,
      (Math.floor(image.height * y) * image.width + Math.floor(image.width * x)) * 3 + 3);
    if (number !== 3) {
      assert.notDeepEqual(pixel(before, 0.45, 0.51), [0, 0, 0]);
      assert.deepEqual(pixel(final, 0.45, 0.51), [0, 0, 0]);
      assert.deepEqual(pixel(final, 0.05, 0.95), pixel(before, 0.05, 0.95));
    } else assert.deepEqual(final, before);
    const [widthMpt, heightMpt] = number === 2 ? [72_000, 108_000] : [108_000, 72_000];
    const legacy = await page.evaluate(async ({ targetId, sourceVersion, page }) => {
      const api = window.forge.project;
      const { space: { projectId } } = (await api.view()).value;
      const input = { projectId, targetId, sourceVersion, page };
      const original = await api.redactionPreview({ ...input, regions: [] });
      const { regions } = original.value.draft;
      const final = await api.redactionPreview({ ...input, regions });
      return api.redactionApprove({ ...input, regions, approvalToken: final.value.approvalToken });
    }, { targetId: node, sourceVersion, page: number });
    assert(legacy.ok, JSON.stringify(legacy.error));
    return { width: final.width, height: final.height, widthMpt, heightMpt, pixelSha256: sha(Buffer.from(final.pixels)) };
  }
  let expected = [];
  for (const number of [1, 2, 3]) expected.push(await approvePage(number));
  const reviewInput = await page.evaluate(async ({ targetId, sourceVersion }) => {
    const { value: { space: { projectId } } } = await window.forge.project.view();
    return { projectId, targetId, sourceVersion, page: 1, regions: [] };
  }, { targetId: node, sourceVersion });
  const review = () => page.evaluate(input => window.forge.project.redactionPreview({ ...input, operationId: crypto.randomUUID() }), reviewInput);
  const formerPreview = await review();
  assert(formerPreview.ok, JSON.stringify(formerPreview.error));
  assert.equal(formerPreview.value.approvalOutdated, false);
  assert.deepEqual(await readdir(path.join(project, 'released')), []);
  await runButton.click();
  await expect.poll(() => readdir(publication).catch(() => []), { timeout: 30_000 }).toEqual(['file-0001.pdf']);
  await expect(runButton).toBeEnabled();
  const firstOutput = await readFile(output);
  await rename(publication, path.join(run, 'before-density-change'));

  await writeFile(renderer.file, renderer.highDensity);
  await runButton.click();
  await expect(panel.getByRole('alert').filter({ hasText: 'The source, preview or masks changed' }))
    .toBeVisible({ timeout: 20_000 });
  assert.deepEqual(await readdir(path.join(project, 'released')), []);
  const { width: oldWidth, height: oldHeight } = expected[0];
  const newWidth = Math.ceil(108 * (300 / 72));
  const newHeight = Math.ceil(72 * (300 / 72));
  assert.deepEqual([oldWidth, oldHeight], [300, 200]);
  assert.deepEqual(await readFile(source), original);

  const currentProject = await page.evaluate(async ({ targetId, saverId }) => {
    const api = window.forge.project;
    const { value: { space: { projectId } } } = await api.view();
    const inputs = await api.redactionInputs({ projectId, targetId });
    const republish = await api.runWorkflow({ projectId, nodeId: saverId });
    return { inputs, republish };
  }, { targetId: node, saverId: saver });
  assert(currentProject.inputs.ok, JSON.stringify(currentProject.inputs.error));
  assert.equal(currentProject.republish.value?.failed, 1, JSON.stringify(currentProject.republish.error));
  assert.deepEqual(await readdir(path.join(project, 'released')), []);
  await firstPage.click();
  await expect.poll(() => originalImg.evaluate(img => img.naturalWidth)).toBe(newWidth);
  const currentGeometry = await capture(originalImg);
  assert.deepEqual([currentGeometry.width, currentGeometry.height], [newWidth, newHeight]);

  await writeFile(renderer.file, renderer.original);
  const restored = await review();
  assert(restored.ok, JSON.stringify(restored.error));
  assert.equal(restored.value.approvalOutdated, true);
  assert.equal(restored.value.width, oldWidth);
  assert.notEqual(restored.value.approvalToken, formerPreview.value.approvalToken);
  const replay = await page.evaluate(input => window.forge.project.redactionApprove(input), {
    ...reviewInput, approvalToken: formerPreview.value.approvalToken,
  });
  assert.equal(replay.error?.code, 'RENDER_MISMATCH');
  await writeFile(renderer.file, renderer.highDensity);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('article', { name: 'Content Redaction', exact: true }).dblclick();

  expected = [];
  for (const number of [1, 2, 3]) expected.push(await approvePage(number));
  await expect(runButton).toBeEnabled();
  await runButton.click();
  await expect.poll(async () => readFile(output).then(bytes => bytes.length, () => 0), { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(runButton).toBeEnabled();
  const released = await readFile(output);
  assert.notEqual(sha(released), sha(firstOutput));
  assert.deepEqual(await readdir(publication), ['file-0001.pdf']);
  assert.deepEqual(await readFile(source), original);
  assert.equal((await PDFDocument.load(released, { updateMetadata: false })).getPageCount(), 3);
  for (const canary of ['PRIVATE_', 'private-attachment', '/EmbeddedFiles', '/Prev', '/Annots', '/Font', '/Info']) assert(!released.includes(canary), canary);
  const plan = Buffer.from(JSON.stringify(expected));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(plan.length);
  const verified = JSON.parse(runTool('FORGE_DEV_CORE_EXECUTABLE', executable, ['--verify-privacy-pdf'], {
    input: Buffer.concat([length, plan, released]), encoding: 'utf8',
  }));
  assert.deepEqual(verified.pages, expected);
  assert.equal(verified.sha256, sha(released));
  const extract = filename => runTool('FORGE_TEST_PDF_PYTHON', 'python', ['-c',
    'import pdfplumber, sys\nwith pdfplumber.open(sys.argv[1]) as doc:\n print("\\n".join(page.extract_text() or "" for page in doc.pages))', filename],
  { encoding: 'utf8' }).trim();
  const sourceText = extract(source);
  assert(sourceText.includes('MASK SECRET') && sourceText.includes('LEGACY OVERLAY SECRET'));
  assert.equal(extract(output), '');
  runTool('FORGE_TEST_PDFTOPPM', 'pdftoppm', ['-r', '144', '-png', output, path.join(run, 'published-page')]);
  const table = await page.evaluate(async nodeId => {
    const api = window.forge.project;
    const { value: view } = await api.view();
    return api.datasetWorkbook({ projectId: view.space.projectId, nodeId });
  }, report);
  assert(table.ok);
  assert(JSON.stringify(table).includes('Passed'));
  for (const canary of ['previewSha256', sourceVersion, expected[0].pixelSha256, 'private-document.pdf']) assert(!JSON.stringify(table).includes(canary));
  await app.close();
  app = undefined;

  core = new CoreClient(executable);
  await request({ kind: 'open', directory: project });
  const persisted = (await request({ kind: 'redactionInputs', targetId: node })).files[0];
  assert.deepEqual(persisted.reviewedPages, [1, 2, 3]);
  const candidatePlan = path.join(run, 'candidate-page-tree.json');
  const candidate = { sha256: sha(original), destination: output, plan: candidatePlan };
  const redraw = () => core.request({ kind: 'runRedaction', targetId: node, operationId: randomUUID(), pdfs: { [sourceVersion]: candidate } });
  await writeFile(candidatePlan, JSON.stringify(expected.map((item, index) => index === 1 ? { ...item, pixelSha256: '0'.repeat(64) } : item)));
  assert.equal((await redraw()).error?.code, 'RENDER_MISMATCH');
  await writeFile(candidatePlan, JSON.stringify(expected));
  assert.equal((await redraw()).value?.count, 1);
  const staged = path.join(run, 'source-snapshot.pdf');
  assert.deepEqual(await request({ kind: 'stageRedactionDocument', targetId: node, sourceVersion, destination: staged }),
    { format: 'pdf', sha256: sha(original), expectedPages: 3 });
  await writeFile(source, await fixture(0));
  const changedReview = await core.request({ kind: 'reviewRedactionPdf', targetId: node, sourceVersion, regions: [],
    render: { page: 2, pageCount: 3, sourceSha256: sha(original), previewSha256: sha(original), pixels: expected[1] } });
  assert.equal(changedReview.error?.code, 'REDACTION_PLAN_OUTDATED');
  const stale = await core.request({ kind: 'publishVerifiedExport', targetId: saver,
    operationId: randomUUID(), baseRevision: revision, destination: path.join(project, 'rejected') });
  assert.equal(stale.error?.code, 'RELEASE_GATE_REJECTED');
  assert.deepEqual(await readdir(path.join(project, 'rejected')), []);
  console.log(JSON.stringify({ outcome: 'PASS', run, reviewedPages: 3, maskedPages: 2, exactPreviewPixels: true, textExtraction: 'empty',
    attachmentAndPreviousRevision: 'absent', mismatchedRerender: 'rejected', changedSourceGeometry: 'rejected', changedAfterStaging: 'rejected',
    changedDpiSameSource: { from: [oldWidth, oldHeight], to: [currentGeometry.width, currentGeometry.height], sourceSha256: sha(original),
      stalePublicationRejectedBeforeOpeningPreview: true, formerDensityDoesNotRestoreApproval: true, oldTokenRejected: true, publishedAfterReapproval: true } }));
} finally {
  core.close();
  await app?.close();
}
