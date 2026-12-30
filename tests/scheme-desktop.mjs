import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, isolateClipboard } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'scheme-ui-'));
const profile = path.join(run, 'Profile');

function value(result) {
  assert.equal(result.ok, true, JSON.stringify(result.error));
  return result.value;
}

async function launch() {
  const app = await _electron.launch({ executablePath: electron, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile } });
  await isolateClipboard(app);
  const window = await app.browserWindow(await app.firstWindow());
  await window.evaluate(window => {
    window.webContents.setBackgroundThrottling(false);
    window.showInactive();
  });
  await window.dispose();
  await choose(app, run);
  return app;
}

async function choose(app, filePath) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
  }, filePath);
}

const button = (area, name) => area.getByRole('button', { name, exact: true });
const call = (page, name, input) => page.evaluate(([name, input]) => window.forge.project[name](input), [name, input]).then(value);
const view = page => call(page, 'view');
const stored = (space, id) => JSON.parse(space.nodes.find(node => node.id === id).content.payload);
const enter = (page, id) => page.locator('.canvas[aria-label="Space canvas"] .react-flow__node[data-id="' + id + '"]').dblclick();
let projectId;
let nodeId;
let savedGraph;
let app = await launch();
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(10_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Lighting plan');
  await button(page, 'Create project').click();
  await chromeCommand(page, 'New node', 'Schematic');
  ({ space: { projectId, nodes: [{ id: nodeId }] } } = await view(page));
  await enter(page, nodeId);
  const panel = page.getByRole('region', { name: 'Schematic editor' });
  const canvas = panel.getByLabel('Schematic canvas', { exact: true });
  const nodes = canvas.locator('.react-flow__node');
  const document = async () => stored((await view(page)).space, nodeId);
  const graph = () => call(page, 'schemeGraph', { projectId, nodeId });
  const bounds = await canvas.boundingBox();
  assert(bounds);
  await expect(canvas.getByRole('group', { name: 'Schematic minimap' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Save Schematic' })).toHaveCount(0);
  assert(bounds.height > 350);
  await expect(page.locator('.plain-header')).toHaveCount(0);
  const snap = button(panel, 'Snap to grid');
  if (await snap.getAttribute('aria-pressed') === 'true') await snap.click();
  await expect(snap).toHaveAttribute('aria-pressed', 'false');
  const at = (x, y) => ({ x: bounds.x + x, y: bounds.y + y });
  async function click(x, y, button = 'left') {
    const point = at(x, y);
    await page.mouse.click(point.x, point.y, { button });
  }
  async function menu(x, y, command, name = 'Schematic actions') {
    await click(x, y, 'right');
    await page.getByRole('menu', { name, exact: true }).getByRole('menuitem', { name: command, exact: true }).click();
  }
  async function drag(start, end) {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 4 });
    await page.mouse.up();
  }

  await page.mouse.dblclick(bounds.x + 420, bounds.y + 140);
  const menuItem = page.getByRole('menu', { name: 'New node' }).getByRole('menuitem', { name: 'Note', exact: true });
  await menuItem.hover();
  await page.mouse.down();
  await page.mouse.move(bounds.x + 200, bounds.y + 490, { steps: 6 });
  await expect(canvas.locator('.space-drag-surface')).toHaveCSS('animation-name', 'space-pick-up');
  await page.mouse.move(bounds.x + 200, bounds.y - 10);
  await page.mouse.up();
  await page.keyboard.press('Escape');
  await expect(nodes).toHaveCount(0);

  await button(page, 'Note').click();
  const note = canvas.getByRole('textbox', { name: 'Note text' });
  await expect(note).toBeFocused();
  await note.press('Escape');
  await expect(nodes).toHaveCount(0);
  await menu(80, 70, 'Note');
  await note.fill('План съёмки\nKey light');
  await note.press('Escape');
  await expect.poll(async () => (await document()).elements[0]?.text).toBe('План съёмки\nKey light');

  await menu(420, 65, 'Checklist');
  await canvas.getByRole('textbox', { name: 'New task' }).fill('Charge lights');
  await canvas.getByRole('textbox', { name: 'New task' }).press('Enter');
  await expect.poll(async () => (await document()).elements[1]?.items?.length).toBe(1);
  const checkbox = canvas.getByRole('checkbox', { name: 'Charge lights' });
  await checkbox.click();
  await expect(checkbox).toBeChecked();
  await expect.poll(async () => (await document()).elements[1]?.items?.[0]?.completion?.occurredAt).toMatch(/Z$/);
  await click(350, 255);
  const checklistCard = canvas.locator('.checklist-card');
  await expect(checklistCard.locator('.card-head')).toHaveText('Checklist');
  await expect(checklistCard.locator('.card-output-label')).toHaveText(['Text']);
  await expect(checklistCard.locator('.react-flow__handle.source[data-handleid="completions"]')).toHaveCount(0);
  await expect(canvas.locator('.note-card .card-output-label:not(.card-input-label)')).toHaveText('Text');
  await expect(checkbox).toBeChecked();

  await menu(350, 255, 'Rectangle');
  await expect(canvas).toHaveAttribute('data-drawing-arrow', 'true');
  await page.keyboard.down('Shift');
  await drag(at(100, 220), at(218, 270));
  await page.keyboard.up('Shift');
  await expect.poll(async () => (await document()).elements[2]?.width).toBe(118);
  const rectangle = () => nodes.filter({ has: page.locator('.scheme-shape[data-kind="rectangle"]') });
  assert.equal((await document()).elements[2].height, 118);
  const resize = rectangle().getByRole('button', { name: 'Resize Rectangle' });
  await expect(resize).toBeVisible();
  const grip = await resize.boundingBox();
  assert(grip);
  await page.keyboard.down('Shift');
  await drag({ x: grip.x + 5, y: grip.y + 5 }, { x: grip.x + 35, y: grip.y - 15 });
  await page.keyboard.up('Shift');
  await expect.poll(async () => (await document()).elements[2]?.width).toBe(148);
  assert.equal((await document()).elements[2].height, 148);
  const rotate = await rectangle().getByRole('button', { name: 'Rotate Rectangle' }).boundingBox();
  assert(rotate);
  await drag({ x: rotate.x + 11, y: rotate.y + 11 }, { x: rotate.x + 111, y: rotate.y + 111 });
  await expect.poll(async () => (await document()).elements[2]?.angle ?? 0).toBeGreaterThan(30);
  const before = (await document()).elements[2].position;
  const box = await rectangle().boundingBox();
  assert(box);
  await drag({ x: box.x + box.width / 2, y: box.y + box.height / 2 },
    { x: box.x + box.width / 2 + 35, y: box.y + box.height / 2 + 15 });
  await expect.poll(async () => (await document()).elements[2].position.x).toBeCloseTo(before.x + 35, 0);

  await menu(320, 240, 'Circle');
  await drag(at(340, 225), at(425, 267));
  await expect.poll(async () => (await document()).elements[3]?.kind).toBe('ellipse');
  // The checklist can extend below y=250 when its completion date wraps.
  await menu(730, 250, 'Diamond');
  await drag(at(500, 220), at(575, 295));
  await expect.poll(async () => (await document()).elements[4]?.kind).toBe('diamond');

  await canvas.getByText('План съёмки\nKey light', { exact: true }).click({ button: 'right' });
  await page.getByRole('menu', { name: 'Object actions', exact: true }).getByRole('menuitem', { name: 'Straight arrow', exact: true }).click();
  await click(470, 83);
  await expect.poll(async () => (await document()).elements[5]?.arrow?.kind).toBe('straight');
  const connected = (await document()).elements;
  assert.equal(connected[5].arrow.from, connected[0].id);
  assert.equal(connected[5].arrow.to, connected[1].id);

  await menu(315, 320, 'Bézier arrow');
  await page.keyboard.down('Shift');
  for (const [x, y] of [[350, 350], [370, 340], [420, 340], [440, 340], [480, 390], [520, 380]]) await click(x, y);
  await page.keyboard.up('Shift');
  await expect.poll(async () => (await document()).elements[6]?.arrow?.points?.length).toBe(7);
  await expect.poll(async () => (await canvas.locator('.scheme-arrow .arrow-line').last().getAttribute('d'))?.match(/ C /g)?.length).toBe(2);

  await expect(button(page, 'Undo')).toBeEnabled();
  await canvas.focus();
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await document()).elements.length).toBe(6);
  await expect(button(page, 'Redo')).toBeEnabled();
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(async () => (await document()).elements.length).toBe(7);
  await canvas.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await expect(panel.getByLabel('Zoom level')).not.toHaveText('100%');
  await button(panel, 'Reset view').click();

  const file = path.join(run, 'legacy.forge-scheme.json');
  const oldId = randomUUID();
  const legacy = { format: 'forge-scheme', schemaVersion: 1, document: {
    elements: [{ id: oldId, kind: 'text', position: { x: 550, y: 450 }, width: 150, height: 36, text: 'Legacy label' }],
    lines: [], viewport: { x: 0, y: 0, zoom: 1 },
  } };
  await writeFile(file, JSON.stringify(legacy));
  await choose(app, file);
  await button(page, 'Import canvas').click();
  await expect.poll(async () => (await document()).elements.some(item => item.text === 'Legacy label')).toBe(true);

  await button(panel, 'Reset view').click();
  await canvas.getByText('План съёмки Key light', { exact: true }).click();
  await canvas.focus();
  await page.keyboard.press('Control+c');
  await menu(315, 470, 'Paste');
  await expect.poll(async () => (await document()).elements.length).toBe(9);
  await expect(button(page, 'Note')).toBeEnabled();
  const inserted = (await document()).elements.at(-1);
  await expect(canvas.locator('.react-flow__node[data-id="' + inserted.id + '"]')).toHaveClass(/\bselected\b/);
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await document()).elements.length).toBe(8);
  assert.ok((await document()).elements.some(item => item.id === connected[0].id));
  assert.equal((await document()).elements.find(item => item.id === connected[5].id).arrow.from, connected[0].id);

  await expect(button(page, 'Note')).toBeEnabled();
  const checklistOutput = checklistCard.locator('.react-flow__handle.source[data-handleid="text"]');
  const noteInput = canvas.locator(`.react-flow__node[data-id="${connected[0].id}"] .react-flow__handle.target[data-handleid="text"]`);
  await expect(checklistOutput).toHaveClass(/\bconnectable\b/);
  await expect(noteInput).toHaveClass(/\bconnectable\b/);
  await expect(checklistOutput).toBeVisible();
  await expect(noteInput).toBeVisible();
  await checklistOutput.dragTo(noteInput, { steps: 12 });
  await expect.poll(async () => (await graph()).lines.filter(line => line.sourcePort === 'text').length).toBe(1);
  await expect(canvas.locator('.note-linked-value')).toHaveText('- [x] Charge lights');
  await expect(noteInput).toHaveAttribute('data-connected', 'true');

  for (const kind of ['checklist', 'rectangle', 'ellipse', 'diamond', 'straight', 'bezier']) {
    const before = (await document()).elements;
    const original = before.find(item => (item.arrow?.kind ?? item.kind) === kind);
    const wrapper = nodes.locator('xpath=self::div[@data-id="' + original.id + '"]');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const body = await wrapper.boundingBox();
    assert(body);
    const start = original.arrow ? await wrapper.locator('.canvas-arrow-hit').evaluate(path => {
      for (const portion of [.5, .4, .6, .3, .7]) {
        const point = path.getPointAtLength(path.getTotalLength() * portion);
        const { x, y } = point.matrixTransform(path.getScreenCTM());
        if (document.elementFromPoint(x, y) === path) return { x, y };
      }
    }) : { x: body.x + body.width / 2, y: body.y + (kind === 'checklist' ? 12 : body.height / 2) };
    assert(start, 'A draggable point on the ' + kind + ' should be visible');
    await page.keyboard.down('Control');
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 180, start.y + 104, { steps: 8 });
    await expect(canvas.locator('.canvas-copy-preview'), 'Show the copy of the ' + kind + ' during the drag').toBeVisible();
    assert.deepEqual(await wrapper.boundingBox(), body);
    await page.mouse.up();
    await page.keyboard.up('Control');
    await expect.poll(async () => (await document()).elements.length).toBe(before.length + 1);
    const after = (await document()).elements;
    assert.deepEqual(after.find(item => item.id === original.id), original);
    const copy = after.find(item => !before.some(previous => previous.id === item.id));
    assert.equal(copy.kind, original.kind);
    assert.equal(copy.text, original.text);
    assert.equal(copy.angle, original.angle);
    if (kind === 'straight') {
      assert.equal(copy.arrow.kind, 'straight');
      assert.equal(copy.arrow.from, undefined);
      assert.equal(copy.arrow.to, undefined);
    } else {
      assert.ok(Math.abs(copy.position.x - original.position.x - 180) <= 1);
      assert.ok(Math.abs(copy.position.y - original.position.y - 104) <= 1);
      assert.equal(copy.width, original.width);
      assert.equal(copy.height, original.height);
      assert.deepEqual(copy.arrow, original.arrow);
    }
    if (original.items?.length) {
      assert.notEqual(copy.items[0].id, original.items[0].id);
      assert.equal(copy.items[0].label, original.items[0].label);
      assert.equal(copy.items[0].done, original.items[0].done);
    }
    await expect(nodes.locator('xpath=self::div[@data-id="' + copy.id + '"]')).toHaveClass(/\bselected\b/);
    await expect(button(page, 'Undo')).toBeEnabled();
    await canvas.focus();
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await document()).elements).toEqual(before);
    await expect(button(page, 'Note')).toBeEnabled();
  }
  const drawn = (await document()).elements.find(item => item.arrow?.kind === 'bezier');
  const drawnArrow = canvas.locator('.react-flow__node[data-id="' + drawn.id + '"]');
  const hit = await drawnArrow.locator('.canvas-arrow-hit').evaluate(line => {
    const point = line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(line.getScreenCTM());
    return { x: point.x, y: point.y };
  });
  await page.mouse.click(hit.x, hit.y);
  const control = button(drawnArrow, 'Move Bézier control point 1');
  const knob = await control.boundingBox();
  assert(knob);
  await page.mouse.move(knob.x + knob.width / 2, knob.y + knob.height / 2);
  await page.mouse.down();
  await page.mouse.move(knob.x + knob.width / 2 + 15, knob.y + knob.height / 2 - 25, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await document()).elements.find(item => item.id === drawn.id).arrow.points).not.toEqual(drawn.arrow.points);
  savedGraph = await graph();
  assert.equal(savedGraph.elements.length, 8);
  assert.equal(savedGraph.elements.find(item => item.arrow?.kind === 'bezier').arrow.points.length, 7);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const image = await BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html'))
      .webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    return image.toPNG().toString('base64');
  });
  await writeFile(path.join(run, 'scheme.png'), Buffer.from(png, 'base64'));
  await button(page, 'Back').click();
  await expect(panel).toHaveCount(0);
  const card = page.locator('.canvas[aria-label="Space canvas"] .react-flow__node[data-id="' + nodeId + '"]');
  await expect(card.getByRole('img', { name: 'Schematic preview' })).toBeVisible();
  await expect(card.locator('.card-output-label')).toHaveText('Data');
  await expect(card.locator('.scheme-preview .arrow-line')).toHaveCount(2);

  const space = page.getByLabel('Space canvas', { exact: true });
  await button(space, 'Reset view').click();
  const spaceBounds = await space.boundingBox();
  assert(spaceBounds);
  const where = (x, y) => page.mouse.click(spaceBounds.x + x, spaceBounds.y + y);
  await page.mouse.click(spaceBounds.x + 105, spaceBounds.y + 490, { button: 'right' });
  await page.getByRole('menu', { name: 'Space actions' }).getByRole('menuitem', { name: 'Bézier arrow' }).click();
  await page.keyboard.down('Shift');
  for (const [x, y] of [[160, 500], [215, 530], [295, 520], [330, 515], [395, 475], [430, 475]]) await where(x, y);
  await page.keyboard.up('Shift');
  await expect.poll(async () => {
    const arrow = (await view(page)).space.nodes.find(node => node.content.typeId === 'forge.space.arrow');
    return arrow ? JSON.parse(arrow.content.payload).points.length : 0;
  }).toBe(7);

  const spaceArrow = (await view(page)).space.nodes.find(node => node.content.typeId === 'forge.space.arrow');
  await button(space, 'Fit all').click();
  const spacePath = space.locator('.react-flow__node[data-id="' + spaceArrow.id + '"] .canvas-arrow-hit');
  const body = await spacePath.evaluate(line => {
    const point = line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(line.getScreenCTM());
    return { x: point.x, y: point.y };
  });
  await page.mouse.click(body.x, body.y);
  const head = button(space, 'Move arrowhead');
  const headBox = await head.boundingBox();
  assert(headBox);
  await page.mouse.move(headBox.x + headBox.width / 2, headBox.y + headBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(headBox.x + headBox.width / 2 + 26, headBox.y + headBox.height / 2 - 14, { steps: 5 });
  await page.mouse.up();
  const spacePayload = async () => (await view(page)).space.nodes.find(node => node.id === spaceArrow.id).content.payload;
  await expect.poll(spacePayload).not.toBe(spaceArrow.content.payload);
  await expect(head).toBeVisible();
  await button(page, 'Undo').click();
  await expect.poll(spacePayload).toBe(spaceArrow.content.payload);
  await button(page, 'Redo').click();
  await expect.poll(spacePayload).not.toBe(spaceArrow.content.payload);

  const targetId = randomUUID();
  const linkId = randomUUID();
  async function apply(change) {
    return call(page, 'apply', { projectId, baseRevision: (await view(page)).revision, operationId: randomUUID(), change });
  }
  await apply({ kind: 'add', node: { id: targetId, label: 'Intelligent', position: { x: 650, y: 60 },
    content: { kind: 'portal', plainId: randomUUID(), typeId: 'forge.intelligent', schemaVersion: 1, payload: '{"results":[]}' } } });
  await apply({ kind: 'connect', id: linkId, source: { nodeId, portId: 'graph' }, target: { nodeId: targetId, portId: 'context' } });
  const review = await call(page, 'modelReview', { projectId, targetId, provider: 'forge-test', model: '', outputTokens: 256,
    prompt: 'Describe the relationships', selections: [{ linkId, nodeId, pick: { kind: 'scheme' } }] });
  assert.equal(review.materials[0].manifest.kind, 'schemeGraph');
  assert.deepEqual(JSON.parse(review.materials[0].text), savedGraph);

  const portal = (typeId, data) => ({
    kind: 'portal', typeId, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(data),
  });
  const checklistGroup = randomUUID();
  const fixtures = [
    { label: 'Transfer notes', color: 'blue', position: { x: 1280, y: 920 }, size: { width: 240, height: 100 },
      content: { kind: 'note', text: 'Первая строка\nSecond line' } },
    { label: 'Linked note', color: 'amber', position: { x: 1580, y: 940 }, size: { width: 240, height: 100 },
      content: { kind: 'note', text: 'Receiver' } },
    { label: 'Shot list', position: { x: 1280, y: 1080 }, size: { width: 240, height: 180 },
      content: portal('forge.checklist', { groups: [{ id: checklistGroup, label: 'Lighting' }],
        items: [{ id: randomUUID(), label: 'Set key light', done: true, groupId: checklistGroup }] }) },
    { label: 'Transfer arrow', color: 'red', position: { x: 1580, y: 1100 }, size: { width: 160.5, height: 75.75 },
      content: portal('forge.space.arrow', { kind: 'straight', points: [{ x: .1, y: .2 }, { x: .95, y: .85 }] }) },
  ].map(node => ({ ...node, id: randomUUID() }));
  const retired = { id: randomUUID(), label: 'Semantic De-identification', position: { x: 1280, y: 1320 },
    content: portal('forge.semantic-deidentification', { config: {}, output: [] }) };
  for (const node of [...fixtures, retired]) await apply({ kind: 'add', node });
  const filePath = path.join(run, 'transfer-reference.txt');
  await writeFile(filePath, 'A reference file for the two canvases.');
  await choose(app, filePath);
  const imported = await call(page, 'importAssets', { projectId, operationId: randomUUID(),
    baseRevision: (await view(page)).revision, position: { x: 1580, y: 1200 } });
  const reference = imported.items[0];
  assert(reference.asset && reference.nodeId, JSON.stringify(reference));
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: fixtures[0].id, portId: 'text' },
    target: { nodeId: fixtures[1].id, portId: 'text' } });
  const transferId = randomUUID();
  const frame = { position: { x: 1240, y: 880 }, size: { width: 650, height: 590 } };
  await apply({ kind: 'groupSelection', id: transferId, ids: [...fixtures.map(node => node.id), reference.nodeId, retired.id], frame });
  await apply({ kind: 'renameGroup', id: transferId, label: 'Transfer group' });
  await apply({ kind: 'setSpaceColors', ids: [transferId], color: 'teal' });
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  const spaceNode = id => space.locator('.react-flow__node[data-id="' + id + '"]');
  await expect(spaceNode(retired.id)).toHaveCount(0);
  assert(await page.evaluate(() => !('semanticReview' in window.forge.project)));
  await button(page, 'New node').click();
  await expect(page.getByRole('menuitem', { name: 'Semantic De-identification' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await button(space, 'Fit all').click();
  await spaceNode(transferId).getByText('Transfer group', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy', exact: true }).click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toMatch(/^FORGE-SPACE\/1/);
  await enter(page, nodeId);
  await button(panel, 'Reset view').click();
  // Paste beyond the existing diagram so the new frame cannot enclose an unrelated object.
  await page.mouse.move(bounds.x + 780, bounds.y + 80);
  await canvas.focus();
  await page.keyboard.press('Control+v');
  const transferred = async () => (await graph()).groups.find(group => group.label === 'Transfer group');
  await expect.poll(async () => (await transferred())?.members.length).toBe(5);
  await expect(canvas.getByRole('alert')).toHaveCount(0);
  const schematic = await graph();
  const group = await transferred();
  assert.equal(group.color, 'teal');
  assert.deepEqual(group.frame.size, frame.size);
  const members = group.members.map(id => schematic.elements.find(element => element.id === id));
  const noteCopy = members.find(element => element.label === fixtures[0].label);
  const linkedCopy = members.find(element => element.label === fixtures[1].label);
  const checklistCopy = members.find(element => element.kind === 'checklist');
  assert.equal(noteCopy.text, fixtures[0].content.text);
  assert.equal(noteCopy.color, 'blue');
  assert.equal(linkedCopy.position.x - noteCopy.position.x, 300);
  assert.equal(checklistCopy.items[0].groupId, checklistCopy.checklistGroups[0].id);
  assert.notEqual(checklistCopy.checklistGroups[0].id, checklistGroup);
  assert.equal(checklistCopy.items[0].done, true);
  assert(schematic.lines.some(line => line.from === noteCopy.id && line.to === linkedCopy.id && line.sourcePort === 'text'));
  assert.equal(members.find(element => element.kind === 'asset').asset.versionId, reference.asset.versionId);
  const arrowCopy = members.find(element => element.kind === 'arrow');
  assert(Math.abs(arrowCopy.arrow.points[1].x * arrowCopy.width - 160.5 * .95) < .0001);

  await button(panel, 'Fit all').click();
  await canvas.getByText('Transfer group', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy', exact: true }).click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toMatch(/^FORGE-SCHEME\/1/);
  await button(page, 'Back').click();
  await button(space, 'Reset view').click();
  const returnBounds = await space.boundingBox();
  assert(returnBounds);
  await page.mouse.move(returnBounds.x + 950, returnBounds.y + 180);
  await space.focus();
  await page.keyboard.press('Control+v');
  await expect.poll(async () => (await view(page)).space.groups.filter(group => group.label === 'Transfer group').length).toBe(2);
  const result = (await view(page)).space;
  const returned = result.groups.find(group => group.id !== transferId && group.label === 'Transfer group');
  const returnedNodes = returned.members.map(id => result.nodes.find(node => node.id === id));
  const noteBack = returnedNodes.find(node => node.label === fixtures[0].label);
  const linkedBack = returnedNodes.find(node => node.label === fixtures[1].label);
  assert.equal(noteBack.content.text, fixtures[0].content.text);
  assert.equal(noteBack.color, 'blue');
  assert.equal(returnedNodes.find(node => node.content.kind === 'asset').content.asset.versionId, reference.asset.versionId);
  assert.equal(linkedBack.position.x - noteBack.position.x, 300);
  assert(result.links.some(link => link.source.nodeId === noteBack.id && link.target.nodeId === linkedBack.id));
  const transferLogs = async () => (await call(page, 'logsPage', { before: null, query: 'component:canvas' })).rows;
  await expect.poll(transferLogs).toEqual(expect.arrayContaining([
    expect.objectContaining({ summary: 'Paste from Space into Schematic', component: 'Schematic', outcome: 'success',
      details: expect.objectContaining({ nodeId }) }),
    expect.objectContaining({ summary: 'Paste from Schematic into Space', component: 'Canvas', outcome: 'success' }),
  ]));
  assert.doesNotMatch(JSON.stringify(await transferLogs()), /Первая строка|transfer-reference\.txt/);
  savedGraph = await graph();
} finally {
  await app.close();
}

app = await launch();
try {
  const page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await button(page, 'Lighting plan').click();
  await expect.poll(async () => {
    const opened = await page.evaluate(() => window.forge.project.view());
    return opened.ok ? opened.value.space.projectId : undefined;
  }).toBe(projectId);
  await expect(button(page, 'Import files')).toBeEnabled();
  assert.deepEqual(await call(page, 'schemeGraph', { projectId, nodeId }), savedGraph);
} finally {
  await app.close();
}
console.log(JSON.stringify({ outcome: 'PASS', run, objects: savedGraph.elements.length, graphRevision: savedGraph.sourceRevision }));
