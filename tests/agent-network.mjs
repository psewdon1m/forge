import { spawn } from 'node:child_process';
import { randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:https';
import { createConnection, createServer as reservePort } from 'node:net';
import { stageXray } from '../scripts/stage-xray.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'agent-network-'));
const profile = path.join(run, 'Profile');
const source = path.join(run, 'test.py');

const project = path.join(run, 'Studio');
await writeFile(source, 'print("Direct source")');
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
  hits.push(route);
  if (route === '/redirect') { response.writeHead(302, { Location: '/landing' }); return response.end(); }
  if (route === '/blocked') { response.writeHead(302, { Location: 'http://127.0.0.1/unsafe' }); return response.end(); }
  if (route === '/movie.mp4') return sendVideo(request, response);
  if (route === '/download') {
    response.writeHead(200, { 'Content-Disposition': 'attachment; filename="test.txt"', 'Content-Type': 'text/plain', 'Content-Length': 4 });
    return response.end('test');
  }
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (route === '/second') return response.end('<a href="/download">Download fixture</a>');
  if (route === '/accessibility') return response.end('<main><p role="timer">14:12</p><h1>Accessible player</h1></main>');
  if (route === '/api') return response.end('<main><div id="movie_player"></div><script>document.getElementById("movie_player").getCurrentTime = () => 65;</script></main>');
  if (route === '/untimed') return response.end('<main><h1>Player without clock</h1></main>');
  if (route === '/protected') return response.end('<video preload="auto" width="320" height="180" src="/movie.mp4"></video>' +
    '<script>Object.defineProperty(document.querySelector("video"), "mediaKeys", { value: {} });</script>');
  if (route === '/embed') return response.end('<iframe width="620" height="440" src="' + alternate + '/video"></iframe>');
  return response.end('<main><video preload="auto" controls width="320" height="180" src="/movie.mp4"></video></main>');
});

const hits = [];
const server = fixture;
const xray = path.join(await stageXray(), 'xray.exe');
const proxies = [];
async function fixtureVlessProxy(clientAddress, target = server.address().port) {
  const temporary = reservePort();
  temporary.listen(0, '127.0.0.1');
  await once(temporary, 'listening');
  const { port } = temporary.address();
  await new Promise(resolve => temporary.close(resolve));
  const proxyId = randomUUID();
  const access = path.join(run, 'vless-' + proxyId + '.log');
  const proxyServer = spawn(xray, ['run', '-config=stdin:', '-format=json'], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  proxies.push({ process: proxyServer, id: proxyId });
  proxyServer.stdin.end(JSON.stringify({
    log: { access, loglevel: 'info' },
    inbounds: [{ listen: '127.0.0.1', port, protocol: 'vless', settings: { clients: [{ id: proxyId }], decryption: 'none' } }],
    outbounds: [{ protocol: 'freedom', sendThrough: clientAddress, settings: { finalRules: [
      { action: 'allow', network: 'tcp', port: target, ip: ['127.0.0.1/32'] },
      { action: 'block', blockDelay: '0' },
    ] } }],
  }));
  await expect.poll(() => new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const result = value => { socket.destroy(); resolve(value); };
    socket.once('connect', () => result(true));
    socket.once('error', () => result(false));
  })).toBe(true);
  return { process: proxyServer, access, port,
    link: 'vless://' + proxyId + '@127.0.0.1:' + port + '?type=tcp&encryption=none&security=none' };
}

async function resolvedProxy(app) {
  return app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find(item => !item.getParentWindow());
    const guest = main.contentView.children.find(child => child.webContents && child.webContents !== main.webContents && child.webContents.getURL().includes('/via-proxy'));
    return guest?.webContents.session.resolveProxy(guest.webContents.getURL()) ?? 'No guest';
  });
}
async function stopFixtureClient(app, route) {
  const address = route.match(/^SOCKS5 (127\.0\.0\.1:\d+)$/)?.[1];
  assert(address, 'The active Web must have its own local SOCKS listener');
  const sockets = execFileSync('netstat.exe', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  const rows = sockets.split(/\r?\n/).map(line => line.trim().split(/\s+/));
  const pid = Number(rows.find(([protocol, local, remote]) => protocol === 'TCP' && local === address && remote === '0.0.0.0:0')?.at(-1));
  assert(Number.isSafeInteger(pid) && pid > 0, 'The fixture listener must have a process ID');
  const lookup = `Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' | Select-Object ParentProcessId,ExecutablePath | ConvertTo-Json -Compress`;
  const owner = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', lookup], {
    encoding: 'utf8', windowsHide: true, timeout: 25_000,
  }));
  assert.equal(owner.ParentProcessId, await app.evaluate(() => process.pid));
  assert.equal(path.relative(xray, owner.ExecutablePath), '');
  process.kill(pid);
}

