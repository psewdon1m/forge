import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, isolateClipboard } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'canvas-interactions-'));
const title = 'Canvas interactions';
async function launch() {
  const app = await _electron.launch({ executablePath: electron, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') } });
  await isolateClipboard(app);
  await app.evaluate(({ dialog }, run) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [run] });
  }, run);
  const window = await app.browserWindow(await app.firstWindow());
  try {
    await window.evaluate(browserWindow => {
      browserWindow.webContents.setBackgroundThrottling(false);
      browserWindow.setSize(1280, 900);
    });
  } finally {
    await window.dispose();
  }
  return app;
}
let app = await launch();
try {
  let page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  const ui = (name, input) => page.evaluate(([name, input]) => window.forge.project[name](input), [name, input]);
  const get = async (name, input) => {
    const reply = await ui(name, input);
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value;
  };
  const view = () => get('view');
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill(title);
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await chromeCommand(page, 'New node', 'Schematic');
  await chromeCommand(page, 'New node', 'Pipeline');
  const { space } = await view();
  const projectId = space.projectId;
  const ids = Object.fromEntries(space.nodes.filter(node => node.content.typeId).map(node => [node.content.typeId, node.id]));
  const schemeId = ids['forge.scheme'];
  const pipelineId = ids['forge.pipeline'];
  const payload = async id => JSON.parse((await view()).space.nodes.find(node => node.id === id).content.payload);
  const doc = async id => id === schemeId ? payload(id) : (await payload(id)).canvas;
  const camera = id => get('plainViewport', { projectId, nodeId: id });
  async function open(id, name) {
    await expect(page.getByRole('button', { name: 'Import files', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Fit all', exact: true }).click();
    await page.locator(`[aria-label="Space canvas"] .react-flow__node[data-id="${id}"]`).press('Enter');
    const canvas = page.getByLabel(`${name} canvas`, { exact: true });
    await expect(canvas).toBeVisible();
    return canvas;
  }
  const reset = () => page.getByRole('button', { name: 'Reset view', exact: true }).click();
  const back = () => page.getByRole('button', { name: 'Back', exact: true }).click();
  const status = name => page.locator('.statusbar').and(page.getByLabel(name + ' status', { exact: true }));
  async function checkZoom(name, canvas) {
    const bar = status(name);
    await expect(page.locator('.statusbar')).toHaveCount(1);
    const level = bar.getByLabel('Zoom level', { exact: true });
    const zoom = () => canvas.locator('.react-flow__viewport').evaluate(el =>
      Math.round(new DOMMatrix(getComputedStyle(el).transform).a * 100) + '%');
    await expect(level).toHaveText('100%');
    await bar.getByRole('button', { name: 'Zoom in', exact: true }).click();
    await expect(level).not.toHaveText('100%');
    await expect(level).toHaveText(await zoom());
    await bar.getByRole('button', { name: 'Zoom out', exact: true }).click();
    await expect(level).toHaveText('100%');
  }
  const card = (canvas, id) => canvas.locator(`.react-flow__node[data-id="${id}"]`);
  const center = async locator => {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    assert.ok(box);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  async function at(canvas, x, y) {
    const box = await canvas.boundingBox();
    assert.ok(box);
    return { x: box.x + x, y: box.y + y };
  }
  async function drag(from, to) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 9 });
    await page.mouse.up();
  }
  async function moveThroughGroupBoundary(canvas, canvasId, groupId, memberId, handle) {
    const frame = await card(canvas, groupId).locator('.space-group').boundingBox();
    assert.ok(frame);
    const start = await center(handle);
    const outside = { x: start.x, y: frame.y + frame.height + 42 };
    const members = async () => (await doc(canvasId)).groups.find(group => group.id === groupId).members;
    assert.ok((await members()).includes(memberId));
    await drag(start, outside);
    await expect.poll(members).not.toContain(memberId);
    await drag(await center(handle), start);
    await expect.poll(members).toContain(memberId);
  }
  const menuItem = (menu, item) => page.getByRole('menu', { name: menu, exact: true }).getByRole('menuitem', { name: item, exact: true });
  const mapNode = (name, id) => page.getByRole('group', { name: name + ' minimap', exact: true }).locator(`[data-node-id="${id}"]`);
  async function openColors() {
    await menuItem('Object actions', 'Color').click();
    return page.getByRole('menu', { name: 'Object color' });
  }
  const swatch = (menu, name) => menu.getByRole('menuitemradio', { name, exact: true });
  async function color(target, name) {
    await target.click({ button: 'right' });
    await swatch(await openColors(), name).click();
  }
  async function clickArrow(arrow, options) {
    const point = await arrow.locator('.arrow-line').evaluate(line => {
      const midpoint = line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(line.getScreenCTM());
      return { x: midpoint.x, y: midpoint.y };
    });
    await page.mouse.click(point.x, point.y, options);
  }
  async function checkArrowColor(arrow, mini, color) {
    await expect(arrow.locator('svg').first()).toBeVisible();
    await expect(arrow.locator('.arrow-line')).toHaveCSS('stroke', color);
    await expect(arrow.locator('marker path')).toHaveCSS('fill', color);
    await expect(mini).toHaveCSS('stroke', color);
  }
  async function right(canvas, x, y, item, menu) {
    const p = await at(canvas, x, y);
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await menuItem(menu, item).click();
  }
  async function pan(canvas, id, from) {
    const revision = (await view()).revision;
    await canvas.focus();
    await page.keyboard.down('Space');
    try {
      await expect(canvas).toHaveAttribute('data-space-pan', 'true');
      await drag(from, { x: from.x + 102, y: from.y + 61 });
    } finally { await page.keyboard.up('Space'); }
    await expect(canvas).not.toHaveAttribute('data-space-pan', 'true');
    await expect.poll(async () => (await camera(id))?.x).toBeGreaterThan(90);
    const afterDrag = await camera(id);
    await canvas.focus();
    await page.keyboard.down('Space');
    try {
      await expect(canvas).toHaveAttribute('data-space-pan', 'true');
      await page.mouse.wheel(-24, -39);
      await expect.poll(async () => (await camera(id))?.x).toBeCloseTo(afterDrag.x + 24);
      const afterWheel = await camera(id);
      assert.equal(afterWheel.zoom, afterDrag.zoom, 'Space and two-axis scroll should pan without zooming');
      assert(Math.abs(afterWheel.y - afterDrag.y - 39) < 0.1);
    } finally { await page.keyboard.up('Space'); }
    await expect(canvas).not.toHaveAttribute('data-space-pan', 'true');
    assert.equal((await view()).revision, revision, 'Panning does not create a graph revision');
    return camera(id);
  }

  const apply = async change => get('apply', {
    projectId, operationId: crypto.randomUUID(), baseRevision: (await view()).revision, change,
  });
  const spaceJunction = crypto.randomUUID();
  const spaceArrow = crypto.randomUUID();
  const note = crypto.randomUUID();
  const button = crypto.randomUUID();
  await apply({ kind: 'add', node: { id: note, label: 'Source text', position: { x: 80, y: 600 }, content: { kind: 'note', text: 'Text' } } });
  await apply({ kind: 'add', node: { id: button, label: 'Source signal', position: { x: 80, y: 700 },
    content: { kind: 'portal', typeId: 'forge.signal-button', schemaVersion: 1, plainId: crypto.randomUUID(), payload: '{}' } } });
  await apply({ kind: 'addConnected', id: crypto.randomUUID(),
    node: { id: spaceJunction, label: 'Junction', position: { x: 420, y: 650 }, size: { width: 36, height: 24 },
      content: { kind: 'portal', typeId: 'forge.junction', schemaVersion: 1, plainId: crypto.randomUUID(), payload: '"TextContent"' } },
    source: { nodeId: note, portId: 'text' }, target: { nodeId: spaceJunction, portId: 'in' } });
  await apply({ kind: 'add', node: { id: spaceArrow, label: 'Straight arrow', position: { x: 630, y: 650 },
    size: { width: 160, height: 64 }, content: { kind: 'portal', typeId: 'forge.space.arrow', schemaVersion: 1,
      plainId: crypto.randomUUID(), payload: JSON.stringify({ kind: 'straight', points: [{ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 }] }) } } });
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  const spaceCanvas = page.getByLabel('Space canvas', { exact: true });
  await reset();
  await expect(status('Space')).toContainText('6 objects · 1 links');
  await checkZoom('Space', spaceCanvas);
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const spaceRouter = card(spaceCanvas, spaceJunction);
  const spaceLabel = spaceRouter.locator('.junction-label');
  await expect(spaceLabel).toHaveText('TextContent');
  assert.ok(await spaceLabel.evaluate(label => {
    const text = label.getBoundingClientRect();
    const junction = label.closest('.junction-card').getBoundingClientRect();
    return text.left > junction.left && text.right < junction.right;
  }));
  await drag(await center(card(spaceCanvas, button).locator('.react-flow__handle.source')),
    await center(spaceRouter.locator('.react-flow__handle.target')));
  await expect(spaceLabel).toHaveText('Signal');
  const spaceArrowCard = card(spaceCanvas, spaceArrow).locator('.arrow-card');
  assert.deepEqual(await spaceArrowCard.evaluate(element => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return [.5, .15].map(y => element.contains(document.elementFromPoint(left + width / 2, top + height * y)));
  }), [true, false], 'Only the visible arrow and its immediate tolerance capture the pointer');
  const routerCard = spaceRouter.locator('.junction-card');
  await color(spaceArrowCard, 'Red');
  await checkArrowColor(spaceArrowCard, mapNode('Space', spaceArrow), 'rgb(164, 59, 52)');
  await color(routerCard, 'Blue');
  await expect(routerCard).toHaveAttribute('data-space-color', 'blue');
  await routerCard.click();
  await spaceArrowCard.click({ modifiers: ['Shift'] });
  await expect(spaceRouter).toHaveClass(/\bselected\b/);
  await expect(card(spaceCanvas, spaceArrow)).toHaveClass(/\bselected\b/);
  await spaceArrowCard.click({ button: 'right' });
  const spaceColors = await openColors();
  await expect(spaceColors.getByRole('menuitemradio', { checked: true })).toHaveCount(0);
  const colorRevision = (await view()).revision;
  await swatch(spaceColors, 'Green').click();
  await checkArrowColor(spaceArrowCard, mapNode('Space', spaceArrow), 'rgb(46, 104, 66)');
  await expect(mapNode('Space', spaceJunction)).toHaveAttribute('data-space-color', 'green');
  assert.equal((await view()).revision, colorRevision + 1);
  await chromeCommand(page, 'Edit', 'Undo');
  await checkArrowColor(spaceArrowCard, mapNode('Space', spaceArrow), 'rgb(164, 59, 52)');
  await expect(routerCard).toHaveAttribute('data-space-color', 'blue');
  const originalNote = card(spaceCanvas, note).locator('.note-card');
  await originalNote.locator('.card-body').getByText('Text', { exact: true }).dblclick();
  await originalNote.getByRole('textbox', { name: 'Note text' }).fill('Text before duplication');
  assert.equal((await view()).space.nodes.find(node => node.id === note).content.text, 'Text');
  const noteBox = await originalNote.boundingBox();
  assert.ok(noteBox);
  await page.keyboard.down('Control');
  try {
    await drag({ x: noteBox.x + 4, y: noteBox.y + 8 }, { x: noteBox.x + 190, y: noteBox.y - 66 });
  } finally {
    await page.keyboard.up('Control');
  }
  await expect.poll(async () => (await view()).space.nodes.find(node => node.id !== note && node.content.kind === 'note')?.content.text)
    .toBe('Text before duplication');
  await spaceCanvas.focus();

  let scheme = await open(schemeId, 'Schematic');
  await reset();
  await expect(status('Schematic')).toContainText('0 objects · 0 links');
  await checkZoom('Schematic', scheme);
  const emptyScheme = await at(scheme, 860, 450);
  await page.mouse.dblclick(emptyScheme.x, emptyScheme.y);
  await drag(await center(menuItem('New node', 'Checklist')), await at(scheme, 130, 105));
  await expect.poll(async () => (await doc(schemeId)).elements.length).toBe(1);
  const checklist = (await doc(schemeId)).elements[0];
  await scheme.getByRole('textbox', { name: 'New task' }).fill('Verify text route');
  await scheme.getByRole('textbox', { name: 'New task' }).press('Enter');
  await expect.poll(async () => (await doc(schemeId)).elements[0].items?.[0]?.label).toBe('Verify text route');
  assert.deepEqual(checklist.position, { x: 130, y: 105 });
  await card(scheme, checklist.id).locator('.card-head').click({ button: 'right' });
  await menuItem('Object actions', 'Straight arrow').click();
  const end = await at(scheme, 480, 175);
  await page.mouse.click(end.x, end.y);
  await menuItem('Arrow target', 'Circle').click();
  await expect.poll(async () => (await doc(schemeId)).elements.length).toBe(3);
  let diagram = await doc(schemeId);
  const figure = diagram.elements.find(item => item.kind === 'ellipse');
  const arrow = diagram.elements.find(item => item.kind === 'arrow');
  assert.equal(arrow.arrow.from, checklist.id);
  assert.equal(arrow.arrow.to, figure.id);
  await expect(status('Schematic')).toContainText('3 objects · 1 links');

  await right(scheme, 40, 45, 'Group', 'Schematic actions');
  await drag(await at(scheme, 90, 80), await at(scheme, 695, 320));
  await expect.poll(async () => (await doc(schemeId)).groups?.length).toBe(1);
  const group = (await doc(schemeId)).groups[0];
  assert.ok(group.members.includes(checklist.id) && group.members.includes(figure.id));
  const border = card(scheme, group.id).locator('.space-group-top');
  await color(border, 'Teal');
  await expect(card(scheme, group.id).locator('.space-group')).toHaveCSS('border-top-color', 'rgb(25, 105, 108)');
  await expect(mapNode('Schematic', group.id)).toHaveCSS('stroke', 'rgb(25, 105, 108)');
  const shape = card(scheme, figure.id).locator('.scheme-shape');
  await color(shape, 'Blue');
  await expect(shape.locator('.scheme-figure')).toHaveCSS('stroke', 'rgb(49, 95, 155)');
  await expect(mapNode('Schematic', figure.id)).toHaveCSS('stroke', 'rgb(49, 95, 155)');
  await shape.click({ button: 'right' });
  await menuItem('Object actions', 'Reset color').click();
  await expect(mapNode('Schematic', figure.id)).not.toHaveAttribute('data-space-color', 'blue');
  await color(shape, 'Violet');
  const schemeArrow = card(scheme, arrow.id);
  await clickArrow(schemeArrow, { button: 'right' });
  await swatch(await openColors(), 'Amber').click();
  await checkArrowColor(schemeArrow, mapNode('Schematic', arrow.id), 'rgb(138, 88, 13)');
  await shape.click();
  await page.keyboard.down('Shift');
  try { await clickArrow(schemeArrow); } finally { await page.keyboard.up('Shift'); }
  await expect(card(scheme, figure.id)).toHaveClass(/\bselected\b/);
  await expect(schemeArrow).toHaveClass(/\bselected\b/);
  await clickArrow(schemeArrow, { button: 'right' });
  const schemeColors = await openColors();
  await expect(schemeColors.getByRole('menuitemradio', { checked: true })).toHaveCount(0);
  await swatch(schemeColors, 'Green').click();
  await checkArrowColor(schemeArrow, mapNode('Schematic', arrow.id), 'rgb(46, 104, 66)');
  await expect(mapNode('Schematic', figure.id)).toHaveAttribute('data-space-color', 'green');
  await border.click({ button: 'right' });
  await menuItem('Object actions', 'Rename group').click();
  await scheme.getByRole('textbox', { name: 'Group name' }).fill('Planning');
  await scheme.getByRole('textbox', { name: 'Group name' }).press('Enter');
  await expect.poll(async () => (await doc(schemeId)).groups?.[0].label).toBe('Planning');
  const start = await center(border);
  await drag(start, { x: start.x + 44, y: start.y + 40 });
  await expect.poll(async () => (await doc(schemeId)).groups[0].frame.position.x).toBeGreaterThan(group.frame.position.x);
  diagram = await doc(schemeId);
  const moved = diagram.elements.find(item => item.id === figure.id);
  assert.equal(moved.position.x - figure.position.x, diagram.groups[0].frame.position.x - group.frame.position.x);
  const groupAfter = diagram.groups[0].frame.position;
  const fromFigure = await center(card(scheme, figure.id));
  const target = { x: fromFigure.x + 35, y: fromFigure.y + 20 };
  await drag(fromFigure, target);
  const movedFigure = async () => (await doc(schemeId)).elements.find(item => item.id === figure.id).position;
  await expect.poll(async () => (await movedFigure()).x).toBeGreaterThan(moved.position.x);
  const position = await movedFigure();
  assert.equal(position.x, Math.round((moved.position.x + 35) / 16) * 16);
  assert.equal(position.y, Math.round((moved.position.y + 20) / 16) * 16);
  assert.deepEqual((await doc(schemeId)).groups[0].frame.position, groupAfter);
  await moveThroughGroupBoundary(scheme, schemeId, group.id, figure.id, shape);
  await border.click({ button: 'right' });
  await menuItem('Object actions', 'Copy').click();
  await right(scheme, 720, 430, 'Paste', 'Schematic actions');
  await expect.poll(async () => (await doc(schemeId)).groups.length).toBe(2);
  const copied = (await doc(schemeId)).groups[1];
  assert.ok(copied.members.every(id => !group.members.includes(id)));
  assert.equal(copied.color, 'teal');
  const textPort = (id, direction) => card(scheme, id).locator(`.react-flow__handle.${direction}[data-handleid="text"]`);
  await drag(await center(textPort(checklist.id, 'source')), await at(scheme, 780, 110));
  await expect(menuItem('Compatible nodes', 'Note')).toBeVisible();
  await expect(menuItem('Compatible nodes', 'Checklist')).toHaveCount(0);
  await menuItem('Compatible nodes', 'Junction').click();
  await expect.poll(async () => (await doc(schemeId)).elements.some(item => item.kind === 'junction')).toBe(true);
  const router = (await doc(schemeId)).elements.find(item => item.kind === 'junction');
  const routerOutput = card(scheme, router.id).locator('.react-flow__handle.source[data-handleid="junction"]');
  await expect(card(scheme, router.id).locator('.junction-label')).toHaveText('TextContent');
  for (const y of [110, 250]) {
    await drag(await center(routerOutput), await at(scheme, 885, y));
    await menuItem('Compatible nodes', 'Note').click();
    await expect.poll(async () => (await doc(schemeId)).lines.filter(link => link.from === router.id).length)
      .toBe(y === 110 ? 1 : 2);
  }
  await expect(scheme.locator('.note-linked-value')).toHaveText(['- [ ] Verify text route', '- [ ] Verify text route']);
  await card(scheme, checklist.id).getByRole('checkbox', { name: 'Verify text route' }).click();
  await expect(scheme.locator('.note-linked-value')).toHaveText(['- [x] Verify text route', '- [x] Verify text route']);
  const schemeCamera = await pan(scheme, schemeId, await center(card(scheme, figure.id)));
  await back();
  scheme = await open(schemeId, 'Schematic');
  await expect.poll(() => scheme.locator('.react-flow__viewport').evaluate(el => new DOMMatrix(getComputedStyle(el).transform).e)).toBeCloseTo(schemeCamera.x);
  await expect(mapNode('Schematic', group.id)).toHaveAttribute('data-space-color', 'teal');
  await expect(mapNode('Schematic', figure.id)).toHaveAttribute('data-space-color', 'green');
  await expect(mapNode('Schematic', arrow.id)).toHaveAttribute('data-space-color', 'green');
  await expect(scheme.locator('.note-linked-value')).toHaveText(['- [x] Verify text route', '- [x] Verify text route']);
  await back();

  const preview = await doc(pipelineId);
  const frame = { id: crypto.randomUUID(), kind: 'frame', position: { x: 30, y: 210 }, width: 320, height: 280,
    text: '', frame: { width: 128, height: 96 } };
  await get('apply', { projectId, operationId: crypto.randomUUID(), baseRevision: (await view()).revision,
    change: { kind: 'editEditorCanvas', id: pipelineId, document: { ...preview, elements: [...preview.elements, frame] } } });
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  const revertDrafts = page.getByRole('dialog', { name: 'Revert to Saved Project?' });
  if (await revertDrafts.isVisible()) {
    await revertDrafts.getByRole('button', { name: 'Revert project', exact: true }).click();
    await expect(revertDrafts).toHaveCount(0);
  }
  const pipeline = await open(pipelineId, 'Pipeline');
  await reset();
  await expect(status('Pipeline')).toContainText((preview.elements.length + 1) + ' objects · ' + preview.lines.length + ' links');
  await checkZoom('Pipeline', pipeline);
  const output = id => card(pipeline, id).locator('.react-flow__handle.source').first();
  const input = id => card(pipeline, id).locator('.react-flow__handle.target').first();
  const pipelineReady = () => expect(page.getByRole('button', { name: 'New node', exact: true })).toBeEnabled();
  const fromPort = async (port, x, y, item) => {
    await pipelineReady();
    await drag(await center(port), await at(pipeline, x, y));
    await menuItem('Compatible nodes', item).click();
  };
  await fromPort(output(frame.id), 410, 320, 'Junction');
  await expect.poll(async () => (await doc(pipelineId)).elements.some(item => item.kind === 'junction')).toBe(true);
  const junction = (await doc(pipelineId)).elements.find(item => item.kind === 'junction');
  await expect(card(pipeline, junction.id).locator('.junction-label')).toHaveText('Image');
  await fromPort(output(junction.id), 525, 170, 'Viewer · A');
  await expect.poll(async () => (await doc(pipelineId)).elements.some(item => item.kind === 'view')).toBe(true);
  const viewer = (await doc(pipelineId)).elements.find(item => item.kind === 'view');
  const image = card(pipeline, viewer.id).locator('.comparison-stage img');
  await expect.poll(() => image.evaluate(img => img.naturalWidth)).toBe(128);
  await fromPort(output(junction.id), 490, 560, 'Blur');
  await expect.poll(async () => (await doc(pipelineId)).lines.filter(link => link.from === junction.id).length).toBe(2);
  await fromPort(input(junction.id), 65, 575, 'Background');
  await expect.poll(async () => (await doc(pipelineId)).elements.some(item => item.kind === 'background')).toBe(true);
  const background = (await doc(pipelineId)).elements.find(item => item.kind === 'background');
  const routed = (await doc(pipelineId)).lines;
  assert.equal(routed.find(link => link.to === junction.id).from, background.id);
  assert.equal(routed.filter(link => link.from === junction.id && link.sourcePort === 'routed').length, 2);
  await expect(status('Pipeline')).toContainText((await doc(pipelineId)).elements.length + ' objects · ' + routed.length + ' links');
  const emptyPipeline = await at(pipeline, 395, 94);
  await page.mouse.dblclick(emptyPipeline.x, emptyPipeline.y);
  // Keep the output handle clear of the bottom-right minimap.
  const controlsOrigin = { x: 912, y: 300 };
  await drag(await center(menuItem('New node', 'Processing Controls')), await at(pipeline, controlsOrigin.x, controlsOrigin.y));
  await expect.poll(async () => (await doc(pipelineId)).elements.some(item => item.kind === 'processingControls')).toBe(true);
  const controls = (await doc(pipelineId)).elements.find(item => item.kind === 'processingControls');
  assert.deepEqual(controls.position, controlsOrigin);
  await pipelineReady();
  const controlsPort = await center(output(controls.id));
  assert.ok(await output(controls.id).evaluate((port, point) =>
    port.contains(document.elementFromPoint(point.x, point.y)), controlsPort), 'The drag must start on Controls out');
  await drag(controlsPort, await center(input(junction.id)));
  assert.deepEqual((await doc(pipelineId)).lines, routed, 'A controls source cannot replace the input of image branches');
  assert.equal((await image.evaluate(img => img.naturalWidth)), 128);
  const empty = await at(pipeline, 395, 94);
  await page.mouse.click(empty.x, empty.y, { button: 'right' });
  const context = page.getByRole('menu', { name: 'Pipeline actions' });
  await expect(context).toHaveCSS('scrollbar-width', 'none');
  await expect(context.getByRole('menuitem')).toHaveText(['Group', 'Paste']);
  await menuItem('Pipeline actions', 'Group').click();
  await drag(await at(pipeline, 382, 120), await at(pipeline, 920, 462));
  await expect.poll(async () => (await doc(pipelineId)).groups?.length).toBe(1);
  const stage = (await doc(pipelineId)).groups[0];
  assert.ok(stage.members.includes(junction.id) && stage.members.includes(viewer.id));
  await moveThroughGroupBoundary(pipeline, pipelineId, stage.id, viewer.id, card(pipeline, viewer.id).locator('.card-head'));
  await color(card(pipeline, stage.id).locator('.space-group-top'), 'Amber');
  await expect(card(pipeline, stage.id).locator('.space-group')).toHaveCSS('border-top-color', 'rgb(138, 88, 13)');
  await expect(mapNode('Pipeline', stage.id)).toHaveCSS('stroke', 'rgb(138, 88, 13)');
  await pipelineReady();
  const pipelineCamera = await pan(pipeline, pipelineId, await center(card(pipeline, viewer.id).locator('.card-head')));
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  await page.getByRole('region', { name: 'Recent projects' }).getByRole('button', { name: title, exact: true }).click();
  const restored = await open(pipelineId, 'Pipeline');
  await expect.poll(() => restored.locator('.react-flow__viewport').evaluate(el => new DOMMatrix(getComputedStyle(el).transform).e)).toBeCloseTo(pipelineCamera.x);
  assert.equal((await doc(pipelineId)).lines.filter(link => link.from === junction.id).length, 2);
  await expect(card(restored, stage.id).locator('.space-group-top')).toHaveCount(1);
  await expect(mapNode('Pipeline', stage.id)).toHaveAttribute('data-space-color', 'amber');
  console.log('Space and Schematic arrow colors, mixed selection, minimap colors, canvas interactions and persistence PASS.');
} catch (error) {
  console.error(error);
  throw error;
} finally { await app.close(); }
