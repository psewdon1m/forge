import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import path from 'node:path';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'cinema-viewer-'));
const movie = path.join(run, 'movie.mp4');
const openssl = process.env.FORGE_TEST_OPENSSL ?? 'C:/Program Files/Git/usr/bin/openssl.exe';
const keyFile = path.join(run, 'key.pem');
const certificateFile = path.join(run, 'certificate.pem');
execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1',
  '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
  '-keyout', keyFile, '-out', certificateFile], { windowsHide: true, stdio: 'ignore' });
assert(process.env.FORGE_MEDIA_FFMPEG, 'Set the path to the qualification FFmpeg.');
execFileSync(process.env.FORGE_MEDIA_FFMPEG,
  ['-v', 'error', '-f', 'lavfi', '-i', 'color=white:size=320x180:rate=12',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '18',
    '-vf', ['red', 'lime', 'blue', 'yellow', 'magenta', 'cyan'].map((color, index) =>
      'drawbox=x=' + (index * 52) + ':y=0:w=52:h=180:c=' + color + ':t=fill').join(','),
    '-c:v', 'libx264', '-c:a', 'aac', '-threads', '1', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', movie],
  { windowsHide: true });
const [key, cert, media] = await Promise.all([readFile(keyFile), readFile(certificateFile), readFile(movie)]);
function sendVideo(request, response) {
  const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Math.min(Number(range[2]), media.length - 1) : media.length - 1;
  if (start > end) {
    response.writeHead(416, { 'Content-Range': 'bytes */' + media.length });
    return response.end();
  }
  const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 };
  if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + media.length;
  response.writeHead(range ? 206 : 200, headers);
  return response.end(media.subarray(start, end + 1));
}
const fixture = createServer({ key, cert }, (request, response) => {
  const route = request.url;
  if (route === '/movie.mp4') return sendVideo(request, response);
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (route === '/accessibility') return response.end('<main><p role="timer">14:12</p><h1>Accessible player</h1></main>');
  if (route === '/api') return response.end('<main><div id="movie_player"></div><script>document.getElementById("movie_player").getCurrentTime = () => 65;</script></main>');
  if (route === '/untimed') return response.end('<main><h1>Player without clock</h1></main>');
  if (route === '/protected') return response.end('<video preload="auto" width="320" height="180" src="/movie.mp4"></video>' +
    '<script>Object.defineProperty(document.querySelector("video"), "mediaKeys", { value: {} });</script>');
  if (route === '/embed') return response.end('<iframe width="620" height="440" src="' + alternate + '/video"></iframe>');
  return response.end('<main><video preload="auto" controls width="320" height="180" src="/movie.mp4"></video></main>');
});
const other = createServer({ key, cert }, (request, response) => {
  if (request.url === '/movie.mp4') return sendVideo(request, response);
  response.setHeader('Content-Type', 'text/html');
  response.end('<video preload="auto" width="320" height="180" src="/movie.mp4"></video>');
});
fixture.listen(0, '127.0.0.1');
other.listen(0, '127.0.0.1');
await Promise.all([once(fixture, 'listening'), once(other, 'listening')]);
const origin = 'https://127.0.0.1:' + fixture.address().port;
const alternate = 'https://127.0.0.1:' + other.address().port;
const title = 'Cinema';
const videoUrl = origin + '/video';
const fingerprint = new X509Certificate(cert).fingerprint256;
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
  FORGE_FIXTURE_ORIGIN: origin, FORGE_FIXTURE_CERTIFICATE_FINGERPRINT: fingerprint,
} });