function probeSiteSession(app, storagePath, address) {
  return app.evaluate(async ({ BrowserWindow }, { storagePath, address }) => {
    const main = BrowserWindow.getAllWindows().find(item => !item.getParentWindow());
    const guest = main.contentView.children.find(child => child.webContents?.session.storagePath === storagePath);
    if (!guest) throw new Error('The test Web browser is absent.');
    try {
      const response = await guest.webContents.session.fetch(address, { signal: AbortSignal.timeout(5000) });
      return { source: response.headers.get('X-Fixture-Client'), prefetch: response.headers.get('X-DNS-Prefetch-Control') };
    } catch {
      return null;
    }
  }, { storagePath, address });
}
const archive = path.join(run, 'Lighting.zip');
const useLongProfile = process.argv.includes('--long-profile');
const profileName = useLongProfile
  ? 'Profile'.padEnd(174 - run.length - 1, 'p')
  : 'Profile';
const profileDirectory = path.join(run, profileName);
await mkdir(profileDirectory);

fixture.listen(0, '127.0.0.1');
await once(fixture, 'listening');
const origin = 'https://127.0.0.1:' + fixture.address().port;
const fingerprint = new X509Certificate(cert).fingerprint256;
const client = new Client({ name: 'Codex', version: '1.0.0' });
let app;
let page;
async function launch() {
  app = await _electron.launch({ executablePath: electron, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile, FORGE_FIXTURE_ORIGIN: origin, FORGE_FIXTURE_CERTIFICATE_FINGERPRINT: fingerprint,
  } });
  page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(current => current.showInactive());
  await window.dispose();
  await expect.poll(() => existsSync(path.join(profile, 'forge-mcp.json'))).toBe(true);
  await expect(page.getByRole('button', { name: 'File', exact: true })).toBeVisible();
  await app.evaluate(({ dialog }) => {
    globalThis.answers = [];
    globalThis.prompts = [];
    dialog.showMessageBox = async (_, options) => {
      globalThis.prompts.push(options);
      const response = globalThis.answers.shift() ?? 0;
      return { response };
    };
  });
}
const answer = response => app.evaluate((_, value) => { globalThis.answers.push(value); }, response);
const call = async (name, args = {}, error = false) => {
  const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 30000 })
    .catch(error => { throw new Error(name + ' · ' + error.message); });
  const result = JSON.parse(reply.content[0].text);
  assert.equal(Boolean(reply.isError), error, JSON.stringify(result));
  return result;
};
const graph = () => call('get_project');
async function request(name, args, error = false) {
  const { projectId, revision } = await graph();
  return call(name, { projectId, revision, ...args }, error);
}
async function plan(nodes, links = []) {
  const { projectId, revision, canvasId } = await graph();
  const { planId } = await call('validate_graph', { projectId, revision, canvasId, nodes, links });
  return (await call('apply_graph', { projectId, planId })).ids;
}
const link = (from, output, to, input) => ({ from, output, to, input });
const action = action => request('space_action', { action });

const inspect = nodeId => request('inspect_node', { nodeId });

