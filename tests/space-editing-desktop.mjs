import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, isolateClipboard } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const evidence = path.join(root, '.local', 'qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'space-editing-'));
const app = await _electron.launch({
  executablePath: electron, args: [root],
  env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') },
});

try {
  await isolateClipboard(app);
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  const canvas = page.locator('.canvas');
  const button = name => page.getByRole('button', { name, exact: true });
  const note = text => canvas.locator('.react-flow__node:has(.note-card)').filter({
    has: page.getByText(text, { exact: true }),
  });
  const activeNotes = () => canvas.locator('.react-flow__node.selected:has(.note-card)');
  async function project(title) {
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, run);
    await chromeCommand(page, 'File', 'Projects');
    await page.getByLabel('Project name', { exact: true }).fill(title);
    await button('Create project').click();
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(canvas.getByText('Empty space', { exact: true })).toHaveCount(0);
  }
  const state = async () => {
    const reply = await page.evaluate(() => window.forge.project.view());
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value.space;
  };
  async function clipboard(text) {
    await app.evaluate(({ clipboard }, value) => clipboard.writeText(value), text);
  }
  async function clickCanvas(x, y, mouseButton = 'left') {
    const bounds = await canvas.boundingBox();
    assert(bounds);
    await page.mouse.click(bounds.x + x, bounds.y + y, { button: mouseButton });
  }
  async function menuAt(x, y, command) {
    await clickCanvas(x, y, 'right');
    await page.getByRole('menu', { name: 'Space actions' }).getByRole('menuitem', { name: command, exact: true }).click();
  }
  async function pasteText(text, x, y) {
    await clipboard(text);
    await menuAt(x, y, 'Paste');
    await expect(note(text)).toBeVisible();
  }
  async function drag(fromX, fromY, toX, toY) {
    await page.mouse.move(fromX, fromY);
    await page.mouse.down();
    await page.mouse.move(toX, toY, { steps: 12 });
    await page.mouse.up();
  }
  async function marquee(node) {
    const rect = await node.locator('.card').boundingBox();
    assert(rect);
    await drag(rect.x - 12, rect.y - 12, rect.x + rect.width + 12, rect.y + rect.height + 12);
  }
  await project('Space edits');
  const sourceText = 'Portable note';
  await pasteText(sourceText, 120, 145);
  await pasteText('Second selected note', 760, 155);
  await pasteText('Between the picked notes', 430, 150);
  await pasteText('Outside selection', 570, 440);

  const original = note(sourceText);
  const noteSurface = original.locator('.note-card');
  await original.getByText(sourceText, { exact: true }).click();
  await expect(original).toHaveClass(/\bselected\b/);
  assert.deepEqual(await noteSurface.evaluate(card => {
    const style = getComputedStyle(card);
    return {
      borders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
      background: style.backgroundColor, outline: style.outlineStyle, shadow: style.boxShadow,
    };
  }), { borders: ['0px', '0px', '0px', '1px'], background: 'rgba(0, 0, 0, 0)', outline: 'none', shadow: 'none' });
  await clickCanvas(410, 400);
  const sizeControl = original.getByRole('button', { name: 'Resize Untitled note' });
  await expect(sizeControl).toHaveCSS('cursor', 'ew-resize');
  const before = await original.locator('.card').boundingBox();
  const corner = await sizeControl.boundingBox();
  assert(before && corner);
  await drag(corner.x + 8, corner.y + 8, corner.x + 108, corner.y + 93);
  await expect.poll(async () => (await state()).nodes[0].size?.width).toBeGreaterThan(before.width + 80);
  const resized = (await state()).nodes[0];
  await expect(button('Undo')).toBeEnabled();
  await button('Undo').press('Control+KeyZ');
  await expect.poll(async () => (await state()).nodes[0].size).toBeUndefined();
  await expect(button('Redo')).toBeEnabled();
  await button('Redo').press('Control+Shift+KeyZ');
  await expect.poll(async () => (await state()).nodes[0].size).toEqual(resized.size);

  await original.dblclick();
  const field = page.getByLabel('Note text');
  const expanded = Array.from({ length: 18 }, (_, index) => 'Line ' + (index + 1)).join('\n');
  await field.fill(expanded);
  await expect.poll(() => field.evaluate(input => input.scrollHeight - input.clientHeight)).toBeLessThanOrEqual(1);
  await expect.poll(async () => (await field.locator('xpath=ancestor::article').boundingBox()).height).toBeGreaterThan(resized.size.height);
  await field.press('Escape');
  const longCard = canvas.locator('.react-flow__node[data-id="' + resized.id + '"]');
  const newCorner = await longCard.locator('.card-resize').boundingBox();
  assert(newCorner);
  await drag(newCorner.x + 7, newCorner.y + 7, newCorner.x - 100, newCorner.y - 175);
  const currentHeight = await longCard.locator('.card').evaluate(card => card.offsetHeight);
  const textHeight = await longCard.locator('.card-body').evaluate(body => body.offsetHeight);
  assert(currentHeight >= textHeight);
  await longCard.dblclick();
  await field.fill(sourceText);
  await field.press('Escape');

  const snap = button('Snap to grid');
  if (await snap.getAttribute('aria-pressed') === 'true') await snap.click();
  await expect(snap).toHaveAttribute('aria-pressed', 'false');
  await menuAt(321, 299, 'Straight arrow');
  await expect(page.getByText('Place arrowhead')).toBeVisible();
  await clickCanvas(434, 359);
  const arrow = canvas.locator('.react-flow__node:has(article[aria-label="Straight arrow"])');
  const arrowResize = arrow.getByRole('button', { name: 'Resize Straight arrow' });
  const arrowId = await arrow.getAttribute('data-id');
  const arrowState = async () => (await state()).nodes.find(node => node.id === arrowId);
  const initialArrow = await arrowState();
  assert.notEqual(initialArrow.position.x % 16, 0);
  const dragArrowCorner = async () => {
    const corner = await arrowResize.boundingBox();
    assert(corner);
    await drag(corner.x + 8, corner.y + 8, corner.x + 97, corner.y + 85);
  };
  const arrowWidth = await arrow.locator('article').evaluate(card => card.offsetWidth);
  const arrowHeight = await arrow.locator('article').evaluate(card => card.offsetHeight);
  await dragArrowCorner();
  const freeSize = { width: arrowWidth + 89, height: arrowHeight + 77 };
  await expect.poll(async () => (await arrowState()).size).toEqual(freeSize);
  await snap.click();
  await expect(snap).toHaveAttribute('aria-pressed', 'true');
  await dragArrowCorner();
  const align = (origin, size) => Math.round((origin + size) / 16) * 16 - origin;
  const snappedSize = {
    width: align(initialArrow.position.x, freeSize.width + 89), height: align(initialArrow.position.y, freeSize.height + 77),
  };
  await expect.poll(async () => (await arrowState()).size).toEqual(snappedSize);
  await arrow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await expect(arrow).toHaveCount(0);

  await clickCanvas(410, 400);
  await marquee(original);
  await expect(activeNotes()).toHaveCount(1);
  await page.keyboard.down('Shift');
  await marquee(note('Second selected note'));
  await page.keyboard.up('Shift');
  await expect(activeNotes()).toHaveCount(2);
  const box = canvas.locator('.react-flow__nodesselection-rect');
  await expect(box).toBeVisible();
  assert.equal(await box.evaluate(element => getComputedStyle(element, '::before').inset), '-5px');
  await page.keyboard.down('Shift');
  await expect(box).toHaveCSS('pointer-events', 'none');
  await marquee(note('Between the picked notes'));
  await page.keyboard.up('Shift');
  await expect(activeNotes()).toHaveCount(3);
  await expect(canvas.locator('aside.selection')).toHaveCount(0);
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await state()).nodes.map(node => node.content.text)).toEqual(['Outside selection']);

  const third = note('Outside selection');
  await third.dblclick();
  await field.clear();
  await expect(field).toBeFocused();
  await expect.poll(async () => (await state()).nodes.length).toBe(1);
  await field.press('Escape');
  await expect.poll(async () => (await state()).nodes.length).toBe(0);
  await expect(page.getByRole('region', { name: 'Confirm archive' })).toHaveCount(0);
  await expect(button('Undo')).toBeEnabled();
  await button('Undo').click();
  await expect(third).toBeVisible();

  await third.click({ button: 'right' });
  const objectMenu = page.getByRole('menu', { name: 'Object actions' });
  for (const command of ['Copy', 'Cut', 'Delete']) {
    await expect(objectMenu.getByRole('menuitem', { name: command, exact: true }).locator('svg')).toHaveCount(1);
  }
  await objectMenu.getByRole('menuitem', { name: 'Copy', exact: true }).click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toMatch(/^FORGE-SPACE\/1\r?\n/);
  const portable = await app.evaluate(({ clipboard }) => clipboard.readText());
  assert(portable.startsWith('FORGE-SPACE/1\n'));
  assert.equal(JSON.parse(portable.slice(portable.indexOf('\n') + 1)).nodes[0].content.text, 'Outside selection');

  await project('Paste target');
  const fence = String.fromCharCode(96).repeat(3);
  await clipboard(fence + 'text\n' + portable + '\n' + fence);
  await menuAt(140, 130, 'Paste');
  await expect(note('Outside selection')).toBeVisible();
  const copiedId = (await state()).nodes[0].id;
  await note('Outside selection').click({ button: 'right' });
  await objectMenu.getByRole('menuitem', { name: 'Cut', exact: true }).click();
  await expect.poll(async () => (await state()).nodes.length).toBe(0);
  await expect(note('Outside selection')).toHaveCount(0);
  await menuAt(150, 140, 'Paste');
  await expect(note('Outside selection')).toBeVisible();
  assert.notEqual((await state()).nodes[0].id, copiedId);

  await app.evaluate(() => globalThis.forgeTestClipboardImage());
  await menuAt(460, 140, 'Paste');
  const image = canvas.locator('img.asset-card-preview');
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(element => element.naturalWidth)).toBe(32);
  await image.click({ button: 'right' });
  await objectMenu.getByRole('menuitem', { name: 'Copy node', exact: true }).click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toMatch(/^FORGE-SPACE\/1\r?\n/);
  const imageCapsule = await app.evaluate(({ clipboard }) => clipboard.readText());
  const imagePayload = JSON.parse(imageCapsule.slice(imageCapsule.indexOf('\n') + 1));
  assert.equal(imagePayload.files.length, 1);
  const originalAsset = imagePayload.nodes[0].content.asset;
  await button('Space edits').click();
  await expect(page.getByRole('heading', { name: 'Space edits', exact: true })).toBeVisible();
  const invalid = JSON.parse(JSON.stringify(imagePayload));
  const bytes = Buffer.from(invalid.files[0].base64, 'base64');
  bytes[0] ^= 255;
  invalid.files[0].base64 = bytes.toString('base64');
  await clipboard('FORGE-SPACE/1\n' + JSON.stringify(invalid));
  await menuAt(750, 125, 'Paste');
  await expect(page.locator('.operation-notice[data-action="Paste"][data-result="error"]')).toBeVisible();
  assert.equal((await state()).nodes.length, 1);
  await clipboard(imageCapsule);
  await menuAt(750, 125, 'Paste');
  await expect(image).toBeVisible();
  const transferred = (await state()).nodes.find(node => node.content.kind === 'asset');
  assert.deepEqual(transferred.content.asset, originalAsset);
  assert.notEqual(transferred.id, imagePayload.nodes[0].id);
  await button('Paste target').click();
  await expect(page.getByRole('heading', { name: 'Paste target', exact: true })).toBeVisible();

  await menuAt(380, 385, 'Straight arrow');
  await expect(page.getByText('Place arrowhead')).toBeVisible();
  await clickCanvas(480, 450);
  await expect(canvas.locator('article[aria-label="Straight arrow"] .arrow-line')).toHaveAttribute('d', / L /);

  await menuAt(720, 375, 'Bézier arrow');
  await clickCanvas(700, 320);
  await clickCanvas(740, 492);
  await clickCanvas(850, 425);
  await expect(canvas.locator('article[aria-label="Bézier arrow"] .arrow-line')).toHaveAttribute('d', / C /);
  const minimap = page.getByRole('group', { name: 'Space minimap' });
  await expect(minimap.locator('path.minimap-arrow[d*=" L "]')).toHaveCount(1);
  await expect(minimap.locator('path.minimap-arrow[d*=" C "]')).toHaveCount(1);
  await expect(minimap.locator('rect.minimap-node')).toHaveCount(2);
  const file = path.join(run, 'Copied file.txt');
  await writeFile(file, 'Clipboard file reference');
  await app.evaluate((_, uri) => globalThis.forgeTestClipboardFiles(uri), pathToFileURL(file).href);
  const pastePoint = await canvas.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const maxX = Math.min(500, bounds.width - 390);
    const maxY = Math.min(520, bounds.height - 180);
    for (let y = maxY; y >= 340; y -= 20) {
      for (let x = maxX; x >= 280; x -= 20) {
        if (document.elementFromPoint(bounds.left + x, bounds.top + y)?.classList.contains('react-flow__pane')) {
          return [x, y];
        }
      }
    }
    return null;
  });
  assert.ok(pastePoint, 'Choose an empty Space location for the clipboard file');
  await menuAt(...pastePoint, 'Paste');
  await expect(canvas.getByText('Copied file.txt', { exact: true })).toBeVisible();
  await expect(canvas.locator('.arrow-draft')).toHaveCount(0);
  await button('Zoom out').click();
  await button('Zoom in').click();
  await expect(minimap.locator('path.minimap-arrow')).toHaveCount(2);

  await button('Reset view').click();
  if (await snap.getAttribute('aria-pressed') === 'true') await snap.click();
  await clipboard('Keep clipboard unchanged');
  const cardBoundsInViewport = locator => locator.evaluate(element => {
    const card = element.getBoundingClientRect();
    const viewport = element.closest('.react-flow__viewport').getBoundingClientRect();
    return { x: card.left - viewport.left, y: card.top - viewport.top, width: card.width, height: card.height };
  });
  for (const [element, dx, dy] of [
    [note('Outside selection').getByText('Outside selection'), 145, 112],
    [canvas.getByText('Copied file.txt', { exact: true }), 250, -48],
    [canvas.locator('article[aria-label="Bézier arrow"]'), -120, -120],
  ]) {
    const before = await state();
    const id = await element.evaluate(node => node.closest('.react-flow__node').dataset.id);
    const wrapper = canvas.locator('.react-flow__node[data-id="' + id + '"]');
    const original = before.nodes.find(node => node.id === id);
    const body = await element.boundingBox();
    const originalPosition = await cardBoundsInViewport(wrapper);
    assert(original && body && originalPosition);
    const hitPath = element.locator('.canvas-arrow-hit');
    const { x, y } = await hitPath.count()
      ? await hitPath.evaluate(line => {
        const point = line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(line.getScreenCTM());
        return { x: point.x, y: point.y };
      })
      : { x: body.x + body.width / 2, y: body.y + body.height / 2 };
    await page.keyboard.down('Control');
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await expect(canvas.locator('.canvas-copy-preview')).toBeVisible();
    assert.deepEqual(await cardBoundsInViewport(wrapper), originalPosition);
    await page.mouse.up();
    await page.keyboard.up('Control');
    await expect.poll(async () => (await state()).nodes.length).toBe(before.nodes.length + 1);
    const after = await state();
    assert.deepEqual(after.nodes.find(node => node.id === id), original);
    const copy = after.nodes.find(node => !before.nodes.some(previous => previous.id === node.id));
    assert.equal(copy.label, original.label);
    assert.deepEqual(copy.size, original.size);
    assert.ok(Math.abs(copy.position.x - original.position.x - dx) <= 1);
    assert.ok(Math.abs(copy.position.y - original.position.y - dy) <= 1);
    if (copy.content.kind === 'portal') {
      assert.equal(copy.content.payload, original.content.payload);
      assert.notEqual(copy.content.plainId, original.content.plainId);
    } else assert.deepEqual(copy.content, original.content);
    await expect(canvas.locator('.react-flow__node[data-id="' + copy.id + '"]')).toHaveClass(/\bselected\b/);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await state()).nodes).toEqual(before.nodes);
  }
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), 'Keep clipboard unchanged');
  assert.equal(await canvas.evaluate(element => element.scrollLeft), 0);
  await chromeCommand(page, 'File', 'Close Project');
  await chromeCommand(page, 'File', 'Open Recent');
  await page.getByRole('menu', { name: 'Open Recent' }).getByRole('menuitem', { name: 'Paste target', exact: true }).click();
  await expect(canvas.locator('.arrow-card')).toHaveCount(2);

  await project('Framed groups');
  await button('Reset view').click();
  if (await snap.getAttribute('aria-pressed') === 'true') await snap.click();
  await pasteText('Stays in frame', 140, 160);
  await pasteText('Can leave frame', 430, 164);
  const first = note('Stays in frame');
  const second = note('Can leave frame');
  const firstId = await first.getAttribute('data-id');
  const secondId = await second.getAttribute('data-id');
  const left = await first.boundingBox();
  const right = await second.boundingBox();
  assert.ok(left && right);
  await snap.click();
  await menuAt(55, 80, 'Group');
  await drag(left.x - 2, left.y - 2, right.x + right.width + 2, Math.max(left.y + left.height, right.y + right.height) + 2);
  await expect.poll(async () => (await state()).groups?.[0]?.members?.slice().sort()).toEqual([firstId, secondId].sort());
  await snap.click();
  const secondText = second.getByText('Can leave frame', { exact: true });
  const textBounds = await secondText.boundingBox();
  const x = textBounds.x + textBounds.width / 2;
  const y = textBounds.y + textBounds.height / 2;
  await drag(x, y, x, y + 175);
  const groupState = async () => (await state()).groups?.[0];
  const objectPosition = async id => (await state()).nodes.find(item => item.id === id)?.position;
  await expect.poll(async () => (await groupState()).members).toEqual([firstId]);
  await button('Undo').click();
  await expect.poll(async () => (await groupState()).members.slice().sort()).toEqual([firstId, secondId].sort());
  await button('Redo').click();
  await expect.poll(async () => (await groupState()).members).toEqual([firstId]);
  const group = await groupState();
  const escaped = await objectPosition(secondId);
  const kept = await objectPosition(firstId);
  const border = canvas.locator(`.react-flow__node[data-id="${group.id}"] .space-group-top`);
  const edge = await border.boundingBox();
  await drag(edge.x + edge.width / 2, edge.y + edge.height / 2, edge.x + edge.width / 2 + 62, edge.y + edge.height / 2 + 40);
  await expect.poll(async () => (await groupState()).frame.position.x).toBeGreaterThan(group.frame.position.x);
  const delta = (await groupState()).frame.position.x - group.frame.position.x;
  assert.ok(Math.abs((await objectPosition(firstId)).x - kept.x - delta) < 1);
  assert.deepEqual(await objectPosition(secondId), escaped);
  await border.click({ button: 'right' });
  await page.getByRole('menu', { name: 'Object actions' }).getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await expect.poll(async () => (await state()).nodes.map(node => node.id)).toEqual([secondId]);

  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    outcome: 'PASS', resizeUndoRedo: true, expandsForText: true, snapAndFreeResize: true, additiveSelection: true, backspace: true,
    directDirtyNoteDelete: true, nodeClipboard: true, textClipboard: true, imageClipboard: true, fileClipboard: true,
    portableAsset: true, corruptPortableAssetRejected: true, persistedArrows: true, ctrlDragCopies: true, framedGroupMembership: true,
  }, null, 2));
  console.log('Space editing PASS:', run);
} finally {
  await app.close();
}
