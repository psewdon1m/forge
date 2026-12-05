import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'live-editor-persistence-'));
const title = 'Persistent Editor settings';
const directory = path.join(run, title);
const photo = path.join(run, 'photo.png');
const video = path.join(run, 'video.mp4');
const ffmpeg = process.env.FORGE_MEDIA_FFMPEG;
execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=steelblue:s=128x96', '-frames:v', '1', photo]);
execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=128x96:r=12:d=3',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'libx264', '-c:a', 'aac', video]);

let app;
let page;
async function start() {
  app = await _electron.launch({ executablePath: electron, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'profile'),
  } });
  page = await app.firstWindow();
  await app.evaluate(({ dialog }, { run, directory, photo, video }) => {
    dialog.showOpenDialog = async (_owner, { title }) => ({ canceled: false, filePaths:
      title === 'Choose where to create the project folder' ? [run] : title === 'Open a Forge project folder' ? [directory] : [photo, video],
    });
  }, { run, directory, photo, video });
}

async function call(method, input) {
  const result = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  return result.value;
}
const view = () => call('view', { renderEditorOutputs: false });
async function apply(change) {
  const { revision, space: { projectId } } = await view();
  return call('apply', { projectId, baseRevision: revision, operationId: randomUUID(), change });
}
const button = name => page.getByRole('button', { name, exact: true });
const editor = () => page.getByRole('region', { name: 'Editor workbench' });
const card = id => page.locator(`.react-flow__node[data-id="${id}"]`);

async function quit() {
  const exited = once(app.process(), 'exit');
  await chromeCommand(page, 'File', 'Quit');
  assert.equal((await exited)[0], 0);
  app = undefined;
}

try {
  await start();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill(title);
  await button('Create project').click();
  await button('Import files').click();
  await expect.poll(async () => (await view()).space.nodes.filter(node => node.content.kind === 'asset').length).toBe(2);
  const space = (await view()).space;
  const inputs = [];
  for (const [index, source] of space.nodes.filter(node => node.content.kind === 'asset').entries()) {
    const nodeId = randomUUID();
    await apply({ kind: 'add', node: { id: nodeId, label: 'Editor', position: { x: index * 280 + 80, y: 260 },
      content: { kind: 'portal', typeId: 'forge.simple-editor', plainId: randomUUID(), schemaVersion: 1, payload: '{}' } } });
    await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: source.id, portId: 'file' }, target: { nodeId, portId: 'files' } });
    inputs.push({ projectId: space.projectId, nodeId, versionId: source.content.asset.versionId, format: source.content.asset.format });
  }
  const still = inputs.find(input => input.format === 'png');
  const movie = inputs.find(input => input.format === 'mp4');
  await call('liveEditorOpen', still);
  const photoRecipe = { top: .13, rotation: -12, flipX: true, exposure: .24, temperature: -.47, grain: .26, grainSize: 3,
    grainThreshold: .12, blur: .02, distortion: -.21, letterbox: .1, letterboxColor: '#174062' };
  const photoResult = await call('liveEditorUpdate', { ...still, change: { kind: 'media', recipe: photoRecipe } });
  assert.notEqual(photoResult.asset.versionId, still.versionId);
  await call('liveEditorOpen', movie);
  const videoRecipe = { clips: [
    { start: 0, end: 1, track: 1, adjustments: { contrast: .4, right: .15 }, audio: false },
    { start: 1, end: 3, at: 2, track: 3, adjustments: { tint: -.32, pillarbox: .08 },
      audio: { start: 1, end: 3, at: 1.5, track: 2, volume: .6 } },
  ] };
  const videoResult = await call('liveEditorUpdate', { ...movie, change: { kind: 'media', recipe: videoRecipe } });
  assert.equal(videoResult.asset.versionId, movie.versionId, 'Saving a draft must not render video');
  const revision = (await view()).revision;
  await quit();
  await start();
  await button('Open project').click();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  assert.equal((await view()).revision, revision);
  assert.deepEqual((await call('liveEditorOpen', still)).recipe, photoRecipe, 'Restore photo settings and crop from the project');
  assert.deepEqual((await call('liveEditorOpen', movie)).recipe, videoRecipe, 'Restore clip-specific edits and unrendered timeline');
  const restored = await call('liveEditorCardPreview', { ...still, photo: true });
  assert.equal(restored.kind, 'image');
  assert.equal((await call('liveEditorCardPreview', { ...movie, video: true })), null);
  await button('Fit all').click();
  await openSpaceNode(page, card(still.nodeId));
  await expect(editor().getByRole('slider', { name: 'Temperature' })).toHaveValue('-0.47');
  await expect(editor().getByRole('slider', { name: 'Gaussian blur' })).toHaveValue('0.02');
  await editor().getByRole('slider', { name: 'Letterbox size' }).hover();
  await expect(page.getByRole('tooltip')).toContainText('top or bottom bar');
  await button('Back').click();
  await openSpaceNode(page, card(movie.nodeId));
  await expect(editor().locator('.editor-timeline-clip[data-lane="video"]')).toHaveCount(2);
  // An ordinary quit must wait for the settings writes, even if the photo is still updating Files.
  const exited = once(app.process(), 'exit');
  await page.evaluate(({ still, photoRecipe }) => {
    void window.forge.project.liveEditorUpdate({ ...still, change: { kind: 'media', recipe: { ...photoRecipe, exposure: .5 } } });
    void window.forge.project.liveEditorUpdate({ ...still, change: { kind: 'media', recipe: {} } });
    return window.forge.windowAction('quit');
  }, { still, photoRecipe });
  assert.equal((await exited)[0], 0);
  app = undefined;
  await start();
  await button('Open project').click();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  assert.deepEqual((await call('liveEditorOpen', still)).recipe, {}, 'The newest change, including Reset edits, must win');
  assert.deepEqual((await call('liveEditorOpen', movie)).recipe, videoRecipe);
  const editorLogs = () => call('logsPage', { before: null, query: 'component:editor' });
  assert.equal((await editorLogs()).rows.length, 0, 'Successful draft writes and live previews do not generate Editor events');
  const failure = await page.evaluate(input => window.forge.project.liveEditorUpdate({ ...input, change: { kind: 'media',
    recipe: { highlightColor: 'private-recipe-value'.repeat(7000) },
  } }), still);
  assert.equal(failure.error.code, 'EDITOR_DRAFT_SAVE');
  await expect.poll(async () => (await editorLogs()).rows[0]).toMatchObject({
    component: 'Editor', summary: 'Save Editor adjustments', correlationId: failure.error.correlationId,
    targetId: still.projectId, details: { nodeId: still.nodeId }, error: { code: 'EDITOR_DRAFT_SAVE' },
  });
  assert(!JSON.stringify(await editorLogs()).includes('private-recipe-value'));
  await quit();
  console.log('Editor persistence PASS:', run);
} finally { await app?.close(); }