try {
  await launch();
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [
    path.join(profile, 'MCP', 'forge-mcp.mjs'), 'Codex', profile,
  ] }));
  const first = graph();
  await page.getByRole('button', { name: 'Allow access', exact: true }).click();
  assert.equal((await first).canvas, 'home');
  const { projectId } = await call('create_project', { parent: run, title: 'Studio' });
  const ids = await plan([{ key: 'web', kind: 'site' }, { key: 'sources', kind: 'sources' },
    { key: 'inspection', kind: 'linkInspection' }, { key: 'cinema', kind: 'cinemaViewer' },
    { key: 'note', kind: 'note', text: origin + '/video' }], [link('note', 'text', 'cinema', 'url')]);
  const site = (key, operation, options = {}, fail = false) => request('site_action', { nodeId: ids[key], operation, ...options }, fail);
  const check = address => request('analyze_node', { nodeId: ids.inspection, operation: 'deep', address }, true);
  const local = await request('check_link', { address: origin + '/redirect' });
  assert.equal(local.level, 'green');
  assert.equal(hits.length, 0);
  const inspected = await check(origin + '/redirect');
  assert.match(JSON.stringify(inspected), /consent_required/);
  assert.equal(hits.length, 0);
  const blocked = await check(origin + '/blocked');
  assert.match(JSON.stringify(blocked), /consent_required/);
  assert(!hits.includes('/unsafe'));
  console.log('Deep inspection requires user consent');
  const proxy = await fixtureVlessProxy('127.0.0.4');
  await site('sources', 'set-proxy', { address: proxy.link }, true);
  assert.equal(await site('sources', 'proxy_status'), 'off');
  await answer(1);
  await site('sources', 'set-proxy', { address: proxy.link });
  assert.equal(await site('sources', 'proxy_status'), 'on');
  await answer(1);
  await site('sources', 'disable-proxy');
  assert.equal(await site('sources', 'proxy_status'), 'off');
  const open = key => request('open_canvas', { canvasId: ids[key] ?? key });
  const ready = key => expect.poll(async () => {
    try { return (await site(key, 'status')).level; } catch { return 'waiting'; }
  }, { timeout: 15000 }).toBe('ready');
  await open('web');
  await ready('web');
  for (const path of ['/first', '/second']) {
    await site('web', 'go', { address: origin + path });
    await expect.poll(() => hits.includes(path)).toBe(true);
    await ready('web');
  }
  const activePage = () => app.evaluate(({ BrowserWindow }, origin) => {
    const main = BrowserWindow.getAllWindows().find(item => !item.getParentWindow());
    const guest = main.contentView.children.find(child => child.webContents && child.webContents !== main.webContents && child.webContents.getURL().startsWith(origin));
    return guest?.webContents.getURL();
  }, origin);
  for (const [operation, path] of [['back', '/first'], ['forward', '/second']]) {
    await site('web', operation);
    await expect.poll(activePage).toBe(origin + path);
    await ready('web');
  }
  for (const [operation, path] of [['reload', '/second'], ['hard-reload', '/second']]) {
    const count = hits.filter(hit => hit === path).length;
    await site('web', operation);
    await expect.poll(() => hits.filter(hit => hit === path).length).toBeGreaterThan(count);
    await ready('web');
  }
  await app.evaluate(({ BrowserWindow }, origin) => {
    const main = BrowserWindow.getAllWindows().find(item => !item.getParentWindow());
    const guest = main.contentView.children.find(child => child.webContents && child.webContents !== main.webContents && child.webContents.getURL() === origin + '/second');
    return guest.webContents.executeJavaScript('document.querySelector("a").click()', true);
  }, origin);
  await expect.poll(async () => (await site('web', 'status')).download).toBe('approval');
  await site('web', 'cancel-download');
  assert.equal((await site('web', 'status')).download, 'canceled');
  await site('web', 'dismiss-download');
  assert.equal((await site('web', 'status')).download, undefined);
  await answer(1);
  await site('web', 'set-proxy', { address: proxy.link });
  assert.equal((await site('web', 'status')).proxy, 'on');
  await site('web', 'go', { address: origin + '/via-proxy' });
  await expect.poll(() => hits.includes('/via-proxy')).toBe(true);
  const route = await resolvedProxy(app);
  console.log('Verified route', route);
  await stopFixtureClient(app, route);
  await expect.poll(async () => (await site('web', 'status')).proxy).toBe('error');
  await site('web', 'go', { address: origin + '/kill-switch' });
  await new Promise(resolve => setTimeout(resolve, 350));
  assert(!hits.includes('/kill-switch'));
  await answer(1);
  await site('web', 'disable-proxy');
  console.log('Sources and Web proxy, kill switch passed');
  await open('space');
  await open('cinema');
  await ready('cinema');
  await expect.poll(() => hits.includes('/movie.mp4')).toBe(true);
  await site('cinema', 'cinema-play');
  await site('cinema', 'cinema-pause');
  await site('cinema', 'mute');
  await site('cinema', 'cinema-expand');
  await site('cinema', 'cinema-restore');
  const note = await site('cinema', 'note', { text: 'Shot A' });
  const id = note.entries.find(entry => entry.kind === 'note').id;
  await site('cinema', 'setTime', { entryId: id, timeMs: 1000 });
  await site('cinema', 'test');
  await site('cinema', 'open');
  const captured = await site('cinema', 'capture');
  assert(captured.entries.some(entry => entry.kind === 'capture'));
  await site('cinema', 'delete', { entryId: id });
  console.log('PASS: Cinema playback, journal, time and capture');
} finally {
  await client.close();
  await app?.close();
  for (const proxy of proxies) if (proxy.process.exitCode === null) proxy.process.kill();
  fixture.closeAllConnections();
  fixture.close();
}
