import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts, rgb } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { encodeRasterPng } from '../apps/desktop/privacy-raster-sequence.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-draft-render-'));
const large = process.argv.includes('--large');
const markdown = process.env.FORGE_TEST_REDACTION_MD;
const pageCount = markdown ? Number(process.env.FORGE_TEST_REDACTION_MD_PAGES ?? 13) : large ? 38 : 4;
const title = 'Draft Render Qualification';
const project = path.join(run, title);
const sources = path.join(project, 'sources');
const sourceFile = path.join(sources, markdown ? '01-source.md' : '01-source.pdf');
const publication = path.join(project, 'released', 'publication');
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const core = new CoreClient(executable);
let app;
let revision;

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function change(change) {
  revision = (await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } })).revision;
}
async function portal(kind, label, x, y, payload = {}) {
  const id = randomUUID();
  await change({ kind: 'add', node: { id, label, position: { x, y }, content: {
    kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
const connect = (source, output, target, input) => change({ kind: 'connect', id: randomUUID(),
  source: { nodeId: source, portId: output }, target: { nodeId: target, portId: input } });

function samplePdfPixel(document, number, x, y) {
  const resources = document.getPage(number - 1).node.Resources();
  const image = resources.lookup(PDFName.of('XObject'), PDFDict).lookup(PDFName.of('Im0'), PDFRawStream);
  const width = image.dict.lookup(PDFName.of('Width')).asNumber();
  const height = image.dict.lookup(PDFName.of('Height')).asNumber();
  const pixels = inflateSync(image.getContents());
  const offset = (Math.floor(y * height) * width + Math.floor(x * width)) * 3;
  return [...pixels.subarray(offset, offset + 3)];
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  await Promise.all([mkdir(sources), mkdir(path.dirname(publication))]);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const [width, height] = large ? [595, 842] : [144, 108];
  for (let number = 1; number <= pageCount; number++) {
    const page = pdf.addPage([width, height]);
    page.drawRectangle({ x: width / 4, y: height / 4, width: width / 2, height: height / 2, color: rgb(1, 0.75, 0.25) });
    page.drawText(`SOURCE PAGE ${number}`, { x: 14, y: height - 20, size: 12, font });
  }
  const input = await portal('directory', 'Sources', 0, 0, { folder: ['sources'] });
  const target = await portal('content-redaction', 'Content Redaction', 340, 0);
  const trigger = await portal('signal-button', 'Render Signal', 0, 250);
  const saver = await portal('saver', 'Verified Saver', 680, 0, { config: { folder: 'released', requireVerification: true,
    policyId: 'privacy.strict-raster.v1', policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' } });
  const data = await portal('dataset', 'Public report', 680, 250);
  const inputBytes = markdown ? await readFile(markdown) : Buffer.from(await pdf.save());
  await writeFile(sourceFile, inputBytes);
  await writeFile(path.join(sources, '02-source.png'), encodeRasterPng({ width: 80, height: 60, pixels: Buffer.alloc(80 * 60 * 3, 190) }));
  await connect(input, 'files', target, 'files');
  await connect(trigger, 'signal', target, 'trigger');
  await connect(target, 'files', saver, 'files');
  await connect(target, 'signal', saver, 'trigger');
  await connect(target, 'data', data, 'data');
  core.close();

  app = await _electron.launch({ executablePath: electron, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
  } });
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
  const previewStarted = performance.now();
  await page.getByRole('article', { name: 'Content Redaction', exact: true }).dblclick();
  const panel = page.getByRole('region', { name: 'Content Redaction review' });
  const canvas = panel.getByTestId('redaction-canvas');
  const preview = canvas.getByRole('img', { name: 'Canonical source preview' });
  const list = panel.getByRole('navigation', { name: 'Document pages' });
  const first = list.getByRole('button', { name: /^Page 1(?:$| ·)/ });
  const second = list.getByRole('button', { name: 'Page 2', exact: true });
  await expect(preview).toBeVisible();
  const firstPreviewMs = Math.round(performance.now() - previewStarted);
  await expect(list.getByRole('button')).toHaveCount(pageCount);
  await expect(panel.getByRole('button', { name: 'Render', exact: true })).toBeEnabled();
  await expect(panel.getByRole('button', { name: /approve|duplicate|expand/i })).toHaveCount(0);
  await second.click();
  await expect(preview).toBeVisible();
  await page.evaluate(() => {
    window.forgePreviewLoads = 0;
    const review = document.querySelector('.redaction-plain');
    new MutationObserver(changes => {
      for (const change of changes) for (const node of change.addedNodes) {
        if (node instanceof Element && (node.matches('.redaction-loading') || node.querySelector('.redaction-loading'))) {
          window.forgePreviewLoads++;
        }
      }
    }).observe(review, { childList: true, subtree: true });
  });
  await first.click();
  await expect(preview).toBeVisible();
  await second.click();
  await expect(preview).toBeVisible();
  await first.click();
  await expect(preview).toBeVisible();
  assert.equal(await page.evaluate(() => window.forgePreviewLoads), 0);

  let markdownSearch;
  if (markdown) {
    const searchStarted = performance.now();
    const found = await page.evaluate(async targetId => {
      const api = window.forge.project;
      const { space } = (await api.view()).value;
      const selection = { projectId: space.projectId, targetId };
      const inputs = await api.redactionInputs(selection);
      if (!inputs.ok) return inputs;
      const sourceVersion = inputs.value.files.find(file => file.format === 'md').sourceVersion;
      const original = await api.redactionPreview({ ...selection, sourceVersion, page: 1, regions: [] });
      if (!original.ok) return original;
      const search = await api.redactionFindDocumentMasks({ ...selection, sourceVersion, operationId: crypto.randomUUID(),
        documentSource: original.value.thumbnail.source, kind: 'text', query: 'original_title', quick: true });
      if (!search.ok) return search;
      const { width, height, draft } = original.value;
      const region = { x0: Math.floor(width * .4), y0: Math.floor(height * .4),
        x1: Math.floor(width * .6), y1: Math.floor(height * .6) };
      const edited = await api.redactionEditDraft({ ...selection, sourceVersion, page: 1,
        revision: draft.revision, binding: draft.binding, draftMode: true, action: { kind: 'replace', regions: [region] } });
      return edited.ok ? search : edited;
    }, target);
    assert(found.ok, JSON.stringify(found.error));
    assert.equal(found.value.quick, true);
    assert.equal(found.value.pages.length, pageCount);
    assert(found.value.pages.some(item => item.textLayerOnly));
    markdownSearch = { elapsedMs: Math.round(performance.now() - searchStarted),
      textLayerOnly: found.value.pages.filter(item => item.textLayerOnly).length };
  } else {
    await panel.getByRole('button', { name: 'Black box', exact: true }).click();
    const bounds = await canvas.boundingBox();
    await page.mouse.move(bounds.x + bounds.width * 0.35, bounds.y + bounds.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 0.65, bounds.y + bounds.height * 0.65, { steps: 6 });
    await expect(canvas.locator('.redaction-region')).toBeVisible();
    await page.mouse.up();
    await expect(first).toHaveAttribute('data-edited', 'true');
    await expect(second).not.toHaveAttribute('data-edited', 'true');
    await expect(panel.getByRole('button', { name: /duplicate|expand/i })).toHaveCount(0);
    await panel.getByRole('button', { name: 'Remove mask 1' }).click();
    await expect(first).not.toHaveAttribute('data-edited', 'true');
    await panel.getByRole('button', { name: 'Undo mask change' }).click();
    await expect(first).toHaveAttribute('data-edited', 'true');
  }

  const outputs = ['file-0001.pdf', 'file-0002.png'];
  const waitForOutputs = () => expect.poll(() => readdir(publication).catch(() => []), { timeout: 170_000 }).toEqual(outputs);
  const renderStarted = performance.now();
  await panel.getByRole('button', { name: 'Render', exact: true }).click();
  await waitForOutputs();
  const renderMs = Math.round(performance.now() - renderStarted);
  const output = path.join(publication, outputs[0]);
  const bytes = await readFile(output);
  const document = await PDFDocument.load(bytes);
  assert.equal(document.getPageCount(), pageCount);
  assert.deepEqual(samplePdfPixel(document, 1, 0.5, 0.5), [0, 0, 0]);
  if (!markdown) assert.deepEqual(samplePdfPixel(document, 2, 0.5, 0.5), [255, 191, 64]);
  assert(bytes.length < 24 * 1024 * 1024);
  assert.deepEqual(await readFile(sourceFile), inputBytes);
  await expect.poll(async () => page.evaluate(async nodeId => {
    const api = window.forge.project;
    const { value: { space } } = await api.view();
    const reply = await api.datasetWorkbook({ projectId: space.projectId, nodeId });
    return JSON.stringify(reply.value);
  }, data)).toContain('Complete for the rendered raster pages');

  if (!large && !markdown) {
    await rename(publication, path.join(run, 'manual-output'));
    const remove = panel.getByRole('button', { name: 'Remove mask 1' });
    await remove.click();
    await expect(first).not.toHaveAttribute('data-edited', 'true');
    const stale = await page.evaluate(async nodeId => {
      const api = window.forge.project;
      const { value: { space } } = await api.view();
      return api.runWorkflow({ projectId: space.projectId, nodeId });
    }, saver);
    assert.equal(stale.value?.failed, 1);
    assert.deepEqual(await readdir(path.dirname(publication)), []);
    await panel.getByRole('button', { name: 'Undo mask change' }).click();
    await expect(first).toHaveAttribute('data-edited', 'true');
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('article', { name: 'Render Signal' }).getByRole('button', { name: 'Send signal' }).click();
    await waitForOutputs();
    assert.deepEqual(await readFile(output), bytes);
  }
  console.log(JSON.stringify({ outcome: 'PASS', run, pageCount, outputBytes: bytes.length, signal: !large && !markdown,
    cachedNavigation: true, firstPreviewMs, renderMs, markdownSearch }));
} finally {
  core.close();
  await app?.close();
  if (markdown) for (const file of [sourceFile, path.join(publication, 'file-0001.pdf')]) {
    await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}
