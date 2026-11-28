import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const evidence = path.join(root, '.local', 'qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'space-raster-'));
const app = await _electron.launch({
  executablePath, args: [root], timeout: 25_000,
  env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') },
});

try {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    globalThis.forgeQualification.showForge();
  }, run);
  const page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Space raster');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Space raster', exact: true })).toBeVisible();
  const portals = [['checklist', '{"items":[]}'], ['gallery', '{"items":[]}'], ['directory', '{}']];
  const positions = [[648, 428], [650, 690], [990, 690], [-720, -90], [-720, -63], [1770, -90], [-625, 875], [1740, 1130]];
  const nodes = positions.map(([x, y], index) => ({
    id: randomUUID(), position: { x, y }, label: 'Card ' + index,
    content: portals[index] ? { kind: 'portal', typeId: 'forge.' + portals[index][0], plainId: randomUUID(),
      schemaVersion: 1, payload: portals[index][1] }
      : { kind: 'note', text: 'Workspace note ' + index + (index === 3 || index === 4 ? '' : '\nSecond line') },
  }));
  const sharpnessCard = {
    id: randomUUID(), position: { x: 220, y: 140 }, label: 'Zoom Gallery',
    content: { kind: 'portal', typeId: 'forge.gallery', plainId: randomUUID(), schemaVersion: 1, payload: '{"items":[]}' },
  };
  await page.evaluate(async nodes => {
    const project = (await window.forge.project.view()).value;
    let revision = project.revision;
    for (const node of nodes) {
      const result = await window.forge.project.apply({
        projectId: project.space.projectId, baseRevision: revision, operationId: crypto.randomUUID(),
        change: { kind: 'add', node },
      });
      if (!result.ok) throw new Error(result.error.message);
      revision = result.value.revision;
    }
  }, [...nodes, sharpnessCard]);
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await expect(page.getByText('9 objects · 0 links')).toBeVisible();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();

  const canvas = page.getByLabel('Space canvas', { exact: true });
  for (const node of [...nodes.slice(0, portals.length), sharpnessCard]) {
    const card = canvas.locator('.react-flow__node[data-id="' + node.id + '"]');
    await expect(card.locator('.card-head .card-title')).toHaveText(node.label);
    await expect(card.locator('.card-body').getByText(node.label, { exact: true })).toHaveCount(0);
    await expect(card.locator('.card-head')).toHaveCSS('text-transform', 'none');
  }
  await expect(canvas.locator('.note-card .card-head')).toHaveCount(0);
  const map = page.getByRole('group', { name: 'Space minimap' });
  const stack = nodes.slice(3, 5);
  const cards = await Promise.all(stack.map(node => canvas.locator('.react-flow__node[data-id="' + node.id + '"]').boundingBox()));
  assert.ok(cards[0] && cards[1] && cards[0].y + cards[0].height < cards[1].y, 'The stacked notes are separated on Space');
  const miniRects = () => map.evaluate((svg, ids) => ids.map(id => {
    const rect = svg.querySelector('.minimap-node[data-node-id="' + id + '"]');
    const { y, height } = rect.getBBox();
    const outline = Number.parseFloat(getComputedStyle(rect).strokeWidth);
    return { top: y - outline / 2, bottom: y + height + outline / 2 };
  }), stack.map(node => node.id));
  await expect.poll(async () => {
    const [upper, lower] = await miniRects();
    return lower.top - upper.bottom;
  }).toBeGreaterThan(0);
  const relativeNoteHeight = async () => {
    const [upper, lower] = await miniRects();
    return (upper.bottom - upper.top) / (lower.top - upper.top);
  };
  const measuredNoteHeight = await relativeNoteHeight();
  const [upper, lower] = await miniRects();
  assert.ok(lower.top - upper.top < 3, 'At this minimap scale the old three-pixel minimum covers the gap');
  const bounds = await canvas.boundingBox();
  assert.ok(bounds);
  const wheel = [210, -320, 290, 180, -110, -420];
  const cameraPositions = new Set();
  const frames = [];
  for (let frame = 0; frame <= 10; frame++) {
    await page.mouse.move(bounds.x + bounds.width * (.32 + .045 * (frame % 6)), bounds.y + bounds.height * .34);
    if (frame) {
      await page.mouse.wheel(0, wheel[frame % wheel.length]);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(bounds.x + bounds.width * .62, bounds.y + bounds.height * (.62 - .025 * frame), { steps: 6 });
      await page.mouse.up({ button: 'middle' });
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const sample = await canvas.evaluate(canvas => {
      const bounds = canvas.getBoundingClientRect();
      const area = { x: Math.ceil(bounds.x) + 4, y: Math.ceil(bounds.y) + 4,
        width: Math.floor(bounds.width) - 8, height: Math.floor(bounds.height) - 8 };
      const painted = [
        ...canvas.querySelectorAll('.react-flow__node, .space-minimap, .tools, .space-project-resources, .react-flow__nodesselection-rect'),
        ...document.querySelectorAll('.operation-notice'),
      ].map(element => {
        const { left, top, right, bottom } = element.getBoundingClientRect();
        // Account for port handles and antialiasing.
        return { left: left - area.x - 12, top: top - area.y - 12, right: right - area.x + 12, bottom: bottom - area.y + 12 };
      });
      return { area, painted, camera: canvas.querySelector('.react-flow__viewport').style.transform };
    });
    cameraPositions.add(sample.camera);
    const result = await app.evaluate(async ({ BrowserWindow }, { area, painted }) => {
      const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(area, { stayAwake: true });
      const { width, height } = image.getSize();
      const bitmap = image.toBitmap();
      if (!width || !height || bitmap.length !== width * height * 4) throw new Error('Unexpected screenshot size');
      const mask = painted.map(({ left, top, right, bottom }) => ({
        left: left * width / area.width, right: right * width / area.width,
        top: top * height / area.height, bottom: bottom * height / area.height,
      }));
      let unexpected = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          if (bitmap[i] >= 253 && bitmap[i + 1] >= 253 && bitmap[i + 2] >= 253) continue;
          if (!mask.some(box => box.left <= x && x <= box.right && box.top <= y && y <= box.bottom)) unexpected++;
        }
      }
      return { width, height, unexpected, png: unexpected > 0 ? image.toPNG().toString('base64') : null };
    }, sample);
    if (result.png) await writeFile(path.join(run, 'artifact-' + frame + '.png'), Buffer.from(result.png, 'base64'));
    frames.push({ frame, camera: sample.camera, width: result.width, height: result.height, unexpected: result.unexpected });
  }
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(frames, null, 2) + '\n');
  assert.ok(cameraPositions.size >= 6, 'The test must change the viewport repeatedly');
  assert.deepEqual(frames.filter(frame => frame.unexpected), [], 'Paint remained in empty Space after zooming and panning. See ' + run);

  await page.getByRole('button', { name: 'Reset view', exact: true }).click();
  const gallery = canvas.locator('.react-flow__node[data-id="' + sharpnessCard.id + '"] .card');
  const start = await gallery.boundingBox();
  assert.ok(start);
  // Aiming just outside the card keeps the canvas open when crossing its zoom-to-open threshold.
  await page.mouse.move(start.x - 20, start.y - 10);
  await page.mouse.wheel(0, -1293);
  await expect.poll(() => gallery.evaluate(card => card.getBoundingClientRect().width / card.offsetWidth)).toBeGreaterThan(5.9);
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  const regions = await gallery.evaluate(card => {
    const bounds = card.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(card.querySelector('.card-head .card-title'));
    return [new DOMRect(bounds.x + 80, bounds.y - 6, 96, 20), text.getBoundingClientRect()]
      .map(rect => rect.toJSON());
  });
  let sharpness;
  await expect.poll(async () => {
    sharpness = await app.evaluate(async ({ BrowserWindow }, regions) => {
      const window = BrowserWindow.getAllWindows()[0];
      const image = await window.webContents.capturePage(undefined, { stayAwake: true });
      const { width, height } = image.getSize();
      const scale = width / window.getContentBounds().width;
      const pixels = image.toBitmap();
      return regions.map(rect => {
        let energy = 0;
        let contrast = 0;
        for (let y = Math.max(0, Math.floor(rect.top * scale)); y < Math.min(height - 1, rect.bottom * scale); y++) {
          for (let x = Math.max(0, Math.floor(rect.left * scale)); x < Math.min(width - 1, rect.right * scale); x++) {
            const at = (y * width + x) * 4;
            for (const diff of [Math.abs(pixels[at + 4] - pixels[at]), Math.abs(pixels[at + width * 4] - pixels[at])]) {
              energy += diff * diff;
              contrast += diff;
            }
          }
        }
        // Weight stronger pixel transitions more. Magnified low-resolution rasters spread them over many pixels.
        return contrast ? energy / contrast : 0;
      });
    }, regions);
    return Math.min(...sharpness);
  }, { message: 'Card border and text should be rasterized at 600% zoom' }).toBeGreaterThan(80);
  await writeFile(path.join(run, 'sharpness.json'), JSON.stringify({ border: sharpness[0], text: sharpness[1] }) + '\n');

  await page.getByRole('button', { name: 'Reset view', exact: true }).click();
  const offscreen = canvas.locator('.react-flow__node[data-id="' + stack[0].id + '"]');
  await expect(offscreen).toHaveCount(1);
  await expect(offscreen).not.toBeInViewport();
  await chromeCommand(page, 'Add object', 'Add Dataset');
  await expect(page.getByText('10 objects · 0 links')).toBeVisible();
  await expect(offscreen).not.toBeInViewport();
  await expect.poll(relativeNoteHeight).toBeCloseTo(measuredNoteHeight);
  console.log('Space raster after zoom and pan PASS. Evidence: ' + run);
} finally {
  await app.close();
}
