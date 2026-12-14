import { chromeCommand } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const coreExecutable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'dataset-ui-'));
const invalid = path.join(run, 'invalid.csv');
const source = path.join(run, 'shoot-costs.csv');
const tsvSource = path.join(run, 'shoot-list.tsv');
const png = path.join(run, 'reference.png');
const pdf = path.join(run, 'brief.pdf');
const csv = path.join(run, 'shoot-export.csv');
const tsv = path.join(run, 'second-sheet.tsv');
const xlsx = path.join(run, 'shoot-workbook.xlsx');
const screenshot = path.join(run, 'dataset.png');
await writeFile(invalid, 'Name,Cost\r\nReady,2\r\nInvalid,not a number\r\n');
await writeFile(source, [
  'Name,Cost,Ready,Date,Expression',
  'Alpha,12,TRUE,2024-02-29,"=report, ""draft"""',
  'Beta,-2,false,2026-01-02,  +caption',
  'Missing',
  ...Array.from({ length: 27 }, (_, index) => 'Clip ' + (index + 1) + ',' + (20 + index) + ',true,2026-01-01,Reference'),
].join('\r\n') + '\r\n');
await writeFile(tsvSource, 'Name\tCount\r\nBoom\t2\r\n');
await writeFile(pdf, '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');

async function launch() {
  const app = await _electron.launch({
    executablePath, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') },
  });
  const image = await app.evaluate(({ dialog, nativeImage, shell }, paths) => {
    globalThis.datasetPicker = paths.invalid;
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false,
      filePaths: options.properties.includes('openDirectory') ? [paths.parent] :
        options.title === 'Attach files to cell' ? [paths.png] : [globalThis.datasetPicker],
    });
    dialog.showSaveDialog = async (_owner, options) => {
      globalThis.datasetExportOptions = options;
      return { canceled: false, filePath: globalThis.datasetDestination };
    };
    shell.openPath = async file => { globalThis.datasetOpenedFile = file; return ''; };
    return nativeImage.createFromBitmap(Buffer.alloc(32 * 32 * 4, 255), { width: 32, height: 32 }).toPNG().toString('base64');
  }, { parent: run, invalid, png, pdf });
  await writeFile(png, Buffer.from(image, 'base64'));
  return app;
}

function value(reply) {
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}
const call = (page, method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
const button = (region, name) => region.getByRole('button', { name, exact: true });
const region = page => page.getByRole('region', { name: 'Dataset table', exact: true });
const preview = page => page.getByRole('region', { name: 'Dataset import preview', exact: true });
const grid = page => region(page).getByRole('grid', { name: 'Dataset cells' });
const cell = (page, name) => grid(page).getByRole('gridcell', { name, exact: true });
const menuItem = (menu, name) => menu.getByRole('menuitem', { name, exact: true });
async function cellMenu(page, name) {
  await cell(page, name).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Cell ' + name, exact: true });
  await expect(menu).toBeVisible();
  return menu;
}
async function dragCells(page, start, end, fill = false) {
  const a = await cell(page, start).boundingBox();
  const b = await cell(page, end).boundingBox();
  assert.ok(a && b);
  if (fill) await page.keyboard.down('Control');
  try {
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
    if (fill) await expect(cell(page, end)).toHaveAttribute('data-fill', 'true');
    await page.mouse.up();
  } finally {
    if (fill) await page.keyboard.up('Control');
  }
}
async function tableWheel(page, distance, modifier) {
  const area = await grid(page).boundingBox();
  assert.ok(area);
  await page.mouse.move(area.x + 170, area.y + 90);
  if (modifier) await page.keyboard.down(modifier);
  try { await page.mouse.wheel(0, distance); }
  finally { if (modifier) await page.keyboard.up(modifier); }
}
const card = (page, id) => page.locator('.react-flow__node[data-id="' + id + '"]');
const choose = (app, file) => app.evaluate((_, file) => { globalThis.datasetPicker = file; }, file);
async function paste(app, page, text) {
  await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), text);
  await grid(page).press('Control+v');
}
async function exportTo(app, page, file) {
  await app.evaluate((_, file) => { globalThis.datasetDestination = file; }, file);
  await button(region(page), 'Export').click();
  await expect.poll(() => stat(file).then(info => info.size, () => 0)).toBeGreaterThan(0);
  await expect(button(region(page), 'Export')).toBeEnabled();
  await expect(region(page).getByText('Table exported.', { exact: true })).toHaveCount(0);
}

