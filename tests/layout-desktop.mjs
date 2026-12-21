import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand } from './chrome-command.mjs';
import { booleanOperations, paintLayoutFrame, validateLayoutFrame } from '../apps/desktop/layout-artwork.mjs';
import { effectNames, newLayoutEffect } from '../apps/desktop/layout-effects.mjs';
import { blendModes } from '../apps/desktop/layout-blend.mjs';
import { ffmpeg } from '../apps/desktop/media-decoder.mjs';
import { developmentMetadataEnvironment } from '../scripts/stage-metadata-tools.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const reports = path.join(root, '.local', 'qualification');
await mkdir(reports, { recursive: true });
const run = await mkdtemp(path.join(reports, 'layout-'));
const project = path.join(run, 'Layout studio');
const mediaEnvironment = await developmentMetadataEnvironment();
const mediaExecutable = mediaEnvironment.FORGE_MEDIA_FFMPEG ?? ffmpeg();
assert.ok(mediaExecutable, 'FFmpeg is required for the Layout video export check');
const clip = path.join(run, 'Motion.webm');
execFileSync(mediaExecutable, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=magenta:s=96x64:r=8:d=0.5',
  '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p', clip], { windowsHide: true });
const app = await _electron.launch({ executablePath, args: [root], timeout: 25_000, env: {
  ...process.env, ...mediaEnvironment, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });
try {
  const page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(current => {
    current.setIgnoreMouseEvents(true);
    current.showInactive();
    current.webContents.setBackgroundThrottling(false);
  });
  await window.dispose();
  page.setDefaultTimeout(12_000);
  const button = (container, name) => container.getByRole('button', { name, exact: true });
  const api = async (method, input) => {
    const reply = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value;
  };
  const choose = file => app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, file);
  await choose(run);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Layout studio');
  await button(page, 'Create project').click();
  const { projectId } = (await api('view')).space;
  const add = async change => {
    const request = { projectId, change, baseRevision: (await api('view')).revision, operationId: randomUUID() };
    let reply;
    await expect.poll(async () => {
      reply = await page.evaluate(input => window.forge.project.apply(input), request);
      return reply.error?.code;
    }).not.toBe('PROJECT_BUSY');
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value;
  };
  const portal = async (kind, label, config, x) => {
    const id = randomUUID();
    await add({ kind: 'add', node: { id, label, position: { x, y: 100 }, content: { kind: 'portal', typeId: `forge.${kind}`,
      plainId: randomUUID(), schemaVersion: 1, payload: JSON.stringify({ config }) } } });
    return id;
  };
  const connect = (from, out, to, input) => add({ kind: 'connect', id: randomUUID(), source: { nodeId: from, portId: out },
    target: { nodeId: to, portId: input } });
  const picture = path.join(run, 'Plate.png');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 120;
    canvas.height = 60;
    const context = canvas.getContext('2d');
    context.fillStyle = '#607f94';
    context.fillRect(0, 0, 120, 60);
    return canvas.toDataURL().split(',')[1];
  });
  await writeFile(picture, Buffer.from(png, 'base64'));
  await choose(picture);
  await button(page, 'Import files').click();
  const asset = async () => (await api('view')).space.nodes.find(node => node.content.kind === 'asset');
  await expect.poll(asset).toBeTruthy();
  const source = (await asset()).id;
  await choose(clip);
  await button(page, 'Import files').click();
  const videoAsset = async () => (await api('view')).space.nodes.find(node => node.content.kind === 'asset' && node.label === 'Motion.webm');
  await expect.poll(videoAsset).toBeTruthy();
  const videoSource = (await videoAsset()).id;
  const legacy = { id: randomUUID(), name: 'Original', width: 640, height: 420, fill: '#fcf7e8', items: [
    { id: randomUUID(), kind: 'text', x: 50, y: 40, width: 200, height: 60, fill: '#111111', text: 'Legacy <label>' },
  ] };
  const layout = await portal('layout', 'Layout', { canvas: JSON.stringify([legacy]) }, 500);
  const saver = await portal('saver', 'Saver', { folder: 'delivery' }, 800);
  await connect(source, 'file', layout, 'files');
  await connect(videoSource, 'file', layout, 'files');
  await connect(layout, 'files', saver, 'files');
  await connect(layout, 'signal', saver, 'trigger');
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  const card = page.locator(`.react-flow__node[data-id="${layout}"]`);
  const pane = page.locator('.layout-plain');
  const open = async () => {
    await card.dblclick();
    await expect(pane).toBeVisible();
  };
  await open();
  const tree = pane.getByRole('complementary', { name: 'Layers' });
  const properties = pane.getByRole('complementary', { name: 'Properties' });
  const manager = pane.getByRole('complementary', { name: 'Export Manager' });
  const renderButton = button(manager, 'Render frames');
  async function renderFrames() {
    await button(pane, 'Show Export Manager').click();
    await renderButton.click();
    await button(pane, 'Hide Export Manager').click();
  }
  const canvas = pane.getByLabel('Framework canvas', { exact: true });
  const world = canvas.locator('.layout-world');
  const toolbar = pane.getByRole('toolbar', { name: 'Framework tools' });
  const primitiveTool = button(toolbar, 'Primitives');
  const drawingTool = button(toolbar, 'Drawing');
  const menu = label => toolbar.getByRole('menu', { name: label, exact: true });
  async function chooseTool(label, option) {
    await button(toolbar, label).click();
    await menu(label).getByRole('menuitemradio', { name: option, exact: true }).click();
  }
  await primitiveTool.click();
  await expect(menu('Primitives').getByRole('menuitemradio')).toHaveText(['Rectangle', 'Line', 'Arrow', 'Ellipse', 'Polygon', 'Star', 'Image / video']);
  await page.keyboard.press('Escape');
  const workspace = pane.getByRole('complementary', { name: 'Workspace settings' });
  const showSettings = () => button(pane, 'Show Workspace settings').click();
  const hideSettings = () => button(pane, 'Hide Workspace settings').click();
  await showSettings();
  await workspace.getByLabel('Snap to objects and guides').uncheck();
  await hideSettings();
  const addEffect = kind => properties.getByLabel('Add effect').selectOption(kind);
  const effectPanel = kind => properties.getByRole('group', { name: effectNames[kind], exact: true });
  const fullArea = await page.locator('.plain-content:has(> .layout-plain)').boundingBox();
  assert.deepEqual(await canvas.boundingBox(), fullArea);
  await canvas.focus();
  assert.equal(await canvas.evaluate(element => getComputedStyle(element).outlineStyle), 'none');
  await button(pane, 'Hide Layers').click();
  await expect(tree).toBeHidden();
  await expect(properties).toBeVisible();
  await button(pane, 'Hide Properties').click();
  await expect(properties).toBeHidden();
  assert.deepEqual(await canvas.boundingBox(), fullArea);
  await expect(button(pane, 'Save layout')).toHaveCount(0);
  await expect(button(pane, 'Export frames')).toBeVisible();
  await expect(button(pane, 'Render frames')).toBeHidden();
  await button(pane, 'Show Layers').click();
  await expect(tree).toBeVisible();
  await expect(properties).toBeHidden();
  await button(pane, 'Show Properties').click();
  await expect(properties).toBeVisible();
  assert.deepEqual(await canvas.boundingBox(), fullArea);

  await expect(canvas.getByText('Legacy <label>')).toBeVisible();
  const zoomLevel = pane.getByLabel('Zoom level', { exact: true });
  await button(toolbar, 'Fit all').click();
  const fitZoom = await zoomLevel.textContent();
  const fitted = await world.getAttribute('transform');
  const visibleArea = await pane.locator('.layout-visible-area').boundingBox();
  const pointer = { x: visibleArea.x + visibleArea.width * .42, y: visibleArea.y + visibleArea.height * .49 };
  const coordinateAtPointer = () => world.evaluate((group, { x, y }) => {
    const point = new DOMPoint(x, y).matrixTransform(group.getScreenCTM().inverse());
    return { x: point.x, y: point.y };
  }, pointer);
  const anchor = await coordinateAtPointer();
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.wheel(0, -120);
  await expect(zoomLevel).not.toHaveText(fitZoom);
  const zoomedAnchor = await coordinateAtPointer();
  assert.ok(Math.hypot(anchor.x - zoomedAnchor.x, anchor.y - zoomedAnchor.y) < 1);
  const wheelZoom = await zoomLevel.textContent();
  const drag = async mouseButton => {
    const before = await world.getAttribute('transform');
    await page.mouse.move(pointer.x, pointer.y);
    await page.mouse.down({ button: mouseButton });
    await page.mouse.move(pointer.x + 60, pointer.y + 30, { steps: 4 });
    await page.mouse.up({ button: mouseButton });
    await expect(world).not.toHaveAttribute('transform', before);
    await expect(zoomLevel).toHaveText(wheelZoom);
  };
  await drag('middle');
  await drag('right');
  await canvas.focus();
  await page.keyboard.down('Space');
  await expect(canvas).toHaveAttribute('data-tool', 'hand');
  await drag('left');
  const beforeScroll = await world.getAttribute('transform');
  await page.mouse.wheel(0, 90);
  await expect(world).not.toHaveAttribute('transform', beforeScroll);
  await expect(zoomLevel).toHaveText(wheelZoom);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 90);
  await page.keyboard.up('Control');
  await expect(zoomLevel).not.toHaveText(wheelZoom);
  await page.keyboard.up('Space');
  const heading = page.locator('.plain-workbench');
  await heading.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await expect(zoomLevel).toHaveText(fitZoom);
  await expect(world).toHaveAttribute('transform', fitted);
  await button(toolbar, 'Pan canvas').click();
  await expect(canvas).toHaveAttribute('data-tool', 'hand');
  await page.keyboard.press('Escape');
  await expect(canvas).toHaveAttribute('data-tool', 'select');
  const board = canvas.locator('[data-frame-id] > svg').first();
  async function place(name, start, end) {
    if (name === 'Text') await button(toolbar, name).click();
    else await chooseTool('Primitives', name === 'Image' ? 'Image / video' : name);
    await expect(canvas).toHaveAttribute('data-tool', name.toLowerCase());
    const rect = await board.boundingBox();
    assert.ok(rect);
    await page.mouse.move(rect.x + rect.width * start[0], rect.y + rect.height * start[1]);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width * end[0], rect.y + rect.height * end[1], { steps: 5 });
    await expect(world.locator('.layout-gesture-outline')).toBeAttached();
    await page.mouse.up();
    await expect(canvas).toHaveAttribute('data-tool', 'select');
  }
  await place('Rectangle', [.14, .30], [.60, .83]);
  await expect(button(tree, 'Rectangle')).toHaveAttribute('aria-pressed', 'true');
  await button(properties, 'Align left').click();
  await expect(properties.getByLabel('X', { exact: true })).toHaveValue('0');
  await properties.getByLabel('X', { exact: true }).fill('90');
  await properties.getByLabel('Radius', { exact: true }).fill('18');
  await properties.getByLabel('Enable stroke').check();
  await addEffect('drop-shadow');
  await effectPanel('drop-shadow').getByLabel('Spread', { exact: true }).fill('3');
  await chooseTool('Linked media', 'Plate.png');
  await place('Image', [.24, .37], [.64, .84]);
  await expect(button(tree, 'Plate.png')).toHaveAttribute('aria-pressed', 'true');
  await properties.getByLabel('Crop image').check();
  await properties.getByLabel('Left %').fill('15');
  await properties.getByRole('spinbutton', { name: 'Opacity %', exact: true }).fill('70');
  await properties.getByLabel('Blend mode').selectOption('multiply');
  await button(properties, 'Rotate 90°').click();
  await button(properties, 'Flip horizontally').click();
  await button(tree, 'Rectangle').click({ modifiers: ['Shift'] });
  await button(tree, 'Group').click();
  await expect(button(tree.locator('.layout-layer-row'), 'Group')).toBeVisible();
  await expect(properties.getByLabel('Blend mode', { exact: true })).toHaveValue('pass-through');
  await properties.getByLabel('Blend mode', { exact: true }).selectOption('normal');
  await expect(properties.getByLabel('Blend mode', { exact: true })).toHaveValue('normal');
  await properties.getByLabel('Blend mode', { exact: true }).selectOption('pass-through');
  await button(tree, 'Rectangle').click();
  await properties.getByLabel('Use as mask').check();
  await expect(tree.getByText('Mask', { exact: true })).toBeVisible();
  await expect(canvas.locator('clipPath').first()).toBeAttached();
  await expect(canvas.locator('image').first()).toBeAttached();
  await chooseTool('Drawing', /^Pen\b/);
  await expect(canvas).toHaveAttribute('data-tool', 'pen');
  const artboard = await board.boundingBox();
  assert.ok(artboard);
  for (const [x, y] of [[.76, .25], [.90, .34], [.76, .44]]) await page.mouse.click(artboard.x + x * artboard.width, artboard.y + y * artboard.height);
  await canvas.press('Enter');
  await expect(button(tree, 'Path')).toHaveAttribute('aria-pressed', 'true');
  await addEffect('drop-shadow');
  await effectPanel('drop-shadow').getByLabel('Show behind transparent areas').check();
  await addEffect('inner-shadow');
  await effectPanel('inner-shadow').getByLabel('Spread', { exact: true }).fill('1');
  await addEffect('layer-blur');
  await effectPanel('layer-blur').getByLabel('Mode').selectOption('progressive');
  await effectPanel('layer-blur').getByLabel('End blur').fill('12');
  await addEffect('noise');
  const noiseMode = effectPanel('noise').getByRole('combobox', { name: /^Mode/ });
  await noiseMode.selectOption('mono');
  await noiseMode.selectOption('multi');
  await noiseMode.selectOption('duo');
  await addEffect('texture');
  await effectPanel('texture').getByLabel('Clip to shape').check();
  await addEffect('background-blur');
  await effectPanel('background-blur').getByLabel('Mode').selectOption('progressive');
  await addEffect('glass');
  await effectPanel('glass').getByLabel('Frost').fill('6');
  await effectPanel('glass').getByRole('checkbox', { name: 'Glass' }).uncheck();
  await effectPanel('glass').getByRole('checkbox', { name: 'Glass' }).check();
  await button(effectPanel('glass'), 'Remove Glass').click();
  await expect(effectPanel('glass')).toHaveCount(0);
  await addEffect('glass');
  await effectPanel('glass').getByLabel('Frost').fill('6');
  const screenshot = await app.evaluate(async ({ BrowserWindow }) => {
    const capture = BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    const image = await Promise.race([capture, new Promise(resolve => setTimeout(() => resolve(null), 5000))]);
    return image?.toPNG().toString('base64');
  });
  if (screenshot) await writeFile(path.join(run, 'layout.png'), Buffer.from(screenshot, 'base64'));
  await button(tree, 'Add frame').click();
  await expect(canvas.locator('[data-frame-id]')).toHaveCount(2);
  await properties.getByLabel('Include in SVG render').uncheck();
  const savedLayout = async () => {
    const node = (await api('view')).space.nodes.find(node => node.id === layout);
    return JSON.parse(node.content.payload);
  };
  await expect.poll(async () => JSON.parse((await savedLayout()).config.canvas)[1]?.exportEnabled).toBe(false);
  assert.deepEqual((await savedLayout()).output, [], 'autosave must not render files');
  const exported = path.join(project, 'delivery', 'Original.svg');
  await renderFrames();
  await expect.poll(() => readFile(exported, 'utf8').catch(() => ''), { timeout: 30_000 }).toContain('Legacy &lt;label&gt;');
  const svg = await readFile(exported, 'utf8');
  assert.match(svg, /<clipPath/);
  assert.match(svg, /rotate\(90\) scale\(-1 1\)/);
  assert.match(svg, /opacity="0\.7" style="mix-blend-mode:multiply"/);
  assert.match(svg, /viewBox="18 0 102 60"/);
  assert.match(svg, /<path d="M[^\"]+ L[^\"]+/);
  assert.match(svg, /<feDropShadow/);
  assert.match(svg, /<feMorphology/);
  assert.match(svg, /<feGaussianBlur/);
  assert.match(svg, /<feTurbulence/);
  assert.match(svg, /<feDisplacementMap/);
  assert.match(svg, /<mask /);
  assert.equal(JSON.parse((await api('view')).space.nodes.find(node => node.id === layout).content.payload).output.length, 1);
  await button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
  await open();
  await expect(canvas.locator('[data-frame-id]')).toHaveCount(2);
  await button(tree, 'Plate.png').click();
  await expect(properties.getByLabel('Left %')).toHaveValue('15');
  await expect(tree).toHaveCSS('background-color', 'rgb(255, 85, 160)');
  await expect(properties).toHaveCSS('border-left-width', '1px');
  await showSettings();
  async function openPaint(label, area = properties) {
    await button(area, label).click();
    const picker = area.getByRole('dialog', { name: label, exact: true });
    await expect(picker).toBeVisible();
    return picker;
  }
  function hexField(picker) {
    return picker.getByRole('textbox', { name: 'Hex', exact: true });
  }
  async function setHex(picker, color) {
    await hexField(picker).fill(color);
    await hexField(picker).press('Enter');
  }
  async function closePaint(picker) {
    await hexField(picker).press('Escape');
    await expect(picker).toBeHidden();
  }
  await workspace.getByLabel('Match panels to canvas').check();
  const canvasPaint = await openPaint('Canvas color', workspace);
  await setHex(canvasPaint, '#26394c');
  await closePaint(canvasPaint);
  await expect(tree).toHaveCSS('background-color', 'rgb(38, 57, 76)');
  await page.evaluate(() => Object.defineProperty(window, 'EyeDropper', { configurable: true, value: class {
    async open() { return { sRGBHex: '#eff4fb' }; }
  } }));
  await workspace.getByLabel('Match panels to canvas').uncheck();
  const panelColor = button(workspace, 'Panel color');
  const panelSampler = button(workspace, 'Panel color eyedropper');
  const swatch = panelColor.locator('.layout-paint-chip');
  const positions = await Promise.all([
    panelColor.locator('.layout-paint-label').boundingBox(),
    panelColor.locator('.layout-paint-chevron').boundingBox(),
    swatch.boundingBox(),
    panelSampler.boundingBox(),
  ]);
  assert.ok(positions.every((box, index) => box && (index === 0 || box.x >= positions[index - 1].x + positions[index - 1].width)));
  await expect(panelColor).toHaveCSS('border-top-width', '0px');
  await panelSampler.click();
  await expect(workspace.getByRole('dialog', { name: 'Panel color', exact: true })).toBeHidden();
  await expect(swatch.locator('span')).toHaveCSS('background-color', 'rgb(239, 244, 251)');
  await expect(tree).toHaveCSS('background-color', 'rgb(239, 244, 251)');
  await expect(properties).toHaveCSS('background-color', 'rgb(239, 244, 251)');
  await expect(pane).toHaveCSS('background-color', 'rgb(38, 57, 76)');
  await hideSettings();

  await button(tree.getByRole('list', { name: 'Framework elements' }), 'Group').dblclick();
  const rename = tree.getByRole('textbox', { name: 'Rename element' });
  await expect(rename).toBeFocused();
  await rename.fill('Masked plate');
  await rename.press('Enter');
  await expect(button(tree, 'Masked plate')).toBeFocused();
  await button(tree, 'Masked plate').dblclick();
  await rename.fill('Ignored');
  await rename.press('Escape');
  await expect(button(tree, 'Masked plate')).toBeVisible();
  await expect(pane).toBeVisible();

  await button(tree, 'Frame 2').click({ modifiers: ['Control'] });
  await expect(properties.getByText('2 elements selected')).toBeVisible();
  await expect(button(tree, 'Masked plate')).toHaveAttribute('aria-pressed', 'true');
  await button(tree, 'Frame 2').dblclick();
  await rename.fill('Temporary frame!');
  await rename.press('Backspace');
  await expect(rename).toHaveValue('Temporary frame');
  await rename.press('Enter');
  await expect(button(tree, 'Temporary frame')).toBeFocused();
  await page.keyboard.press('Backspace');
  await expect(canvas.locator('[data-frame-id]')).toHaveCount(1);
  await button(toolbar, 'Fit all').click();
  await place('Rectangle', [.52, .12], [.62, .21]);
  const extraRectangle = button(tree.locator(':scope > ul > li > ul > li > .layout-layer-row'), 'Rectangle');
  await extraRectangle.dblclick();
  await rename.fill('Temporary rectangle');
  await rename.press('Enter');
  await place('Ellipse', [.69, .08], [.76, .20]);
  await button(tree, 'Ellipse').click();
  await button(tree, 'Temporary rectangle').click({ modifiers: ['Shift'] });
  await expect(properties.getByText('2 elements selected')).toBeVisible();
  await button(tree, 'Ellipse').click({ modifiers: ['Control'] });
  await expect(button(tree, 'Ellipse')).toHaveAttribute('aria-pressed', 'false');
  await expect(button(tree, 'Temporary rectangle')).toHaveAttribute('aria-pressed', 'true');

  const firstRow = await button(tree, 'Ellipse').boundingBox();
  const lastRow = await button(tree, 'Temporary rectangle').boundingBox();
  await page.mouse.move(firstRow.x + 35, firstRow.y + firstRow.height / 2);
  await page.mouse.down();
  await page.mouse.move(lastRow.x + 35, lastRow.y + lastRow.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(properties.getByText('2 elements selected')).toBeVisible();

  const view = await board.boundingBox();
  const mouseOnBoard = async (x, y) => page.mouse.move(view.x + view.width * x, view.y + view.height * y);
  await mouseOnBoard(.57, .17);
  await page.mouse.down();
  await page.mouse.up();
  await expect(button(tree, 'Temporary rectangle')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(tree, 'Ellipse')).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.down('Shift');
  await mouseOnBoard(.725, .14);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(properties.getByText('2 elements selected')).toBeVisible();
  await page.keyboard.down('Control');
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up('Control');
  await expect(button(tree, 'Ellipse')).toHaveAttribute('aria-pressed', 'false');

  await mouseOnBoard(.49, .06);
  await page.mouse.down();
  await mouseOnBoard(.78, .23);
  await expect(canvas.locator('.layout-gesture-outline')).toBeAttached();
  await page.mouse.up();
  await expect(properties.getByText('2 elements selected')).toBeVisible();
  await expect(button(tree, 'Ellipse')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(tree, 'Temporary rectangle')).toHaveAttribute('aria-pressed', 'true');
  const combine = toolbar.getByRole('combobox', { name: 'Combine selected layers' });
  await combine.selectOption('union');
  await expect(button(tree, 'Union')).toHaveAttribute('aria-pressed', 'true');
  const booleanMode = properties.getByRole('combobox', { name: 'Boolean operation' });
  await expect(booleanMode).toHaveValue('union');
  await booleanMode.selectOption('exclude');
  await expect(button(tree, 'Exclude')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(tree, 'Ellipse')).toBeVisible();
  await expect(button(tree, 'Temporary rectangle')).toBeVisible();
  await renderFrames();
  await expect.poll(() => readFile(exported, 'utf8').catch(() => ''), { timeout: 30_000 }).toContain('operator="xor"');
  await button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
  await open();
  await button(tree, 'Exclude').click();
  await expect(booleanMode).toHaveValue('exclude');
  await button(tree, 'Release Boolean operands').click();
  await expect(button(tree, 'Ellipse')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(tree, 'Temporary rectangle')).toHaveAttribute('aria-pressed', 'true');
  await pane.focus();
  await page.keyboard.press('Delete');
  await expect(button(tree, 'Ellipse')).toHaveCount(0);
  await expect(button(tree, 'Temporary rectangle')).toHaveCount(0);
  await expect(button(tree, 'Masked plate')).toBeVisible();

  await canvas.locator('[data-frame-label]').dblclick();
  await rename.fill('Renamed original');
  await rename.press('Enter');
  await expect(canvas.locator('[data-frame-label]')).toHaveText('Renamed original');
  await button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
  await expect(pane).toBeHidden();
  await open();
  await expect(canvas.locator('[data-frame-label]')).toHaveText('Renamed original');
  await expect(tree).toHaveCSS('background-color', 'rgb(239, 244, 251)');
  await expect(pane).toHaveCSS('background-color', 'rgb(38, 57, 76)');
  await button(tree, 'Path').click();
  await expect(effectPanel('glass').getByLabel('Frost')).toHaveValue('6');
  await expect(effectPanel('layer-blur').getByLabel('End blur')).toHaveValue('12');
  await button(toolbar, 'Add Adjustment Layer').click();
  const adjustmentRow = button(tree, 'Adjustment Layer');
  await expect(adjustmentRow).toHaveAttribute('aria-pressed', 'true');
  const rowBelow = adjustmentRow.locator('xpath=ancestor::li[1]/following-sibling::li[1]');
  await expect(button(rowBelow, 'Path')).toBeVisible();
  await expect(properties.getByLabel('Width', { exact: true })).toHaveCount(0);
  await addEffect('layer-blur');
  await effectPanel('layer-blur').getByLabel('Blur', { exact: true }).fill('16');
  await properties.getByRole('spinbutton', { name: 'Opacity %', exact: true }).fill('65');
  await properties.getByLabel('Blend mode', { exact: true }).selectOption('screen');
  await button(tree, 'Lower layer').click();
  await expect(button(adjustmentRow.locator('xpath=ancestor::li[1]/preceding-sibling::li[1]'), 'Path')).toBeVisible();
  await button(tree, 'Raise layer').click();
  await renderFrames();
  const adjustedFile = path.join(project, 'delivery', 'Renamed original.svg');
  await expect.poll(() => readFile(adjustedFile, 'utf8').catch(() => ''), { timeout: 30_000 }).toContain('k2="0.65"');
  assert.match(await readFile(adjustedFile, 'utf8'), /<feBlend [^>]*mode="screen"/);
  await button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
  await open();
  await adjustmentRow.click();
  await expect(properties.getByRole('spinbutton', { name: 'Opacity %', exact: true })).toHaveValue('65');
  await expect(effectPanel('layer-blur').getByLabel('Blur', { exact: true })).toHaveValue('16');
  await expect(properties.getByLabel('Blend mode', { exact: true })).toHaveValue('screen');
  await expect(button(rowBelow, 'Path')).toBeVisible();

  const tile = { id: 'tile', kind: 'rectangle', x: 30, y: 20, width: 100, height: 60, fill: '#fe6700', text: '' };
  const band = { ...tile, id: 'band', x: 80, y: 0, width: 80, height: 100, fill: '#1642f9' };
  const frame = { id: 'test', name: 'Effects sample', width: 160, height: 100, fill: '#f0ff0e', items: [] };
  const sample = (items, preview, prefix) => `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100">${paintLayoutFrame({ ...frame, items }, new Map(), prefix, preview)}</svg>`;
  const linear = { kind: 'gradient', type: 'linear', angle: 90,
    stops: [{ color: '#ff0000', offset: 0 }, { color: '#0000ff', offset: 100 }], opacity: 100 };
  const checker = { kind: 'pattern', type: 'checker', first: '#000000', second: '#ffffff', size: 20, opacity: 100 };
  const paintItems = [
    { ...tile, id: 'gradient', x: 0, y: 0, width: 80, height: 60, fill: linear },
    { ...band, fill: checker },
    { ...tile, id: 'line', kind: 'line', x: 0, y: 65, width: 80, height: 0, fill: linear, stroke: { color: linear, width: 4 } },
    { ...tile, id: 'shadow', x: 10, y: 74, width: 54, height: 12, fill: '#ffffff',
      effects: [{ ...newLayoutEffect('drop-shadow'), y: 8, blur: 0, color: linear, opacity: 100 }] },
  ];
  const paintPixels = await page.evaluate(async svgs => Promise.all(svgs.map(async markup => {
    const image = new Image();
    image.src = 'data:image/svg+xml,' + encodeURIComponent(markup);
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return [[5, 30], [75, 30], [85, 5], [95, 5], [5, 65], [75, 65], [14, 90], [60, 90]]
      .map(([x, y]) => Array.from(context.getImageData(x, y, 1, 1).data));
  })), [sample(paintItems, true, 'paint-canvas'), sample(paintItems, false, 'paint-svg')]);
  assert.deepEqual(paintPixels[0], paintPixels[1], 'paint preview and SVG must agree');
  const [redFill, blueFill, black, white, redLine, blueLine, redShadow, blueShadow] = paintPixels[1];
  assert.ok(redFill[0] > 230 && blueFill[2] > 230);
  assert.deepEqual(black, [0, 0, 0, 255]);
  assert.deepEqual(white, [255, 255, 255, 255]);
  assert.ok(redLine[0] > 230 && blueLine[2] > 230, 'horizontal line must render its gradient stroke');
  assert.ok(redShadow[0] > redShadow[2] && blueShadow[0] < blueShadow[2] && redShadow[1] === 0,
    'the shadow must use the gradient colors');
  const variants = Object.keys(effectNames).flatMap(kind => {
    const effect = newLayoutEffect(kind);
    if (kind.endsWith('blur')) return [effect, { ...effect, mode: 'progressive', blur: 0, endBlur: 36 }];
    if (kind === 'noise') return [effect, { ...effect, mode: 'mono' }, { ...effect, mode: 'multi' }];
    if (kind === 'texture') return [effect, { ...effect, clip: true }];
    return [effect];
  });
  for (const effect of variants) {
    const items = [band, { ...tile, fillEnabled: effect.kind !== 'background-blur', effects: [effect] }];
    validateLayoutFrame({ ...frame, items });
    const before = [band, { ...items[1], effects: [] }];
    const raster = await page.evaluate(async ([preview, exported, baseline]) => {
      async function pixels(svg) {
        const img = new Image();
        img.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const context = canvas.getContext('2d');
        context.drawImage(img, 0, 0);
        return context.getImageData(0, 0, canvas.width, canvas.height).data;
      }
      const [live, file, original] = await Promise.all([pixels(preview), pixels(exported), pixels(baseline)]);
      return { differences: file.filter((value, index) => value !== live[index]).length,
        changed: file.filter((value, index) => Math.abs(value - original[index]) > 4).length,
        rightEdge: Array.from(file.slice((54 * 160 + 86) * 4, (54 * 160 + 86) * 4 + 4)),
        originalEdge: Array.from(original.slice((54 * 160 + 86) * 4, (54 * 160 + 86) * 4 + 4)) };
    }, [sample(items, true, 'preview'), sample(items, false, 'export'), sample(before, false, 'baseline')]);
    assert.equal(raster.differences, 0, `preview raster differs from export for ${effect.kind}`);
    assert.ok(raster.changed > 10, `no visible result for ${effect.kind}`);
    if (effect.kind === 'background-blur' && effect.mode === 'progressive') {
      assert.ok(raster.rightEdge[0] > raster.originalEdge[0], 'the lower blue band must blur with the neighboring yellow area');
    }
  }

  const lowerRed = { ...tile, id: 'lower-red', x: 25, y: 20, width: 30, height: 60 };
  const lowerBlue = { ...lowerRed, id: 'lower-blue', x: 68, fill: '#1642f9' };
  const upper = { ...lowerRed, id: 'upper', x: 117, fill: '#11b345' };
  const adjustment = { ...tile, id: 'adjustment', kind: 'adjustment',
    effects: [{ ...newLayoutEffect('layer-blur'), blur: 20 }] };
  const group = { ...tile, id: 'layer-group', kind: 'group', x: 0, y: 0, width: 160, height: 100,
    children: [lowerRed, adjustment] };
  const baseline = [lowerRed, lowerBlue, upper];
  const layers = [lowerRed, lowerBlue, adjustment, upper];
  const comparisons = [
    baseline, layers, [lowerRed, lowerBlue, { ...adjustment, opacity: 50 }, upper],
    [lowerRed, lowerBlue, { ...adjustment, hidden: true }, upper],
    [lowerBlue, group, upper],
    [lowerRed, lowerBlue, adjustment, { ...adjustment, id: 'second-adjustment' }, upper],
  ];
  const pixels = await page.evaluate(async svgs => {
    const points = [[20, 45], [99, 45], [118, 45]];
    return Promise.all(svgs.map(async svg => {
      const img = new Image();
      img.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 100;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data));
    }));
  }, [...comparisons.map(items => sample(items, false, 'adjustment-export')), sample(layers, true, 'adjustment-preview')]);
  const [plain, full, half, hidden, grouped, stacked, live] = pixels;
  assert.deepEqual(full, live, 'adjustment preview and SVG must agree');
  assert.deepEqual(plain, hidden, 'a hidden adjustment must have no effect');
  assert.notDeepEqual(full[0], plain[0], 'the first lower layer must blur');
  assert.notDeepEqual(full[1], plain[1], 'the second lower layer must blur');
  assert.deepEqual(full[2], plain[2], 'the upper layer edge must remain sharp');
  assert.ok(Math.abs(half[0][1] - (full[0][1] + plain[0][1]) / 2) <= 2, 'adjustment opacity must mix the original and adjusted layer composite');
  assert.notDeepEqual(grouped[0], plain[0], 'an adjustment must affect a sibling in its group');
  assert.deepEqual(grouped[1], plain[1], 'a group adjustment must leave a lower layer in the parent unchanged');
  assert.notDeepEqual(stacked[0], full[0], 'a second adjustment must process the first adjustment result');

  const backdrop = { ...tile, id: 'blend-base', x: 0, y: 0, width: 75, height: 100, fill: '#ccaa44' };
  const overlay = { ...tile, id: 'blend-overlay', x: 30, y: 20, width: 70, height: 60, fill: '#9977dd' };
  const blendSample = (layer, preview = false) => sample([backdrop, layer], preview, 'blend');
  const isolated = { ...group, children: [{ ...overlay, blend: 'multiply' }], blend: 'normal' };
  const passthrough = { ...isolated, blend: 'pass-through' };
  const cases = [
    ...blendModes.map(blend => blendSample({ ...overlay, blend })),
    blendSample({ ...overlay, blend: 'plus-darker' }, true),
    blendSample(isolated), blendSample(passthrough),
    blendSample({ ...passthrough, x: 10, children: [{ ...overlay, x: 20, blend: 'plus-darker' }] }),
    blendSample({ ...overlay, blend: 'plus-darker', opacity: 50 }),
    blendSample({ ...passthrough, opacity: 50 }),
    blendSample({ ...passthrough, effects: [{ ...newLayoutEffect('layer-blur'), blur: 0 }] }),
    sample([backdrop, { ...adjustment, blend: 'multiply', effects: [{ ...newLayoutEffect('layer-blur'), blur: 0 }] }], false, 'blend-adjustment'),
  ];
  const colors = await page.evaluate(async svgs => Promise.all(svgs.map(async svg => {
    const img = new Image();
    img.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 100;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return [[55, 50], [90, 50]].map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]);
  })), cases);
  const modes = new Map(blendModes.map((mode, index) => [mode, colors[index]]));
  const [previewColor, isolatedColor, passColor, nestedColor, fadedColor, fadedGroup, filteredGroup, multipliedAdjustment] = colors.slice(blendModes.length);
  assert.deepEqual(modes.get('normal')[0], [153, 119, 221, 255]);
  const multiply = modes.get('multiply')[0];
  assert.equal(multiply[3], 255);
  assert.ok(multiply.slice(0, 3).every((value, index) => Math.abs(value - [122, 79, 59][index]) <= 1),
    `Multiply rendered ${multiply}`);
  assert.deepEqual(modes.get('plus-lighter')[0], [255, 255, 255, 255]);
  assert.ok(modes.get('plus-darker')[0].every((value, index) => Math.abs(value - [102, 34, 34, 255][index]) <= 1),
    `Plus darker rendered ${modes.get('plus-darker')[0]}`);
  for (const mode of blendModes.filter(value => !['normal', 'pass-through'].includes(value))) {
    assert.notDeepEqual(modes.get(mode)[0], modes.get('normal')[0], `invalid or ineffective blend mode ${mode}`);
  }
  assert.deepEqual(previewColor, modes.get('plus-darker'));
  assert.deepEqual(isolatedColor, modes.get('normal'));
  assert.deepEqual(passColor, modes.get('multiply'));
  assert.deepEqual(nestedColor, modes.get('plus-darker'));
  assert.ok(fadedColor[0].every((value, index) => Math.abs(value - [153, 102, 51, 255][index]) <= 1));
  assert.ok(fadedGroup[0].every((value, index) => Math.abs(value - [163, 125, 64, 255][index]) <= 1),
    `Pass-through group at 50% rendered ${fadedGroup[0]}`);
  assert.deepEqual(filteredGroup, passColor);
  assert.ok(multipliedAdjustment[0].every((value, index) => Math.abs(value - [163, 113, 18, 255][index]) <= 1));

  const lowerOperand = { ...tile, id: 'lower-operand', x: 0, y: 0, width: 65, height: 60, fill: '#f00000' };
  const upperOperand = { ...tile, id: 'upper-operand', x: 35, y: 0, width: 65, height: 60, fill: '#0032f0' };
  const operations = Object.keys(booleanOperations);
  const booleanCases = operations.flatMap(operation => {
    const compound = { ...tile, id: 'compound', kind: 'boolean', operation, children: [lowerOperand, upperOperand] };
    validateLayoutFrame({ ...frame, items: [compound] });
    return [sample([compound], true, 'boolean-preview'), sample([compound], false, 'boolean-export')];
  });
  const booleanPixels = await page.evaluate(async svgs => Promise.all(svgs.map(async svg => {
    const img = new Image();
    img.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 100;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return [15, 50, 80, 115].map(x => [...ctx.getImageData(x, 45, 1, 1).data]);
  })), booleanCases);
  const backgroundColor = [240, 255, 14, 255];
  const lowerColor = [240, 0, 0, 255];
  const upperColor = [0, 50, 240, 255];
  const expected = {
    union: [backgroundColor, lowerColor, upperColor, upperColor],
    subtract: [backgroundColor, lowerColor, backgroundColor, backgroundColor],
    intersect: [backgroundColor, backgroundColor, lowerColor, backgroundColor],
    exclude: [backgroundColor, lowerColor, backgroundColor, upperColor],
  };
  operations.forEach((operation, index) => {
    const [preview, file] = booleanPixels.slice(index * 2, index * 2 + 2);
    assert.deepEqual(preview, file, operation + ' preview must agree with export');
    assert.deepEqual(file, expected[operation], operation + ' must cover the expected artwork regions');
  });

  await button(tree, 'Plate.png').click();
  await page.keyboard.press('Backspace');
  await expect(button(tree, 'Plate.png')).toHaveCount(0);
  await place('Rectangle', [.28, .30], [.48, .58]);
  await chooseTool('Linked media', 'Plate.png');
  await place('Image', [.35, .33], [.54, .55]);
  await button(tree, 'Rectangle').click({ modifiers: ['Control'] });
  await combine.selectOption('intersect');
  await expect(button(tree, 'Intersect')).toHaveAttribute('aria-pressed', 'true');
  await renderFrames();
  await expect.poll(() => readFile(adjustedFile, 'utf8').catch(() => ''), { timeout: 30_000 })
    .toContain('<feComposite in="lower" in2="upper" operator="in"');
  assert.match(await readFile(adjustedFile, 'utf8'), /<image [^>]*href="data:image\/png;base64,/);

  await place('Text', [.50, .50], [.79, .68]);
  await expect(properties.getByRole('heading', { name: 'Typography', exact: true })).toBeVisible();
  await properties.getByLabel('Layer name').fill('Typography sample');
  const text = 'Кадр первый\nFilm title';
  const content = properties.getByLabel('Content', { exact: true });
  const widthField = properties.getByLabel('Width', { exact: true });
  const heightField = properties.getByLabel('Height', { exact: true });
  const font = properties.getByLabel('Font family', { exact: true });
  await content.fill(text);
  await font.fill('Times New Roman');
  await font.press('Enter');
  await properties.getByLabel('Font style', { exact: true }).selectOption('700-italic');
  await properties.getByLabel('Font size', { exact: true }).fill('48');
  await properties.getByLabel('Auto line height').uncheck();
  await properties.getByLabel('Line height', { exact: true }).fill('65');
  await properties.getByLabel('Letter spacing %', { exact: true }).fill('5');
  await button(properties, 'Auto width').click();
  await expect(widthField).toBeDisabled();
  await expect(heightField).toHaveValue('130');
  await expect(heightField).toBeDisabled();
  assert.ok(Number(await widthField.inputValue()) > 200);
  const textId = await button(tree, 'Typography sample').locator('..').getAttribute('data-layout-layer');
  const inline = canvas.locator(`g[data-layout-layer="${textId}"] > text, g[data-layout-layer="${textId}"] > g[clip-path] > text`);
  await expect(inline.locator('tspan')).toHaveCount(2);
  await button(properties, 'Auto height').click();
  await widthField.fill('115');
  await expect(heightField).toBeDisabled();
  assert.ok(Number(await heightField.inputValue()) > 130);
  assert.equal((await inline.locator('tspan').allTextContents()).join('').replaceAll(' ', ''), text.replace(/\s/g, ''));
  await expect(canvas.locator('[data-resize]')).toHaveCount(2);
  await button(properties, 'Fixed size').click();
  await widthField.fill('380');
  await heightField.fill('160');
  await button(properties, 'Center text horizontally').click();
  await button(properties, 'Align text to bottom').click();
  await expect(inline.locator('tspan')).toHaveCount(2);
  await expect(inline).toHaveAttribute('text-anchor', 'middle');
  await expect(inline).toHaveAttribute('font-weight', '700');
  await expect(inline).toHaveAttribute('font-style', 'italic');
  await expect(inline).toHaveAttribute('letter-spacing', '2.4');
  const inlineMarkup = await inline.evaluate(element => element.outerHTML);
  await renderFrames();
  await expect.poll(() => readFile(adjustedFile, 'utf8').catch(() => ''), { timeout: 30_000 }).toContain('Кадр первый');
  const matchMarkup = await page.evaluate(([before, after]) => {
    const parser = new DOMParser();
    const svg = markup => parser.parseFromString(markup, 'image/svg+xml');
    const live = svg(`<svg xmlns="http://www.w3.org/2000/svg">${before}</svg>`).querySelector('text');
    const exported = Array.from(svg(after).querySelectorAll('text')).find(node => node.textContent.includes('Кадр первый'));
    return !!live && !!exported && live.isEqualNode(exported);
  }, [inlineMarkup, await readFile(adjustedFile, 'utf8')]);
  assert.equal(matchMarkup, true, 'SVG must use the same typography and line positions as the canvas');
  await button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
  await open();
  await button(tree, 'Typography sample').click();
  await expect(font).toHaveValue('Times New Roman');
  await expect(content).toHaveValue(text);
  await expect(properties.getByLabel('Font style', { exact: true })).toHaveValue('700-italic');
  await expect(properties.getByLabel('Line height', { exact: true })).toHaveValue('65');
  await expect(button(properties, 'Fixed size')).toHaveAttribute('aria-pressed', 'true');

  await place('Arrow', [.33, .23], [.19, .13]);
  await expect(button(tree, 'Arrow')).toHaveAttribute('aria-pressed', 'true');
  const direction = properties.getByLabel('Reverse direction');
  await expect(direction).toBeChecked();
  const arrow = canvas.locator('path[stroke-linejoin="round"]:not([stroke="transparent"])');
  const reversePath = await arrow.getAttribute('d');
  await direction.uncheck();
  await expect(arrow).not.toHaveAttribute('d', reversePath);
  const movedFrom = await arrow.getAttribute('d');
  const tipHandle = button(canvas, 'Move arrowhead');
  const tip = await tipHandle.boundingBox();
  assert(tip);
  await page.mouse.move(tip.x + tip.width / 2, tip.y + tip.height / 2);
  await page.mouse.down();
  await page.mouse.move(tip.x + tip.width / 2 + 34, tip.y + tip.height / 2 + 16, { steps: 5 });
  await page.mouse.up();
  await expect(arrow).not.toHaveAttribute('d', movedFrom);
  await place('Polygon', [.41, .09], [.50, .22]);
  await expect(button(tree, 'Polygon')).toHaveAttribute('aria-pressed', 'true');
  await expect(properties.getByLabel('Sides', { exact: true })).toHaveValue('3');
  await properties.getByLabel('Sides', { exact: true }).fill('6');
  const polygon = canvas.locator('polygon').first();
  assert.equal((await polygon.getAttribute('points')).split(' ').length, 6);
  await place('Star', [.54, .09], [.64, .22]);
  await expect(button(tree, 'Star')).toHaveAttribute('aria-pressed', 'true');
  await properties.getByLabel('Points', { exact: true }).fill('7');
  await properties.getByLabel('Inner radius %', { exact: true }).fill('38');
  assert.equal((await canvas.locator('polygon').last().getAttribute('points')).split(' ').length, 14);
  await place('Line', [.67, .15], [.76, .15]);
  await expect(button(tree, 'Line')).toHaveAttribute('aria-pressed', 'true');
  await expect(world.locator('line:not([stroke="transparent"])')).toBeAttached();
  await chooseTool('Linked media', 'Motion.webm');
  await place('Image', [.74, .34], [.90, .55]);
  const videoRow = button(tree, 'Motion.webm');
  await expect(videoRow).toHaveAttribute('aria-pressed', 'true');
  await expect(properties.getByRole('heading', { name: 'Video frame', exact: true })).toBeVisible();
  const videoId = await videoRow.locator('..').getAttribute('data-layout-layer');
  const poster = canvas.locator(`g[data-layout-layer="${videoId}"] image`);
  await expect(poster).toHaveAttribute('href', /^data:image\/png/);
  const posterSource = await poster.getAttribute('href');
  await renderFrames();
  await expect.poll(() => readFile(adjustedFile, 'utf8').catch(() => ''), { timeout: 30_000 }).toContain('stroke-linejoin="round"');
  const mediaPixels = await page.evaluate(async ([preview, svg]) => {
    const media = Array.from(new DOMParser().parseFromString(svg, 'image/svg+xml').querySelectorAll('image'))
      .map(element => element.getAttribute('href'));
    async function read(src) {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return Array.from(ctx.getImageData(48, 32, 1, 1).data);
    }
    return Promise.all([preview, ...media].map(read));
  }, [posterSource, await readFile(adjustedFile, 'utf8')]);
  const magenta = ([red, green, blue, alpha]) => red > 225 && green < 25 && blue > 225 && alpha === 255;
  assert.ok(magenta(mediaPixels[0]), `canvas video poster must display the first frame, got ${mediaPixels[0]}`);
  assert.ok(mediaPixels.slice(1).some(magenta), `the SVG must contain the first frame, got ${mediaPixels.slice(1)}`);
  assert.ok(mediaPixels.slice(1).some(pixel => pixel.every((value, channel) => value === mediaPixels[0][channel])),
    'the poster and SVG must use the same decoded colors');

  await chooseTool('Drawing', /^Pencil\b/);
  await expect(canvas).toHaveAttribute('data-tool', 'pencil');
  await canvas.press('p');
  await expect(drawingTool).toHaveText('Pen');
  await canvas.press('Shift+P');
  await expect(drawingTool).toHaveText('Pencil');
  const pencilBoard = await board.boundingBox();
  const pencilPoint = (x, y) => page.mouse.move(pencilBoard.x + pencilBoard.width * x, pencilBoard.y + pencilBoard.height * y);
  const pencilPreview = world.locator('[data-pencil-draft]');
  await pencilPoint(.24, .67);
  await page.mouse.down();
  await pencilPoint(.31, .70);
  await expect(pencilPreview).toBeAttached();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(pencilPreview).toHaveCount(0);
  await expect(button(tree, 'Pencil')).toHaveCount(0);
  await expect(pane).toBeVisible();

  await pencilPoint(.20, .72);
  await page.mouse.down();
  for (let step = 1; step <= 145; step++) {
    const t = step / 145;
    await pencilPoint(.20 + .5 * t, .72 + .05 * Math.sin(t * Math.PI * 4));
  }
  await expect(pencilPreview).toBeAttached();
  await page.mouse.up();
  const pencilRow = button(tree, 'Pencil');
  await expect(pencilRow).toHaveAttribute('aria-pressed', 'true');
  await expect(drawingTool).toHaveText('Pencil');
  await expect(pencilPreview).toHaveCount(0);
  const pencilId = await pencilRow.locator('..').getAttribute('data-layout-layer');
  const pencilPath = world.locator(`g[data-layout-layer="${pencilId}"] > path`);
  const freehand = await pencilPath.getAttribute('d');
  assert.ok((freehand.match(/ L/g) ?? []).length > 5 && (freehand.match(/ L/g) ?? []).length <= 127);
  assert.doesNotMatch(freehand, /Z$/);
  await renderFrames();
  await expect.poll(() => readFile(adjustedFile, 'utf8').catch(() => ''), { timeout: 30_000 }).toContain(`d="${freehand}"`);
  await button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
  await open();
  await expect(pencilRow).toBeVisible();
  await expect(pencilPath).toHaveAttribute('d', freehand);

  await place('Rectangle', [.12, .14], [.32, .30]);
  await properties.getByLabel('Layer name').fill('Paint sample');
  const fillPaint = await openPaint('Fill color');
  await button(fillPaint, 'Gradient').click();
  await setHex(fillPaint, '#ff0000');
  await button(fillPaint, 'Stop 2').click();
  await setHex(fillPaint, '#0000ff');
  await fillPaint.getByRole('spinbutton', { name: 'Opacity %', exact: true }).fill('85');
  await closePaint(fillPaint);
  await properties.getByLabel('Enable stroke').check();
  const strokePaint = await openPaint('Stroke color');
  await button(strokePaint, 'Pattern').click();
  await strokePaint.getByRole('combobox', { name: 'Pattern preset' }).selectOption('checker');
  await strokePaint.getByRole('spinbutton', { name: 'Tile size' }).fill('12');
  await closePaint(strokePaint);
  await button(tree, 'Renamed original').click();
  const framePaint = await openPaint('Frame color');
  await button(framePaint, 'Gradient').click();
  await framePaint.getByRole('combobox', { name: 'Gradient type' }).selectOption('radial');
  await closePaint(framePaint);
  await renderFrames();
  await expect.poll(() => readFile(adjustedFile, 'utf8').catch(() => ''), { timeout: 30_000 }).toContain('fill-opacity="0.85"');
  const paintSvg = await readFile(adjustedFile, 'utf8');
  assert.match(paintSvg, /<linearGradient /);
  assert.match(paintSvg, /<radialGradient /);
  assert.match(paintSvg, /<pattern [^>]+width="12" height="12"/);
  await button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
  await open();
  await button(tree, 'Paint sample').click();
  const reopenedFill = await openPaint('Fill color');
  await expect(button(reopenedFill, 'Gradient')).toHaveAttribute('aria-pressed', 'true');
  await expect(hexField(reopenedFill)).toHaveValue('#ff0000');
  await expect(reopenedFill.getByRole('spinbutton', { name: 'Opacity %', exact: true })).toHaveValue('85');
  await closePaint(reopenedFill);
  const reopenedStroke = await openPaint('Stroke color');
  await expect(reopenedStroke.getByRole('combobox', { name: 'Pattern preset' })).toHaveValue('checker');
  await closePaint(reopenedStroke);

  await button(tree, 'Renamed original').click();
  const frameName = properties.getByRole('textbox', { name: 'Frame name', exact: true });
  await frameName.fill('');
  await expect(pane.getByRole('alert')).toHaveText('Name every Framework frame.');
  await button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
  await expect(frameName).toBeVisible();
  await frameName.fill('Saved on close');
  await button(page, 'Close Layout studio').click();
  await expect(pane).toBeHidden();
  await expect(page.getByRole('dialog', { name: 'Unsaved changes' })).toHaveCount(0);
  await choose(project);
  await chromeCommand(page, 'File', 'Open Project…');
  await open();
  await expect(button(tree, 'Saved on close')).toBeVisible();
  await expect(button(tree, 'Paint sample')).toBeVisible();

  await button(tree, 'Saved on close').click();
  const transparency = properties.getByRole('checkbox', { name: 'Transparent', exact: true });
  await transparency.check();
  await expect(canvas.locator('.layout-artboard-outline')).toHaveCount(0);
  await transparency.uncheck();
  await expect(canvas.locator('.layout-artboard-outline')).toHaveCount(1);
  await showSettings();
  const accentPaint = await openPaint('Accent color', workspace);
  await setHex(accentPaint, '#1954cf');
  await closePaint(accentPaint);
  await expect(button(toolbar, 'Select')).toHaveCSS('background-color', 'rgb(25, 84, 207)');
  const borderPaint = await openPaint('Panel border color', workspace);
  await setHex(borderPaint, '#a21c93');
  await closePaint(borderPaint);
  await expect(tree).toHaveCSS('border-right-color', 'rgb(162, 28, 147)');
  await expect(properties).toHaveCSS('border-left-color', 'rgb(162, 28, 147)');
  const rulers = workspace.getByLabel('Show rulers and guides');
  await rulers.check();
  const topRuler = canvas.getByRole('button', { name: 'Horizontal ruler', exact: true });
  const leftRuler = canvas.getByRole('button', { name: 'Vertical ruler', exact: true });
  const rulerBox = await topRuler.boundingBox();
  const leftRulerBox = await leftRuler.boundingBox();
  async function pointerDrag(from, to, button = 'left') {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down({ button });
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up({ button });
  }
  await pointerDrag({ x: rulerBox.x + 57, y: rulerBox.y + 9 }, { x: rulerBox.x + 57, y: rulerBox.y + 180 });
  await pointerDrag({ x: leftRulerBox.x + 8, y: leftRulerBox.y + 70 }, { x: leftRulerBox.x + 145, y: leftRulerBox.y + 70 });
  await expect(canvas.locator('.layout-guide')).toHaveCount(2);
  await expect.poll(async () => JSON.parse((await savedLayout()).config.guides).map(guide => guide.axis).sort()).toEqual(['x', 'y']);
  await rulers.uncheck();
  await expect(canvas.locator('.layout-guide')).toHaveCount(0);
  await rulers.check();
  await expect(canvas.locator('.layout-guide')).toHaveCount(2);
  await canvas.locator('.layout-guide[data-axis=x]').press('Delete');
  await expect(canvas.locator('.layout-guide')).toHaveCount(1);
  await rulers.uncheck();
  await hideSettings();

  const firstBoard = await board.boundingBox();
  const center = { x: firstBoard.x + firstBoard.width / 2, y: firstBoard.y + firstBoard.height / 2 };
  await pointerDrag(center, { x: center.x, y: center.y + 120 }, 'right');
  const movedBoard = await board.boundingBox();
  const start = { x: movedBoard.x + movedBoard.width / 4, y: movedBoard.y - 80 };
  await chooseTool('Primitives', 'Rectangle');
  await page.keyboard.down('Shift');
  await pointerDrag(start, { x: start.x + 47, y: start.y + 20 });
  await page.keyboard.up('Shift');
  await properties.getByLabel('Layer name').fill('Loose square');
  const looseRow = button(tree, 'Loose square');
  await expect(looseRow).toHaveAttribute('aria-pressed', 'true');
  const looseId = await looseRow.locator('..').getAttribute('data-layout-layer');
  const loose = canvas.locator(`[data-canvas-layer-owner] g[data-layout-layer="${looseId}"]`).first();
  await expect(loose).toBeVisible();
  await expect.poll(async () => {
    const [square] = JSON.parse((await savedLayout()).config.canvasLayers);
    return square?.width - square?.height;
  }).toBe(0);
  await page.keyboard.down('Control');
  await pointerDrag({ x: start.x + 17, y: start.y + 17 }, { x: start.x + 87, y: start.y + 17 });
  await page.keyboard.up('Control');
  const copiedSquare = button(tree, 'Loose square copy');
  await expect(copiedSquare).toHaveAttribute('aria-pressed', 'true');
  await expect(looseRow).toBeVisible();
  await page.keyboard.press('Backspace');
  await expect(copiedSquare).toHaveCount(0);

  const frameButton = button(tree, 'Saved on close');
  await looseRow.click();
  const loosePaint = await openPaint('Fill color');
  await setHex(loosePaint, '#531dce');
  await closePaint(loosePaint);
  const savedBoard = JSON.parse((await savedLayout()).config.canvas)[0];
  await properties.getByLabel('X', { exact: true }).fill(String(savedBoard.x + savedBoard.width - 12));
  await properties.getByLabel('Y', { exact: true }).fill(String(savedBoard.y + 20));
  await renderFrames();
  const clippedExport = path.join(project, 'delivery', 'Saved on close.svg');
  await expect.poll(() => readFile(clippedExport, 'utf8').catch(() => ''), { timeout: 30_000 }).toContain('fill="#531dce"');
  assert.match(await readFile(clippedExport, 'utf8'), new RegExp(`viewBox="0 0 ${savedBoard.width} ${savedBoard.height}"`));

  await frameButton.scrollIntoViewIfNeeded();
  const frameRow = await frameButton.boundingBox();
  await page.keyboard.down('Control');
  await pointerDrag({ x: frameRow.x + 13, y: frameRow.y + 5 }, { x: frameRow.x + 43, y: frameRow.y + 11 });
  await page.keyboard.up('Control');
  const copiedFrame = button(tree, 'Saved on close copy');
  await expect(copiedFrame).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Delete');
  await expect(copiedFrame).toHaveCount(0);
  await canvas.locator('[data-frame-label]').click();
  await expect(frameButton).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Backspace');
  await expect(canvas.locator('[data-frame-id]')).toHaveCount(0);
  await expect(looseRow).toBeVisible();
  await button(pane, 'Show Export Manager').click();
  await expect(renderButton).toBeDisabled();
  await button(pane, 'Hide Export Manager').click();
  await button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
  await open();
  await expect(canvas.locator('[data-frame-id]')).toHaveCount(0);
  await expect(looseRow).toBeVisible();
  console.log('Layout canvas, guides, colors, duplication, autosave and SVG PASS:', run);
} finally {
  const timeout = setTimeout(() => { if (app.process().exitCode === null) app.process().kill(); }, 4500);
  await app.close().catch(() => {});
  clearTimeout(timeout);
}
