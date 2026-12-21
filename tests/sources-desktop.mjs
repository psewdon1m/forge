import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, unlink } from 'node:fs/promises';
import { createServer } from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'sources-'));
const keyPath = path.join(run, 'key.pem');
const certPath = path.join(run, 'cert.pem');
execFileSync(process.env.FORGE_TEST_OPENSSL ?? 'C:/Program Files/Git/usr/bin/openssl.exe', [
  'req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1', '-subj', '/CN=127.0.0.1',
  '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyPath, '-out', certPath,
], { windowsHide: true, stdio: 'ignore' });
const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
await Promise.all([unlink(keyPath), unlink(certPath)]);
const server = createServer({ key, cert }, (request, response) => {
  if (request.url === '/unfinished.png') {
    response.writeHead(200, { 'Content-Type': 'image/png' });
    response.flushHeaders();
    return;
  }
  if (request.url === '/restricted') {
    response.writeHead(403, { 'Content-Type': 'text/html' });
    response.end('<title>Restricted reference</title><body style="background:#234b65"><h1>Sign in to continue</h1><img src="/unfinished.png" alt=""></body>');
    return;
  }
  const shared = request.url === '/shared';
  response.writeHead(200, { 'Content-Type': 'text/html' });
  response.end(shared
    ? '<title>Shared reference</title><h1 style="color:#265">Shared page</h1>'
    : '<title>Lighting notes</title><h1 style="color:#a32">Lighting setup</h1>');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'https://127.0.0.1:' + server.address().port;
const profile = path.join(run, 'Profile');
const project = 'Sources test';
const manual = origin + '/lighting';
const shared = origin + '/shared';
let app;
async function launch() {
  app = await _electron.launch({ executablePath: electron, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile,
    FORGE_FIXTURE_ORIGIN: origin, FORGE_FIXTURE_CERTIFICATE_FINGERPRINT: new X509Certificate(cert).fingerprint256,
  } });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow, dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).showInactive();
  }, run);
  page.setDefaultTimeout(10_000);
  return page;
}
try {
  let page = await launch();
  const button = name => page.getByRole('button', { name, exact: true });
  const api = async (name, input) => {
    const reply = await page.evaluate(([method, value]) => window.forge.project[method](value), [name, input]);
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value;
  };
  const view = () => api('view');
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill(project);
  await button('Create project').click();
  const { projectId } = (await view()).space;
  const apply = async change => api('apply', { projectId, change, baseRevision: (await view()).revision, operationId: randomUUID() });
  const portal = async (label, kind, x, y, payload) => {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label, position: { x, y }, content: {
      kind: 'portal', typeId: 'forge.' + kind, plainId: randomUUID(), schemaVersion: 1, payload: JSON.stringify(payload),
    } } });
    return id;
  };
  const site = await portal('Original Site', 'site', 0, 0, { url: shared, reference: null });
  const first = await portal('Reference links', 'sources', 350, 0, {});
  const second = await portal('All links', 'sources', 700, 0, {});
  const note = randomUUID();
  await apply({ kind: 'add', node: { id: note, label: 'Counter', position: { x: 1050, y: 0 }, content: { kind: 'note', text: '' } } });
  const downstream = randomUUID();
  await apply({ kind: 'add', node: { id: downstream, label: 'Copy of note', position: { x: 1350, y: 0 },
    content: { kind: 'note', text: '' } } });
  async function connect(from, port, to, input) {
    const id = randomUUID();
    await apply({ kind: 'connect', id, source: { nodeId: from, portId: port }, target: { nodeId: to, portId: input } });
    return id;
  }
  await connect(site, 'url', first, 'links');
  await connect(site, 'url', second, 'links');
  await connect(first, 'links', second, 'links');
  const linkId = await connect(second, 'linkCount', note, 'text');
  const count = async () => (await api('linkedText', { projectId, targetId: note, linkId })).text;
  const forwarded = await connect(note, 'text', downstream, 'text');
  const readForwarded = async () => (await api('linkedText', { projectId, targetId: downstream, linkId: forwarded })).text;
  assert.equal(await count(), '1');
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await chromeCommand(page, 'View', 'Data Links…');
  const dataLinks = page.getByRole('region', { name: 'Data Links' });
  await dataLinks.getByLabel('Source port').selectOption(second + ':links');
  await dataLinks.getByLabel('Target port').selectOption(note + ':text');
  await dataLinks.getByRole('button', { name: 'Connect', exact: true }).press('Enter');
  await expect(dataLinks.getByText('All links · Links → Counter · text', { exact: true })).toBeVisible();
  await button('Close links').click();
  const urlLink = (await view()).space.links.find(link => link.source.nodeId === second && link.source.portId === 'links' &&
    link.target.nodeId === note && link.target.portId === 'text');
  assert.equal(urlLink.dataType, 'LinkCollection');
  const readUrls = async () => (await api('linkedText', { projectId, targetId: note, linkId: urlLink.id })).text;
  assert.equal(await readUrls(), shared);
  const card = id => page.locator('[aria-label="Space canvas"] .react-flow__node[data-id="' + id + '"]');
  async function open(id) {
    await button('Fit all').click();
    await card(id).press('Enter');
    await expect(page.getByRole('region', { name: 'Sources links' })).toBeVisible();
  }
  await button('Fit all').click();
  const canvasImage = card(site).locator('.site-card-preview img');
  await expect(canvasImage).toBeVisible({ timeout: 18_000 });
  await expect(canvasImage).toHaveCSS('object-fit', 'cover');
  await open(first);
  const siteImage = page.locator('.source-thumbnail img');
  await expect(siteImage).toBeVisible({ timeout: 18_000 });
  await expect(siteImage).toHaveCSS('object-fit', 'cover');
  await expect.poll(() => siteImage.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  await page.locator('.source-card').filter({ hasText: 'Original Site' }).click();
  await expect(page.getByLabel('HTTPS address')).toHaveValue(shared);
  await expect(page.getByText('Page loaded.', { exact: true })).toBeVisible();
  await button('Back').click();
  await expect(page.getByRole('region', { name: 'Sources links' })).toBeVisible();
  await expect(page.getByLabel('Link title')).toHaveCount(0);
  await page.getByLabel('Link address').fill(manual + '#overview');
  await button('Add link').click();
  const saved = () => page.locator('.source-card').filter({ hasText: 'Lighting notes' });
  await expect(saved().locator('img')).toBeVisible({ timeout: 18_000 });
  await expect(saved().locator('img')).toHaveCSS('object-fit', 'cover');
  await expect.poll(() => saved().locator('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  assert.equal(await count(), '2');
  await page.getByLabel('Link address').fill(manual);
  await button('Add link').click();
  await expect(page.getByRole('alert').filter({ hasText: 'already saved' })).toBeVisible();
  await saved().click();
  await expect(page.getByLabel('HTTPS address')).toHaveValue(manual);
  await expect(page.getByText('Page loaded.', { exact: true })).toBeVisible();
  await button('Back to links').click();
  await expect(page.getByRole('region', { name: 'Sources links' })).toBeVisible();
  await button('Back').click();
  await expect(card(first).locator('.card-preview')).toHaveText('2 links');
  await expect(card(second).locator('.card-preview')).toHaveText('2 links');
  await expect(card(note).locator('.note-linked-value', { hasText: 'Link count 2' })).toBeVisible();
  const urlList = card(note).locator('.note-linked-value', { hasText: shared });
  await expect(urlList).toHaveCSS('white-space', 'pre-wrap');
  await expect.poll(() => urlList.textContent()).toBe(shared + '\n' + manual);
  assert.equal(await readUrls(), shared + '\n' + manual);
  assert.equal(await readForwarded(), ['Link count 2', shared, manual].join('\n'));
  await app.close();
  app = undefined;
  page = await launch();
  await page.getByRole('region', { name: 'Recent projects' }).getByRole('button', { name: project, exact: true }).click();
  await open(first);
  await expect(saved()).toContainText(manual);
  await button('Remove ' + manual).click();
  await expect(page.locator('.source-card').filter({ hasText: manual })).toHaveCount(0);
  assert.equal(await count(), '1');
  assert.equal(await readUrls(), shared);

  const restricted = origin + '/restricted';
  await page.getByLabel('Link address').fill(restricted);
  await button('Add link').click();
  const restrictedCard = page.locator('.source-card').filter({ hasText: 'Restricted reference' });
  await expect(restrictedCard).toContainText(restricted, { timeout: 10_000 });
  await expect.poll(() => restrictedCard.locator('img').evaluate(image => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    context.drawImage(image, image.naturalWidth / 2, image.naturalHeight / 2, 1, 1, 0, 0, 1, 1);
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    return blue > green && green > red && red < 64;
  })).toBe(true);
  console.log('Sources saved and connected links, screenshots, nested count and persistence PASS.');
} finally {
  if (app) await app.close();
  server.closeAllConnections();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