let app = await launch();
let nodeId;
let projectId;
let saved;
try {
  const page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Shoot Dataset');
  await button(page, 'Create project').click();
  await chromeCommand(page, 'New node', 'Dataset');
  await expect(page.getByText('1 objects · 0 links')).toBeVisible();
  ({ space: { projectId, nodes: [{ id: nodeId }] } } = value(await call(page, 'view')));
  await expect(card(page, nodeId).getByRole('img', { name: 'Untitled table preview' })).toBeVisible();
  await card(page, nodeId).dblclick();
  await expect(region(page).getByLabel('Table name')).toHaveValue('Untitled');
  await expect(grid(page)).toHaveCSS('scrollbar-width', 'none');
  await expect(grid(page)).toHaveCSS('border-top-width', '0px');
  await expect(region(page).getByLabel('Table name')).toHaveCSS('border-top-width', '0px');
  await expect(button(region(page), 'Import')).toHaveCSS('border-top-width', '0px');
  await expect(button(region(page), 'Export')).toHaveCSS('border-top-width', '0px');
  await cell(page, 'B2').hover();
  await expect(region(page).getByLabel('Hovered cell')).toHaveText('B2');
  await expect(cell(page, 'A2')).toHaveAttribute('data-hovered', 'axis');
  await expect(cell(page, 'B3')).toHaveAttribute('data-hovered', 'axis');
  await cell(page, 'B2').click();
  await expect(cell(page, 'B2')).toHaveAttribute('aria-selected', 'true');
  await expect(cell(page, 'A2')).toHaveAttribute('data-axis', 'true');
  await grid(page).press('ArrowRight');
  await expect(region(page).getByLabel('Selected cell')).toHaveText('C2');
  await grid(page).press('F2');
  await region(page).getByLabel('Edit C2').fill('Lens');
  await region(page).getByLabel('Edit C2').press('Enter');
  await expect(cell(page, 'C2')).toContainText('Lens');
  await expect(region(page).getByLabel('Selected cell')).toHaveText('C3');
  await grid(page).press('F2');
  await region(page).getByLabel('Edit C3').fill('Tripod');
  await cell(page, 'C4').click();
  await expect(cell(page, 'C3')).toContainText('Tripod');
  await cell(page, 'C3').click();
  await paste(app, page, 'First\tSecond\r\nThird\tFourth');
  await expect(cell(page, 'D4')).toContainText('Fourth');
  await cell(page, 'A6').click();
  await paste(app, page, 'A\tGap\tC\t\t\tKeep');
  await expect(cell(page, 'F6')).toHaveText('Keep');
  await cell(page, 'C6').click({ modifiers: ['Control'] });
  await expect(cell(page, 'A6')).toHaveAttribute('aria-selected', 'true');
  await expect(cell(page, 'B6')).toHaveAttribute('aria-selected', 'false');
  await expect(cell(page, 'C6')).toHaveAttribute('aria-selected', 'true');
  for (const address of ['A6', 'C6']) {
    await expect(cell(page, address)).toHaveAttribute('data-selection-edge', 'top right bottom left');
  }
  await menuItem(await cellMenu(page, 'C6'), 'Cut').click();
  await expect(cell(page, 'C6')).toHaveText('');
  await expect(cell(page, 'A6')).toHaveText('');
  await expect(cell(page, 'B6')).toHaveText('Gap');
  await menuItem(await cellMenu(page, 'E6'), 'Paste').click();
  await expect(cell(page, 'E6')).toHaveText('A');
  await expect(cell(page, 'F6')).toHaveText('Keep');
  await expect(cell(page, 'G6')).toHaveText('C');
  await dragCells(page, 'E6', 'G7');
  await expect(cell(page, 'F7')).toHaveAttribute('aria-selected', 'true');
  await expect(cell(page, 'D7')).toHaveAttribute('aria-selected', 'false');
  await expect(cell(page, 'E6')).toHaveAttribute('data-selection-edge', 'top left');
  await expect(cell(page, 'F6')).toHaveAttribute('data-selection-edge', 'top');
  await expect(cell(page, 'G7')).toHaveAttribute('data-selection-edge', 'right bottom');
  assert.deepEqual(await cell(page, 'F6').evaluate(element => {
    const styles = getComputedStyle(element, '::after');
    return [styles.borderTopWidth, styles.borderRightWidth, styles.borderBottomWidth, styles.borderLeftWidth];
  }), ['2px', '0px', '0px', '0px']);

  await cell(page, 'A8').click();
  await paste(app, page, '10\tКадр 001\n20\tКадр 002');
  await expect(cell(page, 'B9')).toHaveText('Кадр 002');
  await cell(page, 'B9').click({ modifiers: ['Shift'] });
  await expect(cell(page, 'A9')).toHaveAttribute('aria-selected', 'true');
  await dragCells(page, 'B9', 'B11', true);
  await expect(cell(page, 'A10')).toHaveText('30');
  await expect(cell(page, 'B11')).toHaveText('Кадр 004');
  await button(page, 'Undo').click();
  await expect(cell(page, 'B11')).toHaveText('');
  await expect(cell(page, 'B9')).toHaveText('Кадр 002');

  await tableWheel(page, 300);
  await expect.poll(() => grid(page).evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await tableWheel(page, 360, 'Shift');
  await expect.poll(() => grid(page).evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await tableWheel(page, -160, 'Control');
  await expect(region(page).getByLabel('Table zoom')).toHaveText('117%');
  await tableWheel(page, 120, 'AltRight');
  await expect(region(page)).toBeVisible();
  await tableWheel(page, 120, 'AltLeft');
  await expect(card(page, nodeId)).toBeVisible();
  await card(page, nodeId).press('Enter');

  await button(region(page), 'Import').click();
  await preview(page).getByLabel('Type for column 2 Cost').selectOption('number');
  await expect(preview(page).getByRole('alert')).toContainText('Expected a finite number');
  await expect(button(preview(page), 'Replace table')).toBeDisabled();
  await button(preview(page), 'Cancel preview').click();
  await choose(app, source);
  await button(region(page), 'Import').click();
  await preview(page).getByLabel('Type for column 2 Cost').selectOption('number');
  await preview(page).getByLabel('Type for column 3 Ready').selectOption('boolean');
  await preview(page).getByLabel('Type for column 4 Date').selectOption('date');
  await expect(button(preview(page), 'Replace table')).toBeEnabled();
  await writeFile(source, 'Other table\r\nChanged after preview\r\n');
  await button(preview(page), 'Replace table').click();
  await expect(region(page).getByLabel('Table name')).toHaveValue('shoot-costs');
  await expect(cell(page, 'A2')).toContainText('Alpha');

  const query = { projectId, nodeId, query: { offset: 0, limit: 25 } };
  const first = value(await call(page, 'datasetPage', query));
  assert.deepEqual(first.columns.map(column => column.kind), ['string', 'number', 'boolean', 'date', 'string']);
  assert.deepEqual(first.rows[0].cells.map(cell => cell.value), ['Alpha', 12, true, '2024-02-29', '=report, "draft"']);
  assert.equal(first.total, 30);
  await menuItem(await cellMenu(page, 'B1'), 'Clear cells').click();
  await expect(cell(page, 'B1')).toHaveText('');
  await button(page, 'Undo').click();
  await expect(cell(page, 'B1')).toHaveText('Cost');
  await cell(page, 'B2').dblclick();
  const editor = region(page).getByLabel('Edit B2');
  await editor.fill('003.25');
  await editor.press('Enter');
  await expect(cell(page, 'B2')).toContainText('003.25');
  assert.equal((await call(page, 'datasetPage', { ...query, query: { ...query.query, sourceRevision: first.sourceRevision } })).error.code, 'SOURCE_CHANGED');
  const updated = value(await call(page, 'datasetPage', query));
  assert.equal(updated.rows[0].id, first.rows[0].id);
  assert.deepEqual(updated.rows[0].cells[1], { raw: '003.25', value: 3.25 });
  await cell(page, 'B2').click();
  await grid(page).press('Alt+ArrowDown');
  await expect.poll(async () => value(await call(page, 'datasetWorkbook', { projectId, nodeId })).workbook.sheets[0].heights?.['1'] ?? 0).toBeGreaterThan(0);
  const separator = grid(page).getByRole('separator', { name: 'Resize Column B', exact: true });
  const grip = await separator.boundingBox();
  assert.ok(grip);
  const beforeWidth = (await cell(page, 'B2').boundingBox()).width;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 75, grip.y + grip.height / 2);
  await page.mouse.up();
  await expect.poll(async () => (await cell(page, 'B2').boundingBox()).width).toBeGreaterThan(beforeWidth);

  await expect(button(region(page), 'Attach files')).toHaveCount(0);
  await cell(page, 'A2').click();
  await grid(page).press('Shift+F10');
  const keyboardMenu = page.getByRole('menu', { name: 'Cell A2', exact: true });
  await expect(menuItem(keyboardMenu, 'Edit cell')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(grid(page)).toBeFocused();
  await menuItem(await cellMenu(page, 'A2'), 'Attach file…').click();
  await expect(button(cell(page, 'A2'), 'Open reference.png').locator('img')).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  async function drop(name, files, state, label) {
    const bounds = await cell(page, name).boundingBox();
    assert.ok(bounds);
    const point = { x: Math.round(bounds.x + bounds.width - 18), y: Math.round(bounds.y + bounds.height / 2) };
    const data = { items: [], files, dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver']) await cdp.send('Input.dispatchDragEvent', { type, ...point, data });
    await expect(cell(page, name)).toHaveAttribute('data-file-drop', state);
    await expect(region(page).getByText(label, { exact: true })).toBeVisible();
    await cdp.send('Input.dispatchDragEvent', { type: 'drop', ...point, data });
    await expect(cell(page, name)).not.toHaveAttribute('data-file-drop', state);
  }
  try {
    await drop('A2', [png, pdf], 'blocked', 'Drop one file');
    await expect(button(cell(page, 'A2'), 'Open reference.png')).toBeVisible();
    await drop('A2', [pdf], 'ready', 'Replace attachment in A2');
    await expect(button(cell(page, 'A2'), 'Open brief.pdf')).toBeVisible();
    await expect(button(cell(page, 'A2'), 'Open reference.png')).toHaveCount(0);
    await button(page, 'Undo').click();
    await expect(button(cell(page, 'A2'), 'Open reference.png')).toBeVisible();
    await button(page, 'Redo').click();
    await expect(button(cell(page, 'A2'), 'Open brief.pdf')).toBeVisible();
    await drop('A3', [png], 'ready', 'Attach to A3');
    await expect(button(cell(page, 'A3'), 'Open reference.png').locator('img')).toBeVisible();
  } finally { await cdp.detach(); }
  await menuItem(await cellMenu(page, 'A2'), 'Open brief.pdf').click();
  await expect.poll(() => app.evaluate(() => globalThis.datasetOpenedFile)).toEqual(expect.any(String));
  const opened = await app.evaluate(() => globalThis.datasetOpenedFile);
  assert.deepEqual(await readFile(opened), await readFile(pdf));
  await menuItem(await cellMenu(page, 'A2'), 'Copy').click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toContain('FORGE-DATASET/1');
  await menuItem(await cellMenu(page, 'F2'), 'Paste').click();
  await expect(button(cell(page, 'F2'), 'Open brief.pdf')).toBeVisible();
  await menuItem(await cellMenu(page, 'F2'), 'Cut').click();
  await expect(button(cell(page, 'F2'), 'Open brief.pdf')).toHaveCount(0);
  await menuItem(await cellMenu(page, 'F3'), 'Paste').click();
  await expect(button(cell(page, 'F3'), 'Open brief.pdf')).toBeVisible();
  await menuItem(await cellMenu(page, 'F3'), 'Clear cells').click();
  await expect(button(cell(page, 'F3'), 'Open brief.pdf')).toHaveCount(0);
  await exportTo(app, page, csv);
  const csvBytes = await readFile(csv);
  assert.match(csvBytes.toString(), /Alpha.*brief\.pdf.*"003.25","TRUE","2024-02-29","text: =report, ""draft"""/s);
  await button(region(page), 'Export').click();
  await expect(region(page).getByRole('alert')).toContainText('exists');
  assert.deepEqual(await readFile(csv), csvBytes);

  const title = region(page).getByLabel('Table name', { exact: true });
  await title.fill('Shoot budget');
  await title.press('Enter');
  await button(region(page), 'Add worksheet').click();
  await expect(button(region(page), 'Sheet 2')).toHaveAttribute('aria-pressed', 'true');
  await cell(page, 'A1').click();
  await grid(page).evaluate(el => { el.scrollLeft = el.scrollWidth; });
  await expect.poll(() => grid(page).getAttribute('aria-colcount').then(Number)).toBeGreaterThan(33);
  await grid(page).press('Control+Home');
  await paste(app, page, 'Lens\t3\r\n' + ['Camera', '4', ...Array(30).fill(''), 'Beyond AF'].join('\t'));
  await expect(cell(page, 'B2')).toContainText('4');
  await grid(page).press('Control+End');
  await expect(cell(page, 'AG2')).toHaveText('Beyond AF');
  await grid(page).press('Control+PageUp');
  await expect(cell(page, 'A2')).toContainText('Alpha');
  await grid(page).press('Control+PageDown');
  await expect(cell(page, 'A2')).toContainText('Camera');
  await exportTo(app, page, tsv);
  assert.match(await readFile(tsv, 'utf8'), /"Camera"\t"4"/);
  await exportTo(app, page, xlsx);
  const filters = await app.evaluate(() => globalThis.datasetExportOptions.filters.flatMap(filter => filter.extensions));
  assert.deepEqual(filters, ['xlsx', 'csv', 'tsv']);
  const state = value(await call(page, 'datasetWorkbook', { projectId, nodeId }));
  saved = state;
  assert.equal(saved.workbook.title, 'Shoot budget');
  assert.equal(saved.workbook.sheets[0].attachments.length, 2);
  assert.deepEqual(saved.workbook.sheets[0].attachments.map(item => [item.row, item.column, item.asset.name]),
    [[1, 0, 'brief.pdf'], [2, 0, 'reference.png']]);
  assert.equal(saved.workbook.sheets[0].rows.length, 30);
  assert.equal(saved.workbook.sheets[1].rows.length, 2);
  assert.equal(saved.workbook.sheets[1].rows[1].cells[32], 'Beyond AF');
  const cardPreview = card(page, nodeId).getByRole('img', { name: 'Shoot budget table preview' });
  const shownSheet = cardPreview.locator('[data-preview-sheet]');
  await button(page, 'Back').click();
  await expect(shownSheet).toHaveCount(1);
  await expect(shownSheet).toHaveAttribute('data-preview-sheet', 'Sheet 2');
  await expect(shownSheet).toHaveAttribute('data-columns', '33');
  await card(page, nodeId).press('Enter');
  await expect(button(region(page), 'Sheet 2')).toHaveAttribute('aria-pressed', 'true');
  await button(region(page), 'Sheet 1').click();
  await expect(button(cell(page, 'A3'), 'Open reference.png').locator('img')).toBeVisible();
  await page.screenshot({ path: screenshot });
  await button(page, 'Back').click();
  await expect(cardPreview).toBeVisible();
  await expect(shownSheet).toHaveAttribute('data-preview-sheet', 'Sheet 1');
  await expect(card(page, nodeId).locator('.card-output-label:not(.card-input-label)').filter({ hasText: /^Data$/ })).toBeVisible();

  await chromeCommand(page, 'New node', 'Intelligent');
  await expect(page.getByText('2 objects · 0 links', { exact: true })).toBeVisible();
  const view = value(await call(page, 'view'));
  const intelligent = view.space.nodes.find(node => node.id !== nodeId);
  await chromeCommand(page, 'View', 'Data Links…');
  const links = page.getByRole('region', { name: 'Data Links' });
  await expect(links.getByLabel('Source port').locator('option', { hasText: 'Dataset · Data' })).toHaveCount(1);
  await links.getByLabel('Source port').selectOption(nodeId + ':rows');
  await links.getByLabel('Target port').selectOption(intelligent.id + ':context');
  await button(links, 'Connect').click();
  await expect(page.getByText('2 objects · 1 links', { exact: true })).toBeVisible();
  await button(links, 'Close links').click();
  const linkId = value(await call(page, 'view')).space.links[0].id;
  assert.deepEqual(value(await call(page, 'linkedDataset', { projectId, targetId: intelligent.id, linkId })), saved);
  await button(page, 'Fit all').click();
  await card(page, nodeId).press('Enter');
  await button(region(page), 'Sheet 2').click();
  await button(page, 'Back').click();
  await expect(shownSheet).toHaveAttribute('data-preview-sheet', 'Sheet 2');
  assert.deepEqual(value(await call(page, 'linkedDataset', { projectId, targetId: intelligent.id, linkId })), saved);

  await chromeCommand(page, 'New node', 'Dataset');
  await expect(page.getByText('3 objects · 1 links', { exact: true })).toBeVisible();
  const importId = value(await call(page, 'view')).space.nodes.find(node => node.id !== nodeId && node.id !== intelligent.id).id;
  await button(page, 'Fit all').click();
  await card(page, importId).press('Enter');
  await choose(app, xlsx);
  await button(region(page), 'Import').click();
  await button(page, 'Import workbook').click();
  await expect(region(page).getByLabel('Table name')).toHaveValue('shoot-workbook');
  await expect(cell(page, 'E2')).toContainText('=report, "draft"');
  await button(region(page), 'Sheet 2').click();
  await expect(cell(page, 'A2')).toContainText('Camera');
  await grid(page).press('Control+End');
  await expect(cell(page, 'AG2')).toHaveText('Beyond AF');
  await button(region(page), 'Close Sheet 2').click();
  const remove = page.getByRole('dialog', { name: 'Remove worksheet' });
  await button(remove, 'Cancel').click();
  await expect(button(region(page), 'Sheet 2')).toBeVisible();
  await button(region(page), 'Close Sheet 2').click();
  await button(remove, 'Remove sheet').click();
  await expect(button(region(page), 'Sheet 2')).toHaveCount(0);
  await expect(button(region(page), 'Close Sheet 1')).toBeDisabled();
  await button(page, 'Undo').click();
  await expect(button(region(page), 'Sheet 2')).toBeVisible();
  await choose(app, tsvSource);
  await button(region(page), 'Import').click();
  await expect(preview(page).getByLabel('Delimiter')).toHaveValue('tab');
  await button(preview(page), 'Replace table').click();
  await expect(region(page).getByLabel('Table name')).toHaveValue('shoot-list');
  await expect(cell(page, 'A2')).toHaveText('Boom');
} finally {
  await app.close();
}

app = await launch();
try {
  const page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await button(page, 'Shoot Dataset').click();
  await expect(page.getByText('3 objects · 1 links', { exact: true })).toBeVisible();
  const restored = value(await call(page, 'datasetWorkbook', { projectId, nodeId }));
  assert.deepEqual(restored, saved);
  await expect(card(page, nodeId).locator('[data-preview-sheet]')).toHaveAttribute('data-preview-sheet', 'Sheet 2');

  const space = await page.locator('.react-flow').boundingBox();
  assert.ok(space);
  const cdp = await page.context().newCDPSession(page);
  try {
    const point = { x: Math.round(space.x + 96), y: Math.round(space.y + 96) };
    const data = { items: [], files: [source, tsvSource, xlsx], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.send('Input.dispatchDragEvent', { type, ...point, data });
    }
    await expect(page.getByText('6 objects · 1 links', { exact: true })).toBeVisible();
  } finally {
    await cdp.detach();
  }
  const spaceView = value(await call(page, 'view'));
  const destination = spaceView.space.nodes.find(node => node.id !== nodeId && node.content.typeId === 'forge.dataset');
  const intelligent = spaceView.space.nodes.find(node => node.content.typeId === 'forge.intelligent');
  assert.ok(destination && intelligent);
  const workbook = async () => value(await call(page, 'datasetWorkbook', { projectId, nodeId: destination.id })).workbook;
  async function connect(sourceId, targetId, linkCount) {
    await chromeCommand(page, 'View', 'Data Links…');
    const panel = page.getByRole('region', { name: 'Data Links' });
    await panel.getByLabel('Source port').selectOption(sourceId + (sourceId === intelligent.id ? ':data' : ':file'));
    await panel.getByLabel('Target port').selectOption(targetId + ':data');
    await button(panel, 'Connect').click();
    await expect(page.getByText('6 objects · ' + linkCount + ' links', { exact: true })).toBeVisible();
    await button(panel, 'Close links').click();
  }
  const beforeLink = await workbook();
  for (const [index, format] of ['csv', 'tsv', 'xlsx'].entries()) {
    const file = spaceView.space.nodes.find(node => node.content.asset?.format === format);
    assert.ok(file);
    await connect(file.id, destination.id, index + 2);
  }
  const combined = await workbook();
  assert.deepEqual(combined.sheets.slice(0, beforeLink.sheets.length), beforeLink.sheets);
  assert.ok(combined.sheets.find(sheet => sheet.name === 'shoot-costs').rows.some(row => row.cells[0] === 'Changed after preview'));
  assert.ok(combined.sheets.find(sheet => sheet.name === 'shoot-list').rows.some(row => row.cells[0] === 'Boom'));
  assert.ok(combined.sheets.some(sheet => sheet.name === 'Sheet 1 (2)'));
  assert.ok(combined.sheets.find(sheet => sheet.name === 'Sheet 2').rows.some(row => row.cells[32] === 'Beyond AF'));
  const importedSheets = combined.sheets.slice(beforeLink.sheets.length);
  assert.equal(importedSheets.length, 4);
  const connected = value(await call(page, 'view'));
  assert.deepEqual(
    Object.values(connected.datasetSheetSources[destination.id]),
    importedSheets.map(sheet => sheet.sourceLinkId),
  );
  await button(page, 'Fit all').click();
  await card(page, destination.id).press('Enter');
  const tabs = page.getByRole('group', { name: 'Worksheets', exact: true });
  for (const sheet of importedSheets) {
    await expect(button(tabs, sheet.name)).toHaveAttribute('title', 'Linked worksheet');
    await expect(button(tabs, 'Close ' + sheet.name)).toHaveCount(0);
  }
  await expect(button(tabs, 'Close ' + beforeLink.sheets[0].name)).toBeEnabled();
  const protectedRemoval = await call(page, 'apply', { projectId, baseRevision: connected.revision,
    operationId: crypto.randomUUID(),
    change: { kind: 'editDataset', id: destination.id, edit: { kind: 'removeSheet', sheet: beforeLink.sheets.length } },
  });
  assert.equal(protectedRemoval.error.code, 'INVALID_INPUT');
  assert.deepEqual(await workbook(), combined);
  await button(page, 'Back').click();
  await button(page, 'Undo').click();
  await expect(page.getByText('6 objects · 3 links', { exact: true })).toBeVisible();
  assert.equal((await workbook()).sheets.length, combined.sheets.length - 2);
  await button(page, 'Redo').click();
  await expect(page.getByText('6 objects · 4 links', { exact: true })).toBeVisible();
  assert.deepEqual(await workbook(), combined);

  await connect(intelligent.id, destination.id, 5);
  await button(page, 'Fit all').click();
  await card(page, intelligent.id).press('Enter');
  const model = page.getByRole('region', { name: 'Intelligent context' });
  await model.getByLabel('Result destination').selectOption(destination.id);
  await model.getByLabel('Model request').fill('List the reviewed source in a table.');
  await model.getByRole('checkbox', { name: /Include @Dataset/ }).check();
  await button(model, 'Review context').click();
  await button(model, 'Send').click();
  await button(model, 'Save result and fill Dataset').click();
  await expect(model.getByText('Saved to project', { exact: true })).toBeVisible();
  const filled = await workbook();
  assert.deepEqual(filled.sheets.slice(0, -1), combined.sheets);
  const written = filled.sheets.at(-1);
  assert.equal(written.name, 'Intelligent');
  assert.deepEqual(written.columns.map(column => column.name), ['Source', 'Kind', 'Bytes']);
  assert.deepEqual(written.rows[0].cells.slice(0, 2), ['Dataset', 'datasetRows']);
  assert.ok(Number(written.rows[0].cells[2]) > 0);
  await button(page, 'Back').click();
  await chromeCommand(page, 'New node', 'Palette');
  await expect(page.getByText('7 objects · 5 links', { exact: true })).toBeVisible();
  const palette = value(await call(page, 'view')).space.nodes.find(node => node.content.typeId === 'forge.palette');
  await button(page, 'Fit all').click();
  await card(page, palette.id).press('Enter');
  await expect(page.getByRole('combobox', { name: 'Colors', exact: true })).toHaveCSS('border-top-width', '0px');
  await button(page, 'Back').click();
  const current = value(await call(page, 'view'));
  const csvSheet = importedSheets.find(sheet => sheet.name === 'shoot-costs');
  await chromeCommand(page, 'View', 'Data Links…');
  const panel = page.getByRole('region', { name: 'Data Links' });
  const file = current.space.nodes.find(node => node.content.asset?.format === 'csv');
  await panel.getByRole('listitem').filter({ hasText: file.label + ' · Data → Dataset · Data' })
    .getByRole('button', { name: 'Remove link' }).click();
  await expect(page.getByText('7 objects · 4 links', { exact: true })).toBeVisible();
  await button(panel, 'Close links').click();
  await button(page, 'Fit all').click();
  await card(page, destination.id).press('Enter');
  await expect(button(tabs, 'Close ' + csvSheet.name)).toBeEnabled();
  await expect(button(tabs, 'Close ' + importedSheets.at(-1).name)).toHaveCount(0);
  await expect(button(tabs, 'Intelligent')).toBeVisible();
} finally {
  await app.close();
}

const sha = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const evidence = { outcome: 'PASS', run, screenshot, csvSha256: await sha(csv), tsvSha256: await sha(tsv),
  xlsxSha256: await sha(xlsx), coreSha256: await sha(coreExecutable),
  typedImport: true, keyboardAndPaste: true, hoverAndSelection: true, resized: true, attachmentReadback: true,
  menuAndAttachmentClipboard: true, dragAndDrop: true, singleAttachmentAndUndo: true, borderlessAndSilentExport: true,
  multiSheetRoundTrip: true, completeLinkOutput: true, reopened: true,
  blankAfterClear: true, disjointAndPointerSelection: true, autoFillWithUndo: true,
  wheelModifiers: true, worksheetRemoval: true, expandedColumns: true,
  canvasTableInputs: true, fileLinkedSheetsProtected: true, disconnectUnlocksSheet: true, intelligentTableWrite: true, borderlessPaletteSelect: true };
await writeFile(path.join(run, 'observations.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify(evidence, null, 2));
