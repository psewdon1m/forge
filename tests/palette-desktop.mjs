import { chromeCommand, expectNoticeDetail } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'palette-'));
const directory = path.join(run, 'Palette qualification');
const profile = path.join(run, 'Profile');

async function launch() {
  const app = await _electron.launch({
    executablePath, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile },
  });
  await app.evaluate(({ dialog }, locations) => {
    globalThis.palettePicker = [];
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false, filePaths: options.properties.includes('openDirectory')
        ? [options.title === 'Choose where to create the project folder' ? locations.parent : locations.project] : globalThis.palettePicker,
    });
  }, { parent: run, project: directory });
  return app;
}

let app = await launch();
try {
  let page = await app.firstWindow();
  const plates = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const solids = [[19, 13, '#ff0000'], [641, 317, '#0000ff'], [37, 23, '#00ff0000']];
    const png = () => canvas.toDataURL('image/png').split(',')[1];
    const images = solids.map(([width, height, color]) => {
      canvas.width = width;
      canvas.height = height;
      context.fillStyle = color;
      context.fillRect(0, 0, width, height);
      return png();
    });
    canvas.width = 420;
    canvas.height = 24;
    let x = 0;
    for (let index = 1; index <= 20; index++) {
      context.fillStyle = `rgb(${index * 47 % 256}, ${index * 103 % 256}, ${index * 59 % 256})`;
      context.fillRect(x, 0, 2 * index, canvas.height);
      x += 2 * index;
    }
    return [...images, png()];
  });
  const files = ['red.png', 'blue.png', 'transparent.png', 'stripes.png'].map(name => path.join(run, name));
  await Promise.all(files.map((file, index) => writeFile(file, Buffer.from(plates[index], 'base64'))));

  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const call = (method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  const value = reply => { assert.equal(reply.ok, true, JSON.stringify(reply.error)); return reply.value; };
  const view = () => call('view').then(value);
  const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
  const controls = () => page.getByRole('region', { name: 'Palette analysis', exact: true });
  const result = () => page.getByRole('region', { name: 'Palette result', exact: true });
  const select = () => controls().getByLabel('Colors', { exact: true });
  const back = () => button('Back').click();
  async function open(id) {
    await button('Fit all').click();
    await card(id).press('Enter');
  }

  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Palette qualification');
  await button('Create project').click();
  for (const [kind, count] of [['Gallery', 1], ['Palette', 2], ['Intelligent', 3]]) {
    await chromeCommand(page, 'Add object', 'Add ' + kind);
    await expect(page.getByText(count + ' objects · 0 links', { exact: true })).toBeVisible();
  }
  const created = await view();
  const gallery = created.space.nodes.find(node => node.content.typeId === 'forge.gallery');
  const palette = created.space.nodes.find(node => node.content.typeId === 'forge.palette');
  const intelligent = created.space.nodes.find(node => node.content.typeId === 'forge.intelligent');
  const target = { projectId: created.space.projectId, targetId: palette.id };
  const status = () => call('paletteStatus', target).then(value);
  async function waitForPalette(colors, itemCount) {
    await expect.poll(async () => {
      const current = await status();
      return [current.state, current.latest?.colors, current.latest?.itemCount];
    }, { timeout: 15000 }).toEqual(['current', colors, itemCount]);
    return (await status()).latest;
  }
  async function link(source, receiver, label) {
    await chromeCommand(page, 'View', 'Data Links…');
    const links = page.getByRole('region', { name: 'Data Links' });
    await links.getByLabel('Source port').selectOption(source);
    await links.getByLabel('Target port').selectOption(receiver);
    await button('Connect', links).click();
    await expect(links.getByText(label, { exact: true })).toBeVisible();
    await button('Close links', links).click();
  }
  async function importImages(paths) {
    await open(gallery.id);
    await app.evaluate((_electron, paths) => { globalThis.palettePicker = paths; }, paths);
    await button('Import media').click();
    await expectNoticeDetail(page, 'Import', 'success', 'Imported ' + paths.length + ' of ' + paths.length + ' files.');
    await back();
  }

  await open(palette.id);
  await expect(controls().getByText('Connect an image, video, or Gallery in Space.')).toBeVisible();
  assert.deepEqual(await select().locator('option').allTextContents(), ['2', '4', '6', '8', '10', '12', '14', '16', '18', '20']);
  await select().selectOption('2');
  await expect(select()).toHaveValue('2');
  await expect(controls().getByRole('button')).toHaveCount(0);
  await back();
  await link(gallery.id + ':images', palette.id + ':images', 'Gallery · Visuals → Palette · Media');
  await link(palette.id + ':palette', intelligent.id + ':context', 'Palette · palette → Intelligent · context');
  const graph = await view();
  const outgoing = graph.space.links.find(link => link.source.nodeId === palette.id);
  assert.equal(outgoing.dataType, 'ColorPalette');
  const empty = await waitForPalette(2, 0);
  assert.deepEqual(empty.aggregate, []);

  await importImages([files[2]]);
  const transparent = await waitForPalette(2, 1);
  assert.equal(transparent.transparentCount, 1);
  assert.deepEqual(transparent.aggregate, []);
  await importImages(files.slice(0, 2));
  const even = await waitForPalette(2, 3);
  assert.deepEqual(even.aggregate, [{ hex: '#0000FF', basisPoints: 5000 }, { hex: '#FF0000', basisPoints: 5000 }]);
  const perFile = value(await call('paletteFiles', { ...target, resultId: even.id, offset: 0, limit: 3 }));
  assert.deepEqual(perFile.files.map(file => file.swatches.map(swatch => swatch.basisPoints)), [[], [10000], [10000]]);

  const consumer = { projectId: target.projectId, targetId: intelligent.id, provider: 'forge-test', model: 'context-v1',
    outputTokens: 512, prompt: 'Review these swatches.', selections: [{ linkId: outgoing.id, nodeId: palette.id, pick: { kind: 'palette' } }] };
  async function verifyOutput(summary) {
    const reviewed = value(await call('modelReview', consumer));
    assert.equal(reviewed.materials.length, 1);
    const [material] = reviewed.materials;
    assert.equal(material.manifest.itemId, summary.id);
    assert.equal(material.manifest.revision, summary.resultDigest);
    assert.deepEqual(JSON.parse(material.text), { swatches: summary.aggregate, itemCount: summary.itemCount });
    return reviewed;
  }
  const initialReview = await verifyOutput(even);

  await open(palette.id);
  await expect(result().getByText('50.00%', { exact: true })).toHaveCount(2);
  const blue = result().getByRole('listitem').filter({ hasText: '#0000FF' });
  await expect(blue.getByText('0, 0, 255', { exact: true })).toBeVisible();
  await expect(blue.getByText('100%, 100%, 0%, 0%', { exact: true })).toBeVisible();
  await expect(blue.locator('.palette-color')).toHaveCSS('border-top-width', '0px');
  await back();

  await importImages([files[3]]);
  const changedSource = await waitForPalette(2, 4);
  assert.notEqual(changedSource.source.revision, even.source.revision);
  assert.notEqual(changedSource.resultDigest, even.resultDigest);
  const staleReview = await call('modelSend', { ...consumer, planId: initialReview.id, approveSite: false });
  assert.equal(staleReview.error.code, 'SOURCE_CHANGED');
  await verifyOutput(changedSource);
  await open(palette.id);
  await select().selectOption('20');
  await expect(select()).toHaveValue('20');
  const wide = await waitForPalette(20, 4);
  assert.equal(wide.aggregate.length, 20);
  assert.equal(wide.aggregate.reduce((sum, swatch) => sum + swatch.basisPoints, 0), 10000);
  assert.notEqual(wide.resultDigest, changedSource.resultDigest);
  const swatches = () => result().getByRole('listitem');
  const scroll = () => result().getByRole('region', { name: 'Palette colors', exact: true });
  const sorted = [...wide.aggregate].sort((a, b) => b.basisPoints - a.basisPoints);
  const plainBand = () => result().locator('.palette-distribution');
  const proportional = (band, colors) => band.evaluate((element, shares) => {
    const bounds = element.getBoundingClientRect();
    const segments = [...element.children].map(segment => segment.getBoundingClientRect());
    return segments.length === shares.length && segments.every((segment, index) =>
      Math.abs(segment.width - bounds.width * shares[index] / 10000) < 1 &&
      Math.abs(segment.left - (segments[index - 1]?.right ?? bounds.left)) < 1) &&
      Math.abs(segments.at(-1).right - bounds.right) < 1;
  }, colors.map(swatch => swatch.basisPoints).sort((a, b) => b - a));
  async function checkColors() {
    await expect(swatches()).toHaveCount(20);
    assert.deepEqual(await swatches().locator('code').allTextContents(),
      sorted.map(swatch => swatch.hex));
    await expect(plainBand().locator('span')).toHaveCount(20);
    assert.ok(await proportional(plainBand(), wide.aggregate));
    assert.ok(await plainBand().evaluate(element => {
      const band = element.getBoundingClientRect();
      const cards = element.nextElementSibling.getBoundingClientRect();
      const style = getComputedStyle(element);
      return band.height > 0 && band.bottom < cards.top && Math.abs(band.left - cards.left) < 1 &&
        Math.abs(band.width - cards.width) < 1 && style.borderWidth === '0px' &&
        element.textContent === '' && !element.querySelector('[title]');
    }));
  }
  const fits = () => result().locator('.palette-swatches').evaluate(grid => {
    const pane = grid.closest('.plain-content');
    const scroller = grid.parentElement;
    const area = scroller.getBoundingClientRect();
    const cards = [...grid.children].filter(card => {
      const bounds = card.getBoundingClientRect();
      return bounds.top >= area.top - 1 && bounds.bottom <= area.bottom + 1;
    });
    const top = cards[0].getBoundingClientRect().top;
    const style = getComputedStyle(pane);
    return {
      firstRow: cards.filter(card => Math.abs(card.getBoundingClientRect().top - top) < 1).length,
      secondRow: cards.filter(card => Math.abs(card.getBoundingClientRect().top - top) >= 1).length,
      hiddenScrollbar: style.scrollbarWidth === 'none' && style.overflowY === 'clip' &&
        getComputedStyle(scroller).scrollbarWidth === 'none' && scroller.scrollHeight > scroller.clientHeight,
      allFit: cards.every(card => {
        const bounds = card.getBoundingClientRect();
        const values = card.querySelector('.palette-color-values').getBoundingClientRect();
        const color = card.querySelector('.palette-color').getBoundingClientRect();
        return Math.abs(bounds.width / bounds.height - 3 / 4) < .01 && color.height > 0 &&
          bounds.left >= area.left - 1 && bounds.right <= area.right + 1 &&
          bounds.top >= area.top - 1 && bounds.bottom <= area.bottom + 1 && values.bottom <= bounds.bottom;
      }),
    };
  });
  const expectedGrid = { firstRow: 4, secondRow: 4, hiddenScrollbar: true, allFit: true };
  await checkColors();
  await expect.poll(fits).toEqual(expectedGrid);
  const size = () => page.evaluate(() => [innerWidth, innerHeight]);
  const initialSize = await size();
  const resize = dimensions => app.evaluate(({ BrowserWindow }, [width, height]) =>
    BrowserWindow.getAllWindows()[0].setContentSize(width, height), dimensions);
  await resize([640, 520]);
  await expect.poll(size).toEqual([640, 520]);
  await expect.poll(fits).toEqual(expectedGrid);
  await resize(initialSize);
  await expect.poll(size).toEqual(initialSize);
  await expect(swatches().nth(8)).not.toBeInViewport();
  await scroll().hover();
  await page.mouse.wheel(0, 5000);
  await expect(swatches().last()).toBeInViewport();
  await expect.poll(() => scroll().evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await page.mouse.wheel(0, -5000);
  await expect.poll(() => scroll().evaluate(element => element.scrollTop)).toBe(0);
  await expect.poll(fits).toEqual(expectedGrid);
  await verifyOutput(wide);

  await back();
  const chart = () => card(palette.id).locator('.palette-distribution');
  await expect(chart().locator('span')).toHaveCount(20);
  assert.ok(await proportional(chart(), wide.aggregate));
  const originalChartHeight = await chart().evaluate(band => band.clientHeight);
  await card(palette.id).getByRole('button', { name: 'Resize Palette', exact: true }).press('Shift+ArrowDown');
  await expect.poll(() => chart().evaluate(band => band.clientHeight)).toBeGreaterThan(originalChartHeight + 15);
  assert.ok(await chart().evaluate(band => {
    const footer = band.closest('article').querySelector('.card-output-list');
    return band.getBoundingClientRect().bottom < footer.getBoundingClientRect().top &&
      [...band.children].every(column => column.clientHeight === band.clientHeight);
  }));
  const current = await view();
  assert.equal(JSON.parse(current.space.nodes.find(node => node.id === palette.id).content.payload).colors, 20);
  const invalid = await call('runPalette', { ...target, operationId: crypto.randomUUID(), baseRevision: current.revision, colors: 19 });
  assert.equal(invalid.error.code, 'INVALID_INPUT');
  const retry = await call('runPalette', { ...target, operationId: wide.id, baseRevision: wide.projectRevision, colors: wide.colors });
  assert.deepEqual(retry, { ok: true, value: wide });
  const stale = await call('runPalette', { ...target, operationId: crypto.randomUUID(), baseRevision: even.projectRevision, colors: 2 });
  assert.equal(stale.error.code, 'REVISION_CONFLICT');
  const history = value(await call('paletteHistory', target));
  for (const id of [empty.id, transparent.id, even.id, changedSource.id, wide.id]) {
    assert.ok(history.some(entry => entry.summary.id === id));
  }

  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await button('Palette qualification', page.getByRole('region', { name: 'Recent projects' })).click();
  await expect(page.getByText('3 objects · 2 links', { exact: true })).toBeVisible();
  await button('Fit all').click();
  await expect(chart().locator('span')).toHaveCount(20);
  await open(palette.id);
  await expect(select()).toHaveValue('20');
  await checkColors();
  await expect.poll(fits).toEqual(expectedGrid);
  assert.deepEqual(await waitForPalette(20, 4), wide);
  await verifyOutput(wide);

  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const screenshot = await app.evaluate(async ({ BrowserWindow }) => {
    const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    return image.toPNG().toString('base64');
  });
  assert.ok(screenshot.length > 1000);
  await writeFile(path.join(run, 'palette.png'), Buffer.from(screenshot, 'base64'));
  await back();
  await chromeCommand(page, 'Add object', 'Add Dataset');
  await chromeCommand(page, 'Add object', 'Add checklist');
  await expect(page.getByText('5 objects · 2 links', { exact: true })).toBeVisible();
  const dataGraph = (await view()).space;
  const dataset = dataGraph.nodes.find(node => node.content.typeId === 'forge.dataset');
  const checklist = dataGraph.nodes.find(node => node.content.typeId === 'forge.checklist');
  const dataInput = dataset.id + ':data';
  await link(palette.id + ':palette', dataInput, 'Palette · palette → Dataset · Data');
  await link(checklist.id + ':completions', dataInput, 'Checklist · Data → Dataset · Data');
  const read = () => call('datasetWorkbook', { projectId: dataGraph.projectId, nodeId: dataset.id }).then(value);
  const rows = (book, name) => book.workbook.sheets.find(sheet => sheet.name === name).rows.map(row => row.cells);
  const paletteRows = summary => [...summary.aggregate].sort((left, right) => right.basisPoints - left.basisPoints).map(swatch => {
    const rgb = [1, 3, 5].map(offset => parseInt(swatch.hex.slice(offset, offset + 2), 16));
    const peak = Math.max(...rgb);
    const cmy = rgb.map(value => peak ? Math.round((peak - value) * 100 / peak) : 0);
    const cmyk = [...cmy, Math.round((255 - peak) * 100 / 255)];
    return [swatch.hex, rgb.join(', '), cmyk.map(value => value + '%').join(', '), (swatch.basisPoints / 100).toFixed(2)];
  });
  const firstBook = await read();
  assert.deepEqual(rows(firstBook, 'Palette'), paletteRows(wide));
  assert.deepEqual(rows(firstBook, 'Checklist'), []);
  assert.deepEqual(firstBook.workbook.sheets[1].columns.map(column => column.name), ['HEX', 'RGB', 'CMYK', 'Share (%)']);
  assert.deepEqual(firstBook.workbook.sheets[2].columns.map(column => column.name), ['Task', 'Status', 'Completed at (UTC)']);
  assert.deepEqual(firstBook.workbook.sheets.map(sheet => sheet.name), ['Sheet 1', 'Palette', 'Checklist']);
  await open(dataset.id);
  const grid = page.getByRole('grid', { name: 'Dataset cells', exact: true });
  await button('Palette').click();
  await expect(grid).toHaveAttribute('aria-readonly', 'true');
  await expect(grid.getByRole('gridcell', { name: 'D1', exact: true })).toHaveText('Share (%)');
  await expect(grid.getByRole('gridcell', { name: 'A2', exact: true })).toHaveText(paletteRows(wide)[0][0]);
  await grid.getByRole('gridcell', { name: 'A2', exact: true }).dblclick();
  await expect(grid.getByRole('textbox')).toHaveCount(0);
  await back();
  await expect(card(dataset.id).locator('[data-preview-sheet]')).toHaveAttribute('data-preview-sheet', 'Palette');

  await open(palette.id);
  await select().selectOption('4');
  const updated = await waitForPalette(4, 4);
  await expect(plainBand().locator('span')).toHaveCount(4);
  assert.ok(await proportional(plainBand(), updated.aggregate));
  await back();
  await expect(card(dataset.id).locator('[data-preview-sheet]')).toHaveAttribute('data-rows', '5');
  const updatedBook = await read();
  assert.notEqual(updatedBook.sourceRevision, firstBook.sourceRevision);
  assert.deepEqual(rows(updatedBook, 'Palette'), paletteRows(updated));
  assert.equal(updatedBook.workbook.sheets.length, 3);

  await open(checklist.id);
  const checklistEditor = card(checklist.id).getByRole('region', { name: 'Checklist tasks' });
  const newTask = checklistEditor.getByLabel('New task');
  for (const text of ['Check colors', 'Publish']) {
    await newTask.fill(text);
    await button('Add task', checklistEditor).click();
    await expect(checklistEditor.getByRole('checkbox', { name: text })).toBeVisible();
  }
  const completedTask = checklistEditor.getByRole('checkbox', { name: 'Check colors' });
  await completedTask.click();
  await expect(completedTask).toBeChecked();
  await newTask.press('Escape');
  const completed = value(await call('checklistCompletions', { projectId: dataGraph.projectId, nodeId: checklist.id, offset: 0, limit: 10 }));
  const occurredAt = completed.rows[0].completion.occurredAt;
  assert.deepEqual(rows(await read(), 'Checklist'), [['Check colors', 'Done', occurredAt], ['Publish', 'Not done', '']]);
  await open(dataset.id);
  await button('Checklist').click();
  await expect(grid.getByRole('gridcell', { name: 'C1', exact: true })).toHaveText('Completed at (UTC)');
  await expect(grid.getByRole('gridcell', { name: 'B2', exact: true })).toHaveText('Done');
  await expect(grid.getByRole('gridcell', { name: 'C2', exact: true })).toHaveText(occurredAt);
  await expect(grid.getByRole('gridcell', { name: 'C3', exact: true })).toHaveText('');
  await back();
  const previewCheck = card(checklist.id).getByRole('list', { name: 'Checklist preview' }).getByRole('checkbox', { name: 'Check colors' });
  await previewCheck.click();
  await expect(previewCheck).not.toBeChecked();
  await expect.poll(async () => rows(await read(), 'Checklist')[0]).toEqual(['Check colors', 'Not done', '']);
  await open(dataset.id);
  await expect(grid.getByRole('gridcell', { name: 'B2', exact: true })).toHaveText('Not done');
  await button('Sheet 1').click();
  await expect(grid).not.toHaveAttribute('aria-readonly', 'true');
  await back();
  await link(dataset.id + ':rows', intelligent.id + ':context', 'Dataset · Data → Intelligent · context');
  const outputLink = (await view()).space.links.find(link => link.source.nodeId === dataset.id);
  const linkedBook = value(await call('linkedDataset', {
    projectId: dataGraph.projectId, targetId: intelligent.id, linkId: outputLink.id,
  }));
  assert.deepEqual(linkedBook, await read());

  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    outcome: 'PASS', platform: process.platform, emptyAndTransparent: true, allEvenOptions: true,
    updatesOnSpaceAndInPlain: true, rgbCmykAndShare: true, twentyAdjacentProportionalColumns: true, proportionalBandAboveCards: true,
    twoVisibleRowsOfFour: true, swatchAspectRatio: '3:4', noScrollbarAtMinimumWindow: true, allTwentyColorsReachableByScrolling: true,
    downstreamSwatchesMatch: true, rejectsStaleConsumerReview: true, restartPreservedResults: true,
    liveDatasetPalette: true, liveDatasetChecklist: true, savedSheetStillEditable: true,
    colors: wide.aggregate, sourceRevision: wide.source.revision, resultDigest: wide.resultDigest, algorithm: wide.algorithm,
  }, null, 2) + '\n');
  console.log('Live Palette, Space distribution, downstream output and restart PASS. Evidence: ' + run);
} finally {
  await app.close();
}
