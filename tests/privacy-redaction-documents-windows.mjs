import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { unzipSync, zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { writeWorkflowDocx } from '../apps/desktop/workflow-docx.mjs';
import { literalDocumentMarkup } from '../apps/desktop/privacy-literal.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'privacy-document-redaction-'));
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const core = new CoreClient(executable);
const title = 'Document redaction qualification';
const project = path.join(run, title);
const word = path.join(project, 'sources', '01-private-pages.docx');
const literal = path.join(project, 'sources', '02-literal.json');
const release = path.join(project, 'released', 'publication');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
let app;
let revision;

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
async function connect(node, output, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: node, portId: output }, target: { nodeId: target, portId: input } });
}
async function raster(image) {
  return image.evaluate(img => {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(img, 0, 0);
    const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const pixels = new Uint8Array(canvas.width * canvas.height * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      pixels[j] = rgba[i]; pixels[j + 1] = rgba[i + 1]; pixels[j + 2] = rgba[i + 2];
    }
    return { width: canvas.width, height: canvas.height, bytes: pixels.toBase64() };
  });
}
function rawTool(bin, args, options = {}) {
  const result = spawnSync(bin, args, { windowsHide: true, timeout: 30_000, ...options });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}
function expectApprovedPixels(pdf, pages) {
  const plan = Buffer.from(JSON.stringify(pages));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(plan.length);
  const verified = JSON.parse(rawTool(executable, ['--verify-privacy-pdf'], { encoding: 'utf8', input: Buffer.concat([length, plan, pdf]) }));
  assert.equal(verified.sha256, sha256(pdf));
  assert.deepEqual(verified.pages, pages);
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const dir of ['sources', 'unsafe', 'released']) await mkdir(path.join(project, dir));
  const fixture = path.join(run, 'word-input');
  await mkdir(fixture);
  await writeWorkflowDocx(fixture, word, request, async add => {
    for (let number = 1; number <= 5; number++) {
      const title = number === 2 || number === 4 ? 'PRIVATE TEXT PAGE' : 'VISIBLE TEXT PAGE';
      await add(number, Buffer.from(`${title} ${number}\n\nVisible footer sample ${number}.\n`));
    }
  });
  const content = Buffer.from(JSON.stringify({ html: '<script>REMOVE_ME</script>', formula: '=SUM(2,3)',
    external: '<img src="http://example.invalid/should-not-fetch">' }, null, 2));
  const markup = literalDocumentMarkup(content);
  assert(markup.includes('&lt;script&gt;REMOVE_ME&lt;/script&gt;'));
  assert(markup.includes('=SUM(2,3)'));
  assert(!markup.includes('<img'));
  const legacyCsv = Buffer.concat([
    Buffer.from('e7e0e3eeebeee2eeea2cf4eef0ecf3ebe00af1f2f0eeeae0', 'hex'),
    Buffer.from(',"=SUM(2,3) <script>literal</script>"\n'),
  ]);
  const textSources = [
    ['JSON', literal, content],
    ['TXT', path.join(project, 'sources', '03-utf16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Сохранённый текст\r\nРусская строка.', 'utf16le')])],
    ['MD', path.join(project, 'sources', '04-literal.md'), Buffer.from('# Literal title\n[Link](https://example.invalid)\n')],
    ['CSV', path.join(project, 'sources', '05-literal.csv'), legacyCsv],
    ['TSV', path.join(project, 'sources', '06-literal.tsv'), Buffer.from('label\tformula\nraw\t=SUM(2,3)\n')],
  ];
  for (const [, filename, bytes] of textSources) await writeFile(filename, bytes);
  const originalWord = await readFile(word);
  const parts = unzipSync(originalWord);
  const rels = Buffer.from(parts['_rels/.rels']).toString('utf8');
  parts['_rels/.rels'] = Buffer.from(rels.replace('</Relationships>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate"'
    + ' Target="http&#58;//example.invalid/active-template" TargetMode="External"/></Relationships>'));
  await writeFile(path.join(project, 'unsafe', 'external-word-link.docx'), zipSync(parts));
  const directory = await portal('directory', 'Documents', 0, 0, { folder: ['sources'] });
  const unsafe = await portal('directory', 'External package', 0, 300, { folder: ['unsafe'] });
  const redaction = await portal('content-redaction', 'Content Redaction', 320, 0);
  const denied = await portal('content-redaction', 'Refuse external Word parts', 320, 300);
  const saver = await portal('saver', 'Verified Saver', 650, 0, { config: { folder: 'released', requireVerification: true,
    policyId: 'privacy.strict-raster.v1', policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' } });
  await connect(directory, 'files', redaction, 'files');
  await connect(unsafe, 'files', denied, 'files');
  await connect(redaction, 'files', saver, 'files');
  await connect(redaction, 'signal', saver, 'trigger');
  const { files: [invalid] } = await request({ kind: 'redactionInputs', targetId: denied });
  const refused = await core.request({ kind: 'stageRedactionDocument', targetId: denied, sourceVersion: invalid.sourceVersion,
    destination: path.join(run, 'must-not-stage.docx') });
  assert.equal(refused.error?.code, 'REDACTION_OFFICE_UNSUPPORTED', JSON.stringify(refused));
  assert(!(await readdir(run)).includes('must-not-stage.docx'));
  const { files: redactionInputs } = await request({ kind: 'redactionInputs', targetId: redaction });
  const stagedCsv = path.join(run, 'staged.csv');
  const csvSnapshot = await request({ kind: 'stageRedactionDocument', targetId: redaction,
    sourceVersion: redactionInputs.find(input => input.format === 'csv').sourceVersion, destination: stagedCsv });
  const stagedBytes = await readFile(stagedCsv);
  assert.equal(csvSnapshot.sha256, sha256(legacyCsv));
  assert.equal(csvSnapshot.stagedSha256, sha256(stagedBytes));
  assert.equal(stagedBytes.toString('utf8'), 'заголовок,формула\nстрока,"=SUM(2,3) <script>literal</script>"\n');
  assert(literalDocumentMarkup(stagedBytes).includes('&lt;script&gt;literal&lt;/script&gt;'));
  core.close();

  app = await _electron.launch({ executablePath: electron, args: [root], env: { ...process.env,
    FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') } });
  const page = await app.firstWindow();
  const win = await app.browserWindow(page);
  await win.evaluate(window => { window.show(); window.webContents.setBackgroundThrottling(false); });
  await win.dispose();
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await page.getByRole('article', { name: 'Content Redaction', exact: true }).dblclick();
  const editor = page.getByRole('region', { name: 'Content Redaction review' });
  const canvas = editor.getByTestId('redaction-canvas');
  const before = canvas.getByRole('img', { name: 'Canonical source preview' });
  const after = canvas.getByRole('img', { name: 'Final redaction preview' });
  const preview = editor.getByRole('button', { name: 'Preview final' });
  const approve = editor.getByRole('button', { name: 'Approve final preview' });
  const go = editor.getByRole('button', { name: 'Run verified redaction' });
  const wordPages = [];
  await editor.getByRole('button', { name: /DOCX/ }).click();
  for (let number = 1; number <= 5; number++) {
    const button = editor.getByRole('button', { name: `Page ${number} Needs review` });
    await expect(button).toBeVisible({ timeout: 25_000 });
    if (number !== 1) await button.click();
    await expect(preview).toBeEnabled({ timeout: 25_000 });
    await expect.poll(() => before.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    const original = await raster(before);
    const masked = number === 2 || number === 4;
    if (masked) {
      const box = await canvas.boundingBox();
      await page.mouse.move(box.x + box.width * 0.09, box.y + box.height * 0.078);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.143, { steps: 8 });
      await page.mouse.up();
      await expect(editor.getByRole('heading', { name: '1 mask' })).toBeVisible();
    }
    await preview.click();
    await expect(approve).toBeEnabled({ timeout: 25_000 });
    const final = await raster(after);
    if (masked) {
      const rgb = Buffer.from(final.bytes, 'base64');
      const inside = (Math.floor(final.height * 0.12) * final.width + Math.floor(final.width * 0.45)) * 3;
      assert.equal(rgb.subarray(inside, inside + 3).toString('hex'), '000000');
      assert.notEqual(final.bytes, original.bytes);
      const footer = Math.ceil(final.height * 0.15) * final.width * 3;
      assert.deepEqual(rgb.subarray(footer), Buffer.from(original.bytes, 'base64').subarray(footer));
    } else assert.equal(final.bytes, original.bytes);
    wordPages.push({ width: final.width, height: final.height, widthMpt: 612_000, heightMpt: 792_000, pixelSha256: sha256(Buffer.from(final.bytes, 'base64')) });
    await approve.click();
    await expect(editor.getByRole('button', { name: `Page ${number} Approved` })).toBeVisible({ timeout: 25_000 });
    await expect(go).toBeDisabled();
  }
  assert.deepEqual(await readdir(path.join(project, 'released')), []);
  const literalPreviews = [];
  for (const [format] of textSources) {
    await editor.getByRole('button', { name: new RegExp(`\\b${format}\\b`) }).click();
    await expect(preview).toBeEnabled({ timeout: 25_000 });
    await expect(editor.getByRole('button', { name: 'Page 1 Needs review' })).toBeVisible();
    await preview.click();
    await expect(approve).toBeEnabled({ timeout: 25_000 });
    literalPreviews.push(await raster(after));
    await approve.click();
    await expect(editor.getByRole('button', { name: 'Page 1 Approved' })).toBeVisible({ timeout: 25_000 });
  }
  await expect(go).toBeEnabled({ timeout: 25_000 });
  await go.click();
  const files = Array.from({ length: textSources.length + 1 }, (_, index) => `file-${String(index + 1).padStart(4, '0')}.pdf`);
  await expect.poll(() => readdir(release).catch(() => []), { timeout: 60_000 }).toEqual(files);
  const [wordPath, ...textPaths] = files.map(file => path.join(release, file));
  const wordPdf = await readFile(wordPath);
  assert.deepEqual(await readFile(word), originalWord);
  assert.equal((await PDFDocument.load(wordPdf, { updateMetadata: false })).getPageCount(), 5);
  expectApprovedPixels(wordPdf, wordPages);
  for (const [index, path] of textPaths.entries()) {
    const textPdf = await readFile(path);
    const pages = (await PDFDocument.load(textPdf, { updateMetadata: false })).getPages();
    assert.equal(pages.length, 1);
    const [literalPage] = pages;
    const literalPreview = literalPreviews[index];
    expectApprovedPixels(textPdf, [{ width: literalPreview.width, height: literalPreview.height,
      widthMpt: Math.round(literalPage.getWidth() * 1000), heightMpt: Math.round(literalPage.getHeight() * 1000),
      pixelSha256: sha256(Buffer.from(literalPreview.bytes, 'base64')) }]);
    assert.deepEqual(await readFile(textSources[index][1]), textSources[index][2]);
  }
  const extractor = 'import pdfplumber, sys\nfor file in sys.argv[1:]:\n with pdfplumber.open(file) as doc:\n  assert all(not p.extract_text() for p in doc.pages)';
  rawTool(process.env.FORGE_TEST_PDF_PYTHON ?? 'python', ['-c', extractor, wordPath, ...textPaths]);
  const figures = [[wordPath, 'word'], ...textPaths.map((file, index) => [file, textSources[index][0].toLowerCase()])];
  for (const [output, prefix] of figures) {
    rawTool(process.env.FORGE_TEST_PDFTOPPM ?? 'pdftoppm', ['-r', '96', '-png', output, path.join(run, prefix)]);
  }
  console.log(JSON.stringify({ outcome: 'PASS', run, wordPages: 5, maskedPages: [2, 4], literalFormats: textSources.map(([format]) => format),
    windows1251CsvNormalized: true, externalWordRelationship: 'refused', exactApprovedPixels: true, editableText: 'absent' }));
} finally {
  core.close();
  await app?.close();
}
