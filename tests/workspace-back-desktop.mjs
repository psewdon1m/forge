import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import pdfLib from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'workspace-back-'));
const profile = path.join(run, 'Profile');
const launch = () => _electron.launch({ executablePath: electron, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile,
} });
const button = (owner, name) => owner.getByRole('button', { name, exact: true });
async function close(app) {
  const deadline = setTimeout(() => { if (app.process().exitCode === null) app.process().kill(); }, 4500);
  try { await app.close().catch(() => {}); }
  finally { clearTimeout(deadline); }
}
let app = await launch();
let groupId, schemeId, arrowId;
try {
  const page = await app.firstWindow();
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(window => !window.getParentWindow())?.webContents.setBackgroundThrottling(false);
  });
  page.setDefaultTimeout(15_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const choose = file => app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
  }, file);
  const back = () => button(page.locator('.command-actions'), 'Back').click();
  const call = async (method, input) => {
    const reply = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert.ok(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  await choose(run);
  await chromeCommand(page, 'Edit', 'Project Settings…');
  await page.getByLabel('Project name').fill('Workspace continuity');
  await button(page, 'Create project').click();
  const space = page.getByLabel('Space canvas', { exact: true });
  await expect(space).toBeVisible();
  await chromeCommand(page, 'New node', 'Schematic');
  const initial = await call('view');
  const projectId = initial.space.projectId;
  assert.equal(initial.space.nodes[0].label, 'Schematic');
  schemeId = initial.space.nodes[0].id;
  const apply = async change => call('apply', { projectId, operationId: randomUUID(),
    baseRevision: (await call('view')).revision, change });
  await apply({ kind: 'renameNode', id: schemeId, label: 'Scheme' });
  groupId = randomUUID();
  await apply({ kind: 'groupSelection', id: groupId, ids: [schemeId],
    frame: { position: { x: -450, y: -280 }, size: { width: 1340, height: 820 } } });
  await apply({ kind: 'setSpaceColors', ids: [groupId], color: 'green' });
  arrowId = randomUUID();
  await apply({ kind: 'add', node: { id: arrowId, label: 'Arrow', color: 'red', position: { x: 1200, y: 950 },
    size: { width: 250, height: 150 }, content: { kind: 'portal', plainId: randomUUID(), typeId: 'forge.space.arrow',
      schemaVersion: 1, payload: JSON.stringify({ kind: 'straight', points: [{ x: .1, y: .1 }, { x: .9, y: .9 }] }) } } });
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  const scheme = page.getByRole('region', { name: 'Schematic editor' });
  await button(space, 'Fit all').click();
  const card = space.locator('.react-flow__node[data-id="' + schemeId + '"]');
  await expect(card.getByText('Schematic', { exact: true })).toBeVisible();
  assert.equal((await call('view')).space.nodes.find(node => node.id === schemeId).label, 'Scheme');
  await openSpaceNode(page, card);
  const schemeCanvas = scheme.getByLabel('Schematic canvas', { exact: true });
  await expect(schemeCanvas).toBeVisible();
  const canvasState = () => schemeCanvas.locator('.react-flow__viewport').evaluate(node => node.style.transform);
  await button(scheme, 'Zoom in').click();
  const previousZoom = await canvasState();

  const trail = page.getByRole('navigation', { name: 'Workspace path' });
  const pathLabels = () => trail.locator('.window-path-part').evaluateAll(items =>
    items.map(item => item.querySelector('button, .window-plain').textContent.trim()));
  const choosePath = async (menu, label) => {
    await button(trail, menu).click();
    await page.getByRole('menu', { name: menu, exact: true }).getByRole('menuitem', { name: label, exact: true }).click();
  };
  const wheel = async (target, distance, modifier = 'AltLeft') => {
    await target.hover();
    await page.keyboard.down(modifier);
    try {
      await page.mouse.wheel(0, distance);
      await page.mouse.wheel(0, distance);
    } finally { await page.keyboard.up(modifier); }
  };
  await chromeCommand(page, 'File', 'Settings');
  const settings = page.getByRole('navigation', { name: 'Settings sections' });
  await expect.poll(pathLabels).toEqual(['Settings', 'Workspace']);
  await choosePath('Choose a Settings section', 'Keyboard');
  await expect.poll(pathLabels).toEqual(['Settings', 'Keyboard']);
  await button(page, 'Section guide').click();
  await expect.poll(pathLabels).toEqual(['Documentation', 'Settings', 'Keyboard shortcuts']);
  await page.getByRole('navigation', { name: 'On this page' }).getByRole('button').first().click();
  await expect.poll(async () => (await pathLabels()).length).toBe(4);
  await wheel(trail, -120);
  await expect(page.locator('.documentation-reader')).toBeVisible();
  await wheel(trail, 120, 'AltRight');
  await expect(page.locator('.documentation-reader')).toBeVisible();
  await wheel(trail, 120);
  await expect(schemeCanvas).toBeVisible();
  assert.equal(await canvasState(), previousZoom);
  await expect.poll(pathLabels).toEqual(['Schematic']);
  await chromeCommand(page, 'File', 'Templates');
  await expect.poll(pathLabels).toEqual(['Templates', 'Space']);
  await choosePath('Choose a template library', 'Pipeline');
  await expect.poll(pathLabels).toEqual(['Templates', 'Pipeline']);
  await choosePath('Choose a File section', 'Agents');
  await choosePath('Choose an Agents section', 'Connect');
  await expect.poll(pathLabels).toEqual(['Agents', 'Connect']);
  await button(page, 'Logs').click();
  await expect.poll(pathLabels).toEqual(['Logs', 'Agents']);
  await choosePath('Choose a log filter', 'All events');
  const event = page.locator('.logs-event').first();
  await event.click();
  await expect.poll(async () => (await pathLabels()).length).toBe(3);
  await choosePath('Choose a log filter', 'Canvas');
  await expect.poll(pathLabels).toEqual(['Logs', 'Canvas']);
  await expect(page.locator('.logs-event[aria-pressed="true"]')).toHaveCount(0);
  await wheel(page.getByRole('region', { name: 'Application logs' }), 120);
  await expect(schemeCanvas).toBeVisible();
  assert.equal(await canvasState(), previousZoom);
  await chromeCommand(page, 'File', 'Settings');
  await expect.poll(pathLabels).toEqual(['Settings', 'Keyboard']);
  await choosePath('Choose a Settings section', 'Workspace');
  await button(trail, 'Return to Workspace continuity').click();
  await expect(schemeCanvas).toBeVisible();
  await chromeCommand(page, 'File', 'Settings');
  await expect(button(settings, 'Workspace')).toHaveAttribute('aria-current', 'page');
  for (const section of ['Startup', 'Performance', 'Playback', 'File analysis', 'Components', 'Keyboard', 'Storage & backups', 'Updates']) {
    await button(settings, section).click();
    await expect(button(settings, section)).toHaveAttribute('aria-current', 'page');
    await back();
    await expect(button(settings, 'Workspace')).toHaveAttribute('aria-current', 'page');
  }
  const settingsSearch = page.getByRole('searchbox', { name: 'Search settings' });
  await settingsSearch.fill('Cinema');
  await expect.poll(pathLabels).toEqual(['Settings', 'Workspace', 'Search results']);
  await settingsSearch.press('Enter');
  await expect(button(settings, 'Playback')).toHaveAttribute('aria-current', 'page');
  const viewCinemaLogs = button(page, 'View Cinema logs');
  await viewCinemaLogs.hover();
  await expect(page.getByRole('tooltip')).toContainText('playback or frame capture failures');
  await viewCinemaLogs.click();
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveValue('component:cinema');
  await back();
  await expect(button(settings, 'Playback')).toHaveAttribute('aria-current', 'page');
  await back();
  await expect(button(settings, 'Workspace')).toHaveAttribute('aria-current', 'page');
  await settingsSearch.fill('Schematic');
  await settingsSearch.press('Enter');
  await button(page, 'View Schematic logs').click();
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveValue('component:schematic');
  await back();
  await expect(button(settings, 'Workspace')).toHaveAttribute('aria-current', 'page');
  await button(settings, 'Keyboard').click();
  await button(page, 'Section guide').click();
  const reader = page.locator('.documentation-reader');
  await expect(reader.getByRole('heading', { name: 'Keyboard shortcuts', exact: true })).toBeVisible();
  const outline = page.getByRole('navigation', { name: 'On this page' });
  await outline.getByRole('button').first().click();
  await back();
  await expect.poll(() => page.locator('.documentation-scroll').evaluate(element => element.scrollTop)).toBe(0);
  await page.getByRole('navigation', { name: 'Documentation sections' }).getByRole('button').first().click();
  await back();
  await expect(reader.getByRole('heading', { name: 'Keyboard shortcuts', exact: true })).toBeVisible();
  await back();
  await expect(button(settings, 'Keyboard')).toHaveAttribute('aria-current', 'page');
  await back();
  await expect(button(settings, 'Workspace')).toHaveAttribute('aria-current', 'page');
  await back();
  await expect(schemeCanvas).toBeVisible();
  assert.equal(await canvasState(), previousZoom);

  await chromeCommand(page, 'File', 'Logs');
  const logs = page.getByRole('region', { name: 'Application logs' });
  await logs.getByRole('searchbox', { name: 'Search events' }).fill('component:canvas');
  await button(logs, 'Logs guide').click();
  await expect(reader.getByRole('heading', { name: 'Read and manage Logs' })).toBeVisible();
  await back();
  await expect(logs.getByRole('searchbox')).toHaveValue('component:canvas');
  await back();
  await expect(schemeCanvas).toBeVisible();

  await button(page, 'Note').click();
  const editor = schemeCanvas.getByRole('textbox', { name: 'Note text' });
  await editor.fill('Тест схемы\nVector Fit All');
  await editor.press('Escape');
  const picture = path.join(run, 'Color chart.png');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    const context = canvas.getContext('2d');
    context.fillStyle = '#cc3e29';
    context.fillRect(0, 0, 320, 240);
    context.fillStyle = '#255fbb';
    context.fillRect(160, 0, 160, 240);
    return canvas.toDataURL().split(',')[1];
  });
  await writeFile(picture, Buffer.from(png, 'base64'));
  await choose(picture);
  await button(page, 'Import files').click();
  await expect(schemeCanvas.getByText('Color chart.png', { exact: true })).toBeVisible();
  const saved = await call('view');
  const graph = JSON.parse(saved.space.nodes.find(node => node.id === schemeId).content.payload);
  graph.elements.push({ id: randomUUID(), kind: 'rectangle', width: 260, height: 60, position: { x: 2400, y: -530 }, text: 'Outside current camera' });
  await apply({ kind: 'editScheme', id: schemeId, document: graph });
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await button(space, 'Fit all').click();
  await openSpaceNode(page, card);
  const pdfPath = path.join(run, 'Fit All.pdf');
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  }, pdfPath);
  await button(scheme, 'Zoom in').click();
  const zoomBeforeExport = await canvasState();
  await button(page, 'Export PDF').click();
  await expect.poll(() => readFile(pdfPath).then(bytes => bytes.length, () => 0), { timeout: 25_000 }).toBeGreaterThan(500);
  assert.equal(await canvasState(), zoomBeforeExport);
  const exports = async component => (await call('logsPage', { before: null, query: 'component:' + component })).rows
    .filter(row => row.summary === 'Export Schematic PDF' && row.outcome === 'success');
  await expect.poll(() => exports('schematic')).toHaveLength(1);
  assert.equal((await exports('scheme'))[0].id, (await exports('schematic'))[0].id);
  assert.equal((await exports('canvas'))[0].component, 'Schematic');
  const bytes = await readFile(pdfPath);
  const pdf = await pdfLib.PDFDocument.load(bytes);
  assert.equal(pdf.getPageCount(), 1);
  const pdfPage = pdf.getPage(0);
  assert(pdfPage.getWidth() > 100 && pdfPage.getHeight() > 100);
  const rasterResources = pdfPage.node.Resources()?.lookupMaybe(pdfLib.PDFName.of('XObject'), pdfLib.PDFDict);
  const images = rasterResources?.entries().map(([, ref]) => pdf.context.lookup(ref, pdfLib.PDFRawStream).dict) ?? [];
  assert(images.some(image => image.get(pdfLib.PDFName.of('Width'))?.asNumber() === 320 &&
    image.get(pdfLib.PDFName.of('Height'))?.asNumber() === 240), 'PDF embeds the full 320 × 240 picture');
  const load = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
  try {
    const rendered = await load.promise;
    const text = (await (await rendered.getPage(1)).getTextContent()).items.map(item => item.str).join(' ');
    assert(text.includes('Vector Fit All') && text.includes('Тест схемы') && text.includes('Color chart.png') &&
      text.includes('Outside current camera'), text);
  } finally { await load.destroy(); }

  await button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
  await expect(space).toBeVisible();
  await chromeCommand(page, 'File', 'Close Project');
  const recent = page.getByRole('region', { name: 'Recent projects' });
  const preview = button(recent, 'Workspace continuity').getByRole('img', { name: 'Project canvas fit all' });
  await expect(preview.locator('[data-group-id="' + groupId + '"]')).toHaveAttribute('width', '1340');
  await expect(preview.locator('[data-group-id="' + groupId + '"]')).toHaveAttribute('data-space-color', 'green');
  await expect(preview.locator('path[data-node-id="' + arrowId + '"]')).toHaveAttribute('d', /M 1225,965 L 1425,1085/);
  await expect(preview.locator('rect[data-node-id="' + schemeId + '"]')).toBeVisible();
} catch (error) { console.error('Workspace checks failed:', run); throw error; }
finally { await close(app); }

const recentIndex = path.join(profile, 'recent-projects.json');
const legacy = JSON.parse(await readFile(recentIndex, 'utf8'));
const project = legacy.projects.find(entry => entry.title === 'Workspace continuity');
project.graph = { nodes: project.graph.nodes.map(({ id, x, y }) => ({ id, x, y, width: 232, height: 116 })), links: [] };
await writeFile(recentIndex, JSON.stringify(legacy));
app = await launch();
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  const preview = button(page.getByRole('region', { name: 'Recent projects' }), 'Workspace continuity')
    .getByRole('img', { name: 'Project canvas fit all' });
  await expect(preview.locator('[data-group-id="' + groupId + '"]')).toHaveAttribute('width', '1340');
  await expect(preview.locator('path[data-node-id="' + arrowId + '"]')).toBeVisible();
} finally { await close(app); }
console.log('Settings sections, Documentation, Logs, Scheme return, vector PDF, Home preview and legacy graph upgrade PASS:', run);
