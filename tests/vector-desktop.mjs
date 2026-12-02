import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, expectNoticeDetail } from './chrome-command.mjs';

function drawingPdf() {
  const paint = '0.15 0.48 0.70 rg 12 10 156 100 re f\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 180 120] /Resources << >> /Contents 4 0 R >>',
    '<< /Length ' + Buffer.byteLength(paint) + ' >>\nstream\n' + paint + 'endstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(pdf);
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return offset;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += 'xref\n0 5\n0000000000 65535 f \n' + offsets.map(offset =>
    String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  return pdf + 'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
}

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'vector-artwork-'));
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="120" viewBox="0 0 180 120"><circle cx="90" cy="60" r="35" fill="#346c91"/></svg>';
const pdf = drawingPdf();
const eps = '%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 180 120\n%%EndComments\n0.15 0.48 0.70 setrgbcolor 12 10 156 100 rectfill showpage\n%%EOF\n';
const fixtures = { 'Vector.svg': svg, 'Compressed.svgz': gzipSync(svg), 'Artwork.pdf': pdf, 'Illustrator.ai': pdf, 'Print.eps': eps };
const paths = Object.keys(fixtures).map(name => path.join(run, name));
await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(run, name), bytes)));
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });
try {
  await app.evaluate(({ dialog }, [directory, inputs]) => {
    globalThis.vectorFixturePaths = inputs;
    dialog.showOpenDialog = async (_owner, options) => {
      globalThis.vectorFixtureExtensions = options.filters?.flatMap(filter => filter.extensions);
      return { canceled: false, filePaths: options.properties.includes('openDirectory') ? [directory] : globalThis.vectorFixturePaths };
    };
  }, [run, paths]);
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  const button = (area, name) => area.getByRole('button', { name, exact: true });
  const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
  const fit = () => button(page, 'Fit all').click();
  const back = () => button(page, 'Back').click();
  const invoke = (method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  const value = reply => { assert.equal(reply.ok, true, JSON.stringify(reply.error)); return reply.value; };
  const view = async () => value(await invoke('view'));
  const graphNode = async type => (await view()).space.nodes.find(node => node.content.typeId === 'forge.' + type);
  const imageLoaded = image => expect.poll(async () => image.evaluateAll(items => items[0]?.naturalWidth ?? 0), { timeout: 20_000 }).toBeGreaterThan(20);
  async function connect(from, to) {
    await chromeCommand(page, 'View', 'Data Links…');
    const links = page.getByRole('region', { name: 'Data Links' });
    await links.getByLabel('Source port').selectOption(from);
    await links.getByLabel('Target port').selectOption(to);
    await button(links, 'Connect').press('Enter');
    await expect(links.getByRole('button', { name: 'Remove link' }).first()).toBeVisible();
    await button(links, 'Close links').click();
  }
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Vector artwork qualification');
  await button(page, 'Create project').click();
  await button(page, 'Import files').click();
  await expectNoticeDetail(page, 'Import', 'success', 'Imported 5 of 5 files.');
  const files = (await view()).space.nodes;
  assert.deepEqual(files.map(node => node.content.asset.format), ['svg', 'svgz', 'pdf', 'ai', 'eps']);
  const visuals = process.env.FORGE_VECTOR_GHOSTSCRIPT ? files : files.slice(0, 4);
  await fit();
  for (const file of visuals) await imageLoaded(card(file.id).locator('img.asset-card-preview'));

  await chromeCommand(page, 'Add object', 'Add Gallery');
  const gallery = await graphNode('gallery');
  await fit();
  await card(gallery.id).press('Enter');
  const galleryPane = page.getByRole('region', { name: 'Gallery media' });
  await app.evaluate((_electron, input) => { globalThis.vectorFixturePaths = input; }, paths.slice(0, 1));
  await button(galleryPane, 'Import media').click();
  await expectNoticeDetail(page, 'Import', 'success', 'Imported 1 of 1 files.');
  const extensions = await app.evaluate(() => globalThis.vectorFixtureExtensions);
  for (const suffix of ['svg', 'svgz', 'pdf', 'ai', 'eps']) assert.ok(extensions.includes(suffix));
  const cdp = await page.context().newCDPSession(page);
  try {
    const data = { items: [], files: paths.slice(1), dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: 550, y: 340, data });
    await expectNoticeDetail(page, 'Import', 'success', 'Imported 4 of 4 files.');
  } finally { await cdp.detach(); }
  for (const file of visuals) {
    const item = galleryPane.getByRole('button', { name: 'Open image ' + file.label, exact: true });
    await imageLoaded(item.locator('img'));
  }
  await button(galleryPane, 'Open image Illustrator.ai').click();
  const illustrator = page.getByRole('dialog', { name: 'Illustrator.ai' }).getByLabel('Page 1');
  await expect(illustrator).toBeVisible();
  await expect.poll(() => illustrator.evaluate(canvas => {
    const [red, green, blue, alpha] = canvas.getContext('2d').getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data;
    return blue > green && green > red && alpha === 255;
  })).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Illustrator.ai' })).toHaveCount(0);
  await back();

  await chromeCommand(page, 'Add object', 'Add Metadata Inspection');
  const metadata = await graphNode('metadata');
  const metadataTarget = { projectId: (await view()).space.projectId, targetId: metadata.id };
  await connect(gallery.id + ':images', metadata.id + ':files');
  await expect.poll(async () => value(await invoke('metadataStatus', metadataTarget)).state, { timeout: 30_000 }).toBe('current');
  const status = value(await invoke('metadataStatus', metadataTarget));
  const rows = value(await invoke('metadataFiles', { ...metadataTarget, resultId: status.latest.id, offset: 0, limit: 10 }));
  assert.equal(rows.files.length, 5);
  const fields = name => rows.files.find(row => row.asset.name === name).inspection.fields;
  for (const name of ['Vector.svg', 'Compressed.svgz']) assert.ok(fields(name).some(field => field.label === 'ViewBox' && field.value === '0 0 180 120'));
  for (const name of ['Artwork.pdf', 'Illustrator.ai']) assert.ok(fields(name).some(field => field.label === 'Page count' && field.value === '1'));
  assert.ok(fields('Print.eps').some(field => field.label === 'Bounding box' && field.value === '0 0 180 120'));
  await fit();
  await card(metadata.id).press('Enter');
  const metadataPane = page.getByRole('region', { name: 'Metadata result', exact: true });
  for (const file of visuals) {
    await button(metadataPane, file.label).click();
    await imageLoaded(metadataPane.locator('.metadata-hero-media img'));
  }
  await back();

  await chromeCommand(page, 'Add object', 'Add Comparison');
  const comparison = await graphNode('comparison');
  await connect(gallery.id + ':images', comparison.id + ':sources');
  await expect(card(comparison.id).locator('.comparison-layer img')).toHaveCount(2);
  await fit();
  await card(comparison.id).press('Enter');
  const comparisonPane = page.getByRole('region', { name: 'Comparison', exact: true });
  const list = comparisonPane.getByRole('navigation', { name: 'Comparison files' });
  await button(list, 'Choose file B').click();
  await button(list, process.env.FORGE_VECTOR_GHOSTSCRIPT ? 'Print.eps' : 'Illustrator.ai').click();
  await button(comparisonPane, 'Vertical split').click();
  await imageLoaded(comparisonPane.locator('.comparison-layer-b img'));
  await back();
  await imageLoaded(card(comparison.id).locator('.comparison-layer-b img'));
  console.log('Vector artwork in Space, Gallery, Metadata and Comparison PASS:', run);
} finally {
  await app.close();
}
