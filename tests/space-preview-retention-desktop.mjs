import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'space-preview-retention-'));
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });

try {
  const page = await app.firstWindow();
  const pick = files => app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
  }, files);
  await pick([run]);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Preview retention');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Preview retention', exact: true })).toBeVisible();
  const view = () => page.evaluate(async () => (await window.forge.project.view()).value);
  async function addFile(fixture, position) {
    await pick([path.join(root, 'tests', 'fixtures', fixture)]);
    const result = await page.evaluate(async position => {
      const project = (await window.forge.project.view()).value;
      return window.forge.project.importAssets({ projectId: project.space.projectId, baseRevision: project.revision,
        operationId: crypto.randomUUID(), position });
    }, position);
    assert.equal(result.ok, true, JSON.stringify(result));
    return (await view()).space.nodes.at(-1);
  }
  const image = await addFile('forge-test-grid.png', { x: 30, y: 45 });
  const video = await addFile('gallery-video/swatches-h264.mp4', { x: 300, y: 45 });
  const far = await addFile('forge-test-grid.png', { x: 3200, y: 45 });
  const { gallery, scope } = await page.evaluate(async image => {
    const project = (await window.forge.project.view()).value;
    let baseRevision = project.revision;
    async function apply(change) {
      const result = await window.forge.project.apply({ projectId: project.space.projectId,
        baseRevision, operationId: crypto.randomUUID(), change });
      if (!result.ok) throw new Error(result.error.message);
      baseRevision = result.value.revision;
    }
    async function create(kind, label, position, payload) {
      const id = crypto.randomUUID();
      await apply({ kind: 'add', node: { id, label, position, content: { kind: 'portal', typeId: 'forge.' + kind,
        plainId: crypto.randomUUID(), schemaVersion: 1, payload: JSON.stringify(payload) } } });
      return id;
    }
    const asset = image.content.asset;
    const gallery = await create('gallery', 'Gallery', { x: 30, y: 330 }, { items: [{ assetId: asset.assetId, versionId: asset.versionId }] });
    const scope = await create('histogram', 'Histogram', { x: 300, y: 330 }, {});
    await apply({ kind: 'connect', id: crypto.randomUUID(), source: { nodeId: image.id, portId: 'images' },
      target: { nodeId: scope, portId: 'media' } });
    return { gallery, scope };
  }, image);
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await expect(page.getByText('5 objects · 1 links')).toBeVisible();
  const reset = page.getByRole('button', { name: 'Reset view', exact: true });
  await reset.click();
  const card = id => page.locator('.canvas .react-flow__node[data-id="' + id + '"]');
  const still = card(image.id).locator('.asset-card-preview');
  const mosaic = card(gallery).locator('.gallery-tile img');
  const plot = card(scope).locator('canvas');
  const distantImage = card(far.id).locator('.asset-card-preview');
  for (const locator of [still, mosaic]) {
    await expect(locator).toBeInViewport();
    await expect.poll(() => locator.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  }
  await expect(plot).toHaveAttribute('data-render-backend', /^(cpu|gpu)$/);
  await expect(distantImage).toHaveCount(0);

  const player = card(video.id);
  await player.getByRole('button', { name: 'Play video' }).click();
  const timeline = player.getByRole('slider', { name: 'Seek video' });
  await expect(timeline).toBeEnabled({ timeout: 15000 });
  await expect.poll(() => player.locator('video').evaluate(video => video.readyState)).toBeGreaterThanOrEqual(2);
  await player.locator('video').evaluate(video => { video.pause(); video.currentTime = video.duration * .45; });
  await expect.poll(() => player.locator('video').evaluate(video => video.seeking)).toBe(false);

  const selectors = ['.asset-card-preview', '.gallery-tile img', 'canvas', 'video'];
  const tracked = [image.id, gallery, scope, video.id];
  const time = await page.evaluate(([ids, selectors]) => {
    window.previewRetention = ids.map((id, i) => document.querySelector(`.canvas [data-id="${id}"] ${selectors[i]}`));
    return window.previewRetention[3].currentTime;
  }, [tracked, selectors]);
  // Jump farther than the prefetch margin, then return twice. Neither jump may replace existing preview DOM.
  const map = page.getByRole('group', { name: 'Space minimap' });
  const farMap = map.locator('[data-node-id="' + far.id + '"]');
  for (let pass = 0; pass < 2; pass++) {
    const target = await farMap.boundingBox();
    assert.ok(target);
    await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
    await expect(card(far.id)).toBeInViewport();
    await expect.poll(() => distantImage.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    await expect(card(image.id)).not.toBeInViewport();
    await expect(plot).toHaveAttribute('data-render-backend', /^(cpu|gpu)$/);
    await reset.click();
    await expect(still).toBeInViewport();
    const state = await page.evaluate(([ids, selectors]) => {
      const current = ids.map((id, i) => document.querySelector(`.canvas [data-id="${id}"] ${selectors[i]}`));
      return { same: current.every((node, i) => node === window.previewRetention[i]),
        decoded: current.slice(0, 2).every(img => img.complete && img.naturalWidth > 0), time: current[3]?.currentTime };
    }, [tracked, selectors]);
    assert.deepEqual(state, { same: true, decoded: true, time });
  }
  console.log('Space preserved image, Gallery, scope and selected video frame across repeated pans.');
} finally { await app.close(); }