try {
  const page = await app.firstWindow();
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, run);
  const mainWindow = await app.browserWindow(page);
  await mainWindow.evaluate(window => {
    window.setBounds({ width: 1440, height: 900 });
    window.show();
  });
  await mainWindow.dispose();
  page.setDefaultTimeout(15_000);
  const button = name => page.getByRole('button', { name, exact: true });
  const api = (method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  const value = reply => { assert(reply.ok, JSON.stringify(reply.error)); return reply.value; };
  const view = () => api('view').then(value);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill(title);
  await button('Create project').click();
  await chromeCommand(page, 'New node', 'Cinema');
  await chromeCommand(page, 'New node', 'Saver');
  await chromeCommand(page, 'New node', 'Saver');
  await chromeCommand(page, 'New node', 'Signal Button');
  const initial = (await view()).space;
  const projectId = initial.projectId;
  const cinema = initial.nodes.find(node => node.content.typeId === 'forge.cinema-viewer');
  const [saver, patchSaver] = initial.nodes.filter(node => node.content.typeId === 'forge.saver');
  const signal = initial.nodes.find(node => node.content.typeId === 'forge.signal-button');
  const note = { id: randomUUID(), label: 'Video link', position: { x: 40, y: 160 }, content: { kind: 'note', text: videoUrl } };
  const apply = async change => value(await api('apply', {
    projectId, operationId: randomUUID(), baseRevision: (await view()).revision, change,
  }));
  await apply({ kind: 'add', node: note });
  const urlLink = randomUUID();
  await apply({ kind: 'connect', id: urlLink, source: { nodeId: note.id, portId: 'text' },
    target: { nodeId: cinema.id, portId: 'url' } });
  const batchLink = randomUUID();
  await apply({ kind: 'connect', id: batchLink, source: { nodeId: cinema.id, portId: 'batch' },
    target: { nodeId: saver.id, portId: 'files' } });
  await apply({ kind: 'editWorkflow', id: saver.id, config: { folder: 'cinema' } });
  await apply({ kind: 'editWorkflow', id: patchSaver.id, config: { folder: 'cinema-patch' } });
  const patchLink = randomUUID();
  await apply({ kind: 'connect', id: patchLink, source: { nodeId: cinema.id, portId: 'patch' }, target: { nodeId: patchSaver.id, portId: 'files' } });
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: signal.id, portId: 'signal' }, target: { nodeId: cinema.id, portId: 'trigger' } });
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: cinema.id, portId: 'signal' }, target: { nodeId: patchSaver.id, portId: 'trigger' } });
  assert.equal(value(await api('runWorkflow', { projectId, nodeId: signal.id })).failed, 1);
  const journal = async () => JSON.parse((await view()).space.nodes.find(node => node.id === cinema.id).content.payload);
  const entries = async () => {
    const saved = await journal();
    return saved.sessions.find(session => session.url === saved.url)?.entries ?? [];
  };
  const batch = async () => value(await api('linkedAssets', { projectId, targetId: saver.id, linkId: batchLink, offset: 0, limit: 20 })).items;
  const card = page.locator('.react-flow__node[data-id="' + cinema.id + '"]');
  const address = page.getByLabel('HTTPS address');
  const panel = page.getByRole('complementary', { name: 'Cinema chat' });
  const composer = page.getByLabel('Cinema message');
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await expect(card.locator('.react-flow__handle.target')).toHaveCount(2);
  await expect(card.locator('.react-flow__handle.source')).toHaveCount(3);
  await expect(card.getByText('Archive', { exact: true })).toBeVisible();
  await expect(card.getByText('Batch', { exact: true })).toBeVisible();
  await openSpaceNode(page, card);
  await expect(address).toHaveValue(videoUrl);
  const native = (action, input) => app.evaluate(async ({ BrowserWindow, ImageView, screen }, { action, input }) => {
    const window = BrowserWindow.getAllWindows().find(candidate => candidate.webContents.getURL().endsWith('/index.html'));
    function guest(parent) {
      for (const child of parent.children) {
        if (!child.getVisible()) continue;
        if (child.webContents && child.webContents !== window.webContents) return child.webContents;
        const result = guest(child);
        if (result) return result;
      }
    }
    const contents = guest(window.contentView);
    if (!contents) return null;
    if (action === 'key') {
      contents.focus();
      const keyCode = input === false ? 'J' : input === 'escape' ? 'Escape' : 'Tab';
      const modifiers = input === true ? ['control'] : input === false ? ['control', 'shift'] : [];
      contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
      return true;
    }
    if (action === 'audible') return contents.isCurrentlyAudible();
    if (action === 'muted') return contents.isAudioMuted();
    if (action === 'size') {
      const view = window.contentView.children.find(child => child.webContents === contents);
      const windowBounds = window.getBounds();
      const display = screen.getDisplayMatching(windowBounds);
      return { fullscreen: window.isFullScreen(), windowBounds, display: display.bounds,
        width: window.getContentBounds().width, guestWidth: view.getBounds().width,
        viewportWidth: await contents.executeJavaScript('innerWidth'),
        notice: window.contentView.children.some(view => view instanceof ImageView && view.getVisible()) };
    }
    return contents.executeJavaScript(input, action === 'gesture');
  }, { action, input });
  await expect.poll(async () => (await native('script', 'document.querySelector("video")?.readyState ?? 0')) ?? 0, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
  await expect(panel).toBeVisible();
  const dockWidth = await native('script', 'innerWidth');
  await native('key', 'navigation');
  await expect(panel).toBeHidden();
  await expect.poll(() => native('script', 'innerWidth')).toBeGreaterThan(dockWidth);
  await native('key', 'navigation');
  await expect(panel).toBeVisible();
  await expect.poll(() => native('script', 'innerWidth')).toBe(dockWidth);
  const fullscreen = async () => {
    const size = await native('size');
    return size && { active: size.fullscreen, coversDisplay: JSON.stringify(size.windowBounds) === JSON.stringify(size.display),
      fillsWindow: Math.abs(size.guestWidth - size.width) <= 1 };
  };
  const immersive = { active: true, coversDisplay: true, fillsWindow: true };
  await button('Expand player').click();
  await expect(panel).toBeHidden();
  await expect(button('Expand player')).toBeHidden();
  await expect.poll(fullscreen).toEqual(immersive);
  await expect.poll(() => native('script', 'document.fullscreenElement?.tagName')).toBe('MAIN');
  await native('key', 'navigation');
  await expect(panel).toBeVisible();
  await expect.poll(fullscreen).toEqual({ ...immersive, fillsWindow: false });
  await native('key', 'navigation');
  await expect(panel).toBeHidden();
  await expect.poll(fullscreen).toEqual(immersive);
  await native('key', 'escape');
  await expect.poll(async () => (await native('size'))?.fullscreen).toBe(false);
  await expect(button('Expand player')).toBeVisible();
  await expect(panel).toBeVisible();
  await button('Play video').click();
  await expect.poll(() => native('script', 'document.querySelector("video").currentTime')).toBeGreaterThan(.2);
  await expect.poll(() => native('audible')).toBe(true);
  await button('Mute Cinema').click();
  await expect.poll(() => native('muted')).toBe(true);
  await button('Unmute Cinema').click();
  await expect.poll(() => native('muted')).toBe(false);
  await button('Pause video').click();
  await expect.poll(() => native('script', 'document.querySelector("video").paused')).toBe(true);
  await native('gesture', 'document.querySelector("video").requestFullscreen().catch(error => { window.fullscreenError = error.message; }); true');
  await expect.poll(() => native('script', 'window.fullscreenError ?? Boolean(document.fullscreenElement)')).toBe(true);
  await expect.poll(fullscreen).toEqual(immersive);
  await expect.poll(() => native('script', 'document.querySelector("video").controls')).toBe(false);
  await native('key', 'navigation');
  await expect(panel).toBeVisible();
  await expect.poll(fullscreen).toEqual({ ...immersive, fillsWindow: false });
  await native('key', 'navigation');
  await expect(panel).toBeHidden();
  await native('script', 'document.exitFullscreen().catch(() => {}); true');
  await expect.poll(async () => (await native('size'))?.fullscreen).toBe(false);
  await expect.poll(() => native('script', 'document.querySelector("video").controls')).toBe(true);
  await expect.poll(() => native('script', 'innerWidth')).toBe(dockWidth);
  await button('Chat').click();
  await expect(panel).toBeHidden();
  await native('script', 'document.querySelector("video").currentTime = 7.25');
  await expect.poll(() => native('script', 'document.querySelector("video").currentTime')).toBeCloseTo(7.25);
  await expect(button('Test')).toHaveCSS('border-top-width', '0px');
  await button('Test').click();
  await expect.poll(entries).toMatchObject([{ kind: 'test', clock: 'htmlVideo', capture: 'videoRegion' }]);
  assert.deepEqual((await batch()).map(asset => asset.name), ['notes.md']);
  await expect(panel).toBeHidden();
  await button('Expand player').click();
  await expect.poll(fullscreen).toEqual(immersive);
  await expect.poll(async () => (await native('size'))?.viewportWidth).toBeGreaterThan(dockWidth);
  await native('key', true);
  await expect.poll(async () => (await native('size'))?.notice).toBe(true);
  await expect.poll(entries).toMatchObject([{ kind: 'test' }, { kind: 'capture', name: '00-00-07.png', timeMs: 7250 }]);
  await expect.poll(async () => (await native('size'))?.notice).toBe(false);
  await native('key', 'escape');
  await expect(panel).toBeHidden();
  await expect(button('Expand player')).toBeVisible();
  await native('key', true);
  await expect(page.getByRole('status').filter({ hasText: 'Frame captured' })).toBeVisible();
  await expect.poll(async () => (await entries()).at(-1)?.name).toBe('00-00-07-02.png');
  const width = await native('script', 'innerWidth');
  await native('key', false);
  await expect(panel).toBeVisible();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveCSS('border-top-width', '0px');
  await expect(composer).toHaveCSS('outline-style', 'none');
  const send = panel.getByRole('button', { name: 'Send message' });
  assert.equal(Math.round((await composer.boundingBox()).height), Math.round((await send.boundingBox()).height));
  await expect.poll(() => native('script', 'innerWidth')).toBeLessThan(width);
  await composer.fill('A strong opening shot');
  await composer.press('Enter');
  await expect(panel.getByText('A strong opening shot')).toBeVisible();
  assert.equal((await entries()).at(-1).timeMs, 7250);
  await panel.getByText('00-00-07-02.png', { exact: true }).click({ button: 'right' });
  const entryMenu = page.getByRole('menu', { name: 'Journal entry actions' });
  const deleteEntry = entryMenu.getByRole('menuitem', { name: 'Delete', exact: true });
  await expect(deleteEntry).toHaveCSS('justify-content', 'flex-start');
  const panelBounds = await panel.boundingBox();
  const menuBounds = await entryMenu.boundingBox();
  assert.ok(menuBounds.x >= panelBounds.x && menuBounds.x + menuBounds.width <= panelBounds.x + panelBounds.width);
  await deleteEntry.click();
  await expect(panel.getByText('00-00-07-02.png')).toHaveCount(0);
  await composer.press('Control+Shift+j');
  await expect(panel).toBeHidden();
  const saved = value(await api('runWorkflow', { projectId, nodeId: saver.id }));
  assert.equal(saved.success, 1);
  const output = path.join(run, title, 'cinema');
  const markdown = await readFile(path.join(output, 'notes.md'), 'utf8');
  assert.match(markdown, /\[00:00:07\]\(00-00-07\.png\)/);
  assert.match(markdown, /A strong opening shot/);
  assert.doesNotMatch(markdown, /00-00-07-02\.png/);
  const png = await readFile(path.join(output, '00-00-07.png'));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16) / png.readUInt32BE(20), 320 / 180);

  async function go(route) {
    await address.fill(origin + route);
    await button('Open address').click();
    await expect.poll(async () => (await journal()).url).toBe(origin + route);
  }
  await go('/accessibility');
  await button('Test').click();
  await expect.poll(entries).toMatchObject([{ kind: 'test', clock: 'accessibleClock', capture: 'pageRegion' }]);
  await native('key', false);
  await composer.fill('Accessible clock');
  await composer.press('Enter');
  await expect.poll(async () => (await entries()).at(-1)?.timeMs).toBe(852_000);
  await composer.press('Control+Shift+j');
  await go('/api');
  await button('Test').click();
  await expect.poll(entries).toMatchObject([{ kind: 'test', clock: 'playerApi', capture: 'pageRegion' }]);
  await go('/untimed');
  await button('Play video').click();
  await expect(page.getByText('No controllable video was found.', { exact: false })).toBeVisible();
  await native('key', true);
  await expect.poll(entries).toMatchObject([{ kind: 'capture', timeMs: null, name: 'untimed.png' }]);
  await native('key', false);
  await panel.getByText('untimed.png', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Set timecode' }).click();
  await panel.getByLabel('Timecode').fill('00:14:12');
  await panel.getByRole('button', { name: 'Apply' }).click();
  await expect.poll(entries).toMatchObject([{ kind: 'capture', timeMs: 852_000, name: '00-14-12.png' }]);
  await expect.poll(async () => (await batch()).map(asset => asset.name)).toEqual(['notes.md', '00-14-12.png']);
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await go('/protected');
  await expect.poll(() => native('script', 'document.querySelector("video")?.readyState ?? 0')).toBeGreaterThanOrEqual(2);
  await button('Test').click();
  await expect.poll(entries).toMatchObject([{ kind: 'test', clock: 'htmlVideo', capture: null, protected: true }]);
  await native('key', true);
  await expect(page.getByText('This player protects its video frames.')).toBeVisible();
  assert.deepEqual((await batch()).map(asset => asset.name), ['notes.md']);
  await go('/embed');
  await expect.poll(async () => (await app.evaluate(({ webContents }) => Promise.all(webContents.getAllWebContents()
    .flatMap(contents => contents.mainFrame.frames).filter(frame => frame.url.endsWith('/video'))
    .map(frame => frame.executeJavaScript('document.querySelector("video").readyState'))))).some(state => state >= 2)).toBe(true);
  await button('Test').click();
  await expect.poll(entries).toMatchObject([{ kind: 'test', clock: 'htmlVideo', capture: 'videoFrame' }]);
  const iframePlaying = () => app.evaluate(({ webContents }, address) => {
    const frame = webContents.getAllWebContents().flatMap(contents => contents.mainFrame.frames).find(frame => frame.url === address);
    return frame?.executeJavaScript('!document.querySelector("video").paused');
  }, alternate + '/video');
  await button('Play video').click();
  await expect.poll(iframePlaying).toBe(true);
  await button('Pause video').click();
  await expect.poll(iframePlaying).toBe(false);
  assert.deepEqual((await batch()).map(asset => asset.name), ['notes.md']);

  await button('Back').click();
  await apply({ kind: 'disconnect', id: urlLink });
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await openSpaceNode(page, card);
  await expect(address).toHaveValue(origin + '/embed');
  await expect(panel).toBeVisible();
  await page.getByLabel('Video session').selectOption(videoUrl);
  await expect(panel.getByText('A strong opening shot')).toBeVisible();
  await expect.poll(async () => (await batch()).map(asset => asset.name)).toEqual(['notes.md', '00-00-07.png']);
  assert.match((await entries()).find(entry => entry.kind === 'note').occurredAt, /^\d{4}-\d{2}-\d{2}T.+Z$/);
  await button('Palette').click();
  await expect(panel.getByRole('region', { name: 'Cinema palette' }).locator('li')).toHaveCount(6);
  const swatches = value(await api('cinemaPalette', { projectId, nodeId: cinema.id }));
  assert.equal(swatches.reduce((sum, swatch) => sum + swatch.basisPoints, 0), 10_000);
  const packed = value(await api('runWorkflow', { projectId, nodeId: signal.id }));
  assert.equal(packed.failed, 0);
  assert.equal(packed.success, 2);
  const cinemaLogs = async () => value(await api('logsPage', { before: null, query: 'component:cinema' })).rows;
  await expect.poll(cinemaLogs).toEqual(expect.arrayContaining([
    expect.objectContaining({ component: 'Cinema', outcome: 'success', summary: 'Export Cinema ZIP',
      details: expect.objectContaining({ nodeId: cinema.id }) }),
    expect.objectContaining({ component: 'Cinema', outcome: 'success', summary: 'Capture Cinema frame',
      details: expect.objectContaining({ nodeId: cinema.id }) }),
    expect.objectContaining({ component: 'Cinema', outcome: 'error', summary: 'Capture Cinema frame',
      details: expect.objectContaining({ nodeId: cinema.id }), error: expect.objectContaining({ code: 'CINEMA_CAPTURE' }) }),
    expect.objectContaining({ component: 'Cinema', outcome: 'error', summary: 'Play video in Cinema',
      details: expect.objectContaining({ nodeId: cinema.id }), error: expect.objectContaining({ code: 'CINEMA_PLAYER' }) }),
  ]));
  assert.doesNotMatch(JSON.stringify(await cinemaLogs()), /A strong opening shot|notes\.md|https?:\/\//);
  const artifact = value(await api('linkedAssets', { projectId, targetId: patchSaver.id, linkId: patchLink, offset: 0, limit: 10 }));
  assert.deepEqual(artifact.items.map(item => item.name), ['Cinema.zip']);
  const archive = unzipSync(await readFile(path.join(run, title, 'cinema-patch', 'Cinema.zip')));
  const shots = Object.keys(archive).filter(name => name.toLowerCase().endsWith('.png'));
  assert.deepEqual(shots, ['frames/01/00-00-07.png', 'frames/04/00-14-12.png']);
  const chat = strFromU8(archive['chat.md']);
  assert.match(chat, /### 00:00:07 · \d{4}-\d{2}-\d{2}T[^\n]+Z\n\n> A strong opening shot/);
  assert.match(chat, /Accessible clock/);
  for (const shot of shots) assert.ok(chat.includes('](' + shot + ')'));
  const paletteSvg = strFromU8(archive['palette.svg']);
  for (const swatch of swatches) assert.ok(paletteSvg.includes(swatch.hex));
  console.log('Cinema native and iframe playback, audible audio, fullscreen, dated chat, six swatches and Signal → Archive → Signal PASS:', run);
} catch (error) {
  const page = await app.firstWindow();
  console.error('Cinema qualification:', run);
  console.error(await page.locator('.site-panel').ariaSnapshot().catch(() => 'No site panel'));
  console.error(await app.evaluate(({ BrowserWindow, webContents }) => ({
    windows: BrowserWindow.getAllWindows().map(window => ({ url: window.webContents.getURL(), visible: window.isVisible(),
      views: window.contentView.children.map(view => ({ visible: view.getVisible(), bounds: view.getBounds(), url: view.webContents?.getURL() })) })),
    pages: webContents.getAllWebContents().map(contents => contents.getURL()),
  })).catch(() => undefined));
  throw error;
} finally {
  const deadline = setTimeout(() => { if (app.process().exitCode === null) app.process().kill(); }, 4500);
  await app.close().catch(() => {});
  clearTimeout(deadline);
  fixture.closeAllConnections();
  other.closeAllConnections();
  await Promise.all([new Promise(resolve => fixture.close(resolve)), new Promise(resolve => other.close(resolve))]);
}
