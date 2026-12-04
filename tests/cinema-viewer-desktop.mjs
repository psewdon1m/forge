import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import path from 'node:path';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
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
  ['-v', 'error', '-f', 'lavfi', '-i', 'color=tomato:size=320x180:rate=12', '-t', '18',
    '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', movie],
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
  await chromeCommand(page, 'Add object', 'Add Cinema Viewer');
  await chromeCommand(page, 'Add object', 'Add Saver');
  const initial = (await view()).space;
  const projectId = initial.projectId;
  const cinema = initial.nodes.find(node => node.content.typeId === 'forge.cinema-viewer');
  const saver = initial.nodes.find(node => node.content.typeId === 'forge.saver');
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
  const journal = async () => JSON.parse((await view()).space.nodes.find(node => node.id === cinema.id).content.payload);
  const entries = async () => {
    const saved = await journal();
    return saved.sessions.find(session => session.url === saved.url)?.entries ?? [];
  };
  const batch = async () => value(await api('linkedAssets', { projectId, targetId: saver.id, linkId: batchLink, offset: 0, limit: 20 })).items;
  const card = page.locator('.react-flow__node[data-id="' + cinema.id + '"]');
  const address = page.getByLabel('HTTPS address');
  const panel = page.getByRole('complementary', { name: 'Viewing journal' });
  const composer = page.getByLabel('Journal note');
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await expect(card.locator('.react-flow__handle.target')).toHaveCount(1);
  await expect(card.locator('.react-flow__handle.source')).toHaveCount(1);
  await openSpaceNode(page, card);
  await expect(address).toHaveValue(videoUrl);
  const native = (action, input) => app.evaluate(async ({ BrowserWindow }, { action, input }) => {
    const window = BrowserWindow.getAllWindows().find(candidate => !candidate.getParentWindow());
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
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers: input ? ['control'] : [] });
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab', modifiers: input ? ['control'] : [] });
      return true;
    }
    return contents.executeJavaScript(input);
  }, { action, input });
  await expect.poll(() => native('script', 'document.querySelector("video")?.readyState ?? 0')).toBeGreaterThanOrEqual(2);
  await native('script', 'document.querySelector("video").currentTime = 7.25');
  await expect.poll(() => native('script', 'document.querySelector("video").currentTime')).toBeCloseTo(7.25);
  await expect(button('Test')).toHaveCSS('border-top-width', '0px');
  await button('Test').click();
  await expect.poll(entries).toMatchObject([{ kind: 'test', clock: 'htmlVideo', capture: 'videoRegion' }]);
  assert.deepEqual((await batch()).map(asset => asset.name), ['notes.md']);
  await expect(panel).toBeHidden();
  await native('key', true);
  await expect.poll(entries).toMatchObject([{ kind: 'test' }, { kind: 'capture', name: '00-00-07.png', timeMs: 7250 }]);
  await expect(panel).toBeHidden();
  await native('key', true);
  await expect.poll(async () => (await entries()).at(-1)?.name).toBe('00-00-07-02.png');
  const width = await native('script', 'innerWidth');
  await native('key', false);
  await expect(panel).toBeVisible();
  await expect(composer).toBeFocused();
  assert.equal(await native('script', 'innerWidth'), width);
  await composer.fill('A strong opening shot');
  await composer.press('Enter');
  await expect(panel.getByText('A strong opening shot')).toBeVisible();
  assert.equal((await entries()).at(-1).timeMs, 7250);
  await panel.getByText('00-00-07-02.png', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await expect(panel.getByText('00-00-07-02.png')).toHaveCount(0);
  await composer.press('Tab');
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
  await composer.press('Tab');
  await go('/api');
  await button('Test').click();
  await expect.poll(entries).toMatchObject([{ kind: 'test', clock: 'playerApi', capture: 'pageRegion' }]);
  await go('/untimed');
  await native('key', true);
  await expect.poll(entries).toMatchObject([{ kind: 'capture', timeMs: null, name: 'untimed.png' }]);
  await native('key', false);
  await panel.getByText('untimed.png', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Set timecode' }).click();
  await panel.getByLabel('Timecode').fill('00:14:12');
  await panel.getByRole('button', { name: 'Apply' }).click();
  await expect.poll(entries).toMatchObject([{ kind: 'capture', timeMs: 852_000, name: '00-14-12.png' }]);
  await expect.poll(async () => (await batch()).map(asset => asset.name)).toEqual(['notes.md', '00-14-12.png']);
  await page.getByRole('button', { name: 'Journal', exact: true }).click();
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
  assert.deepEqual((await batch()).map(asset => asset.name), ['notes.md']);

  await button('Back').click();
  await apply({ kind: 'disconnect', id: urlLink });
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await openSpaceNode(page, card);
  await expect(address).toHaveValue(origin + '/embed');
  await button('Journal').click();
  await page.getByLabel('Video session').selectOption(videoUrl);
  await expect(panel.getByText('A strong opening shot')).toBeVisible();
  await expect.poll(async () => (await batch()).map(asset => asset.name)).toEqual(['notes.md', '00-00-07.png']);
  console.log('Cinema Viewer clocks, capture, journal, Batch and Saver PASS:', run);
} catch (error) {
  const page = await app.firstWindow();
  await page.screenshot({ path: path.join(run, 'failure.png') }).catch(() => {});
  console.error('Cinema Viewer qualification:', run);
  throw error;
} finally {
  await app.close();
  fixture.closeAllConnections();
  other.closeAllConnections();
  await Promise.all([new Promise(resolve => fixture.close(resolve)), new Promise(resolve => other.close(resolve))]);
}
