import { chromeCommand, openSpaceNode } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, rename, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { formatBytes } from '../ui/src/byte-size.ts';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'directory-source-'));
const project = path.join(run, 'Directory sources qualification');
const profile = path.join(run, 'Profile');
const outside = path.join(run, 'Outside');
await mkdir(outside);
const digest = value => createHash('sha256').update(value).digest('hex');

async function launch() {
  const app = await _electron.launch({
    executablePath, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile },
  });
  await app.evaluate(({ dialog }, locations) => {
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false, filePaths: [options.title === 'Choose where to create the project folder' ? locations.parent : locations.project],
    });
  }, { parent: run, project: project });
  return app;
}

let app = await launch();
try {
  let page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Directory sources qualification');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page.getByText('0 objects · 0 links')).toBeVisible();
  const tiles = Array.from({ length: 25 }, (_, i) => 'item-' + String(i + 1).padStart(2, '0') + '.txt');
  const nested = path.join(project, 'materials');
  const storage = path.join(project, 'assets');
  await Promise.all([mkdir(nested), mkdir(storage, { recursive: true })]);
  const exterior = path.join(outside, 'outside.txt');
  const secret = 'Contents outside the project.';
  await writeFile(exterior, secret);
  await Promise.all([
    symlink(outside, path.join(project, 'outside-folder'), 'junction'),
    link(exterior, path.join(project, 'linked-text.txt')),
    writeFile(path.join(storage, 'hidden.txt'), 'protected store'),
    writeFile(path.join(project, 'begin.txt'), 'alpha\n'),
    writeFile(path.join(project, 'unknown.bin'), Buffer.from([1, 2, 3])),
    writeFile(path.join(project, 'invalid.png'), 'not an image'),
    writeFile(path.join(nested, 'z-edited.md'), 'beta\n'),
    ...tiles.map(name => writeFile(path.join(nested, name), 'a row for paging\n')),
  ]);
  const fixedTime = new Date('2024-01-10T12:00:00Z');
  await utimes(path.join(project, 'begin.txt'), fixedTime, fixedTime);
  const pixel = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 23;
    canvas.height = 14;
    const context = canvas.getContext('2d');
    context.fillStyle = '#cc1212';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const red = canvas.toDataURL().split(',')[1];
    context.fillStyle = '#2156cb';
    context.fillRect(0, 0, canvas.width, canvas.height);
    return [red, canvas.toDataURL().split(',')[1]];
  });
  await Promise.all([
    writeFile(path.join(project, 'left.png'), Buffer.from(pixel[0], 'base64')),
    writeFile(path.join(project, 'right.png'), Buffer.from(pixel[1], 'base64')),
  ]);

  const view = () => page.evaluate(() => window.forge.project.view()).then(reply => reply.value);
  const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
  const back = () => page.getByRole('button', { name: 'Back', exact: true }).click();
  const metadata = () => page.getByRole('region', { name: 'Metadata analysis' });
  const api = (key, request) => page.evaluate(({ key, request }) => window.forge.project[key](request), { key, request });
  async function connect(source, target, title) {
    await chromeCommand(page, 'View', 'Data Links…');
    const links = page.getByRole('region', { name: 'Data Links' });
    await links.getByLabel('Source port').selectOption(source);
    await links.getByLabel('Target port').selectOption(target);
    await links.getByRole('button', { name: 'Connect', exact: true }).press('Enter');
    await expect(links.getByText(title, { exact: true })).toBeVisible();
    await links.getByRole('button', { name: 'Close links' }).click();
  }

  await chromeCommand(page, 'Add object', 'Add Directory');
  await expect(page.getByText('1 objects · 0 links')).toBeVisible();
  await chromeCommand(page, 'Add object', 'Add Metadata Inspection');
  await expect(page.getByText('2 objects · 0 links')).toBeVisible();
  await chromeCommand(page, 'Add object', 'Add Comparison');
  await expect(page.getByText('3 objects · 0 links')).toBeVisible();
  const created = await view();
  const ids = Object.fromEntries(created.space.nodes.map(node => [node.content.typeId, node.id]));
  const directory = ids['forge.directory'];
  const meta = { projectId: created.space.projectId, targetId: ids['forge.metadata'] };
  const comp = { projectId: created.space.projectId, targetId: ids['forge.comparison'] };
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await connect(directory + ':files', meta.targetId + ':files', 'Directory · files → Metadata Inspection · files');
  const rejectDirectoryComparison = await api('apply', { projectId: comp.projectId, operationId: randomUUID(),
    baseRevision: (await view()).revision, change: { kind: 'connect', id: randomUUID(),
      source: { nodeId: directory, portId: 'files' }, target: { nodeId: comp.targetId, portId: 'sources' } } });
  assert.equal(rejectDirectoryComparison.error.code, 'LINK_INCOMPATIBLE');
  const linked = await view();
  const metaLink = linked.space.links.find(link => link.target.nodeId === meta.targetId).id;
  const firstPage = (await api('linkedAssets', { ...meta, linkId: metaLink, offset: 0, limit: 2 })).value;
  assert.equal(firstPage.total, 31);
  assert.equal(firstPage.unavailableCount, 2);
  const tail = (await api('linkedAssets', {
    ...meta, linkId: metaLink, sourceRevision: firstPage.sourceRevision, offset: firstPage.nextOffset, limit: 100,
  })).value;
  const names = [...firstPage.items, ...tail.items].map(item => item.name);
  assert.equal(names.length, new Set(names).size);
  assert.ok(names.includes('materials/z-edited.md'));
  assert.ok(names.includes('unknown.bin'));
  assert.ok(!names.some(name => /outside|linked-text|hidden|\.forge/.test(name)));
  assert.ok(firstPage.items.every(item => item.sha256 === null));

  await openSpaceNode(page, card(meta.targetId));
  await expect.poll(async () => (await api('metadataStatus', meta)).value?.state).toBe('current');
  await expect(metadata().getByText('2 entries unavailable in the source.', { exact: true })).toBeVisible();
  const oldMeta = (await api('metadataStatus', meta)).value.latest;
  const rows = (await api('metadataFiles', { ...meta, resultId: oldMeta.id, offset: 0, limit: 100 })).value.files;
  const row = name => rows.find(file => file.asset.name === name);
  assert.equal(row('begin.txt').asset.sha256, digest('alpha\n'));
  assert.equal(row('unknown.bin').asset.sha256, digest(Buffer.from([1, 2, 3])));
  assert.equal(row('unknown.bin').asset.format, null);
  assert.match(row('invalid.png').issue, /Image header is unavailable/);
  assert.deepEqual([row('left.png').image.width, row('left.png').image.height], [23, 14]);
  await back();

  const first = path.join(project, 'begin.txt');
  const beforeEdit = await stat(first, { bigint: true });
  await writeFile(first, 'omega\n');
  await utimes(first, fixedTime, fixedTime);
  const afterEdit = await stat(first, { bigint: true });
  assert.equal(afterEdit.size, beforeEdit.size);
  assert.equal(afterEdit.mtimeNs, beforeEdit.mtimeNs);
  const staleCursor = await api('linkedAssets', { ...meta, linkId: metaLink, sourceRevision: firstPage.sourceRevision, offset: 0, limit: 2 });
  assert.equal(staleCursor.error.code, 'SOURCE_CHANGED');
  await writeFile(path.join(project, 'right.png'), Buffer.from(pixel[0], 'base64'));
  assert.equal((await api('metadataPreview', { ...meta, resultId: oldMeta.id, versionId: row('right.png').asset.versionId })).error.code, 'SOURCE_CHANGED');
  assert.equal(await readFile(exterior, 'utf8'), secret);

  await app.close();
  app = await launch();
  page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('region', { name: 'Recent projects' }).getByRole('button', { name: 'Directory sources qualification' }).click();
  await expect(page.getByText('3 objects · 1 links')).toBeVisible();
  await expect.poll(async () => (await api('metadataStatus', meta)).value?.state).toBe('current');
  assert.deepEqual((await api('metadataHistory', meta)).value.find(item => item.summary.id === oldMeta.id)?.summary, oldMeta);

  await chromeCommand(page, 'Add object', 'Add Research');
  await expect(page.getByText('4 objects · 1 links')).toBeVisible();
  const research = (await view()).space.nodes.find(node => node.content.typeId === 'forge.research').id;
  for (const [port, title] of [['fileCount', 'File count'], ['folderSize', 'Folder size']]) {
    await connect(directory + ':' + port, research + ':sources', 'Directory · ' + title + ' → Research · sources');
  }
  const metrics = (await view()).space.links.filter(link => link.target.nodeId === research);
  const metric = (port, sourceRevision) => api('linkedText', {
    projectId: created.space.projectId, targetId: research,
    linkId: metrics.find(link => link.source.portId === port).id, sourceRevision,
  });
  const rootCount = (await metric('fileCount')).value;
  assert.equal(rootCount.text, '31');
  const bytes = async names => (await Promise.all(names.map(name => stat(path.join(project, name))))).reduce((total, file) => total + file.size, 0);
  assert.equal((await metric('folderSize')).value.text, String(await bytes(names)));
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const workspace = page.getByRole('region', { name: 'Project Directory' });
  const preview = card(directory).getByLabel('Directory preview');
  const folderButton = name => workspace.getByRole('button', { name, exact: true });
  const directoryCommand = async (name, command) => {
    await folderButton(name).click({ button: 'right' });
    await page.getByRole('menuitem', { name: command, exact: true }).click();
  };
  const secondBranch = path.join(project, 'references');
  await mkdir(secondBranch);
  await writeFile(path.join(secondBranch, 'reflist.txt'), 'reference list');
  const previousFiles = (await api('linkedAssets', { ...meta, linkId: metaLink, offset: 0, limit: 2 })).value;
  await expect(preview.getByText('materials', { exact: true })).toBeVisible();
  await expect(preview.getByText('references', { exact: true })).toBeVisible();
  await openSpaceNode(page, card(directory));
  await expect(folderButton('Project root')).toHaveCSS('color', 'rgb(34, 103, 59)');
  await directoryCommand('materials', 'Exclude from indexing');
  await expect(folderButton('materials')).toHaveCSS('color', 'rgb(164, 43, 50)');
  await directoryCommand('references', 'Exclude from indexing');
  await expect(folderButton('references')).toHaveAttribute('data-excluded', 'true');
  await back();
  await expect(preview.getByText('materials', { exact: true })).toHaveCount(0);
  await expect(preview.getByText('references', { exact: true })).toHaveCount(0);
  await expect(preview.getByText('begin.txt', { exact: true })).toBeVisible();
  const remaining = names.filter(name => !name.startsWith('materials/'));
  assert.equal((await metric('fileCount')).value.text, String(remaining.length));
  assert.equal((await metric('folderSize')).value.text, String(await bytes(remaining)));
  const filtered = (await api('linkedAssets', { ...meta, linkId: metaLink, offset: 0, limit: 100 })).value;
  assert.deepEqual(filtered.items.map(item => item.name), remaining);
  assert.equal((await api('linkedAssets', {
    ...meta, linkId: metaLink, sourceRevision: previousFiles.sourceRevision, offset: 0, limit: 2,
  })).error.code, 'SOURCE_CHANGED');

  await openSpaceNode(page, card(directory));
  const folder = folderButton('materials');
  await directoryCommand('materials', 'Include in indexing');
  await expect(folder).not.toHaveAttribute('data-excluded', 'true');
  await expect(folderButton('references')).toHaveAttribute('data-excluded', 'true');
  await directoryCommand('materials', 'Use for preview and outputs');
  await expect(folder.locator('.directory-preview-marker')).toBeVisible();
  await expect(folder).toHaveCSS('color', 'rgb(34, 103, 59)');
  await directoryCommand('materials', 'Exclude from indexing');
  await expect(folder).toHaveAttribute('data-excluded', 'true');
  await back();
  await expect(preview.getByText('Excluded from indexing', { exact: true })).toBeVisible();
  assert.equal((await metric('fileCount')).value.text, '0');
  assert.equal((await metric('folderSize')).value.text, '0');
  assert.equal((await api('linkedAssets', { ...meta, linkId: metaLink, offset: 0, limit: 10 })).value.total, 0);
  await openSpaceNode(page, card(directory));
  await directoryCommand('materials', 'Include in indexing');
  await expect(folder).toHaveCSS('color', 'rgb(34, 103, 59)');
  await back();
  assert.equal((await metric('fileCount')).value.text, '26');
  assert.equal((await metric('folderSize')).value.text, String(await bytes(names.filter(name => name.startsWith('materials/')))));
  assert.equal((await metric('fileCount', rootCount.sourceRevision)).error.code, 'SOURCE_CHANGED');
  const scoped = (await api('linkedAssets', { ...meta, linkId: metaLink, offset: 0, limit: 100 })).value;
  assert.equal(scoped.total, 26);
  assert.ok(scoped.items.every(item => item.name.startsWith('materials/')));
  assert.equal((await api('linkedAssets', {
    ...meta, linkId: metaLink, sourceRevision: previousFiles.sourceRevision, offset: 0, limit: 2,
  })).error.code, 'SOURCE_CHANGED');
  await writeFile(path.join(project, 'root-only.txt'), 'File outside the selected folder');
  assert.equal((await metric('fileCount')).value.text, '26');
  assert.equal((await metric('folderSize')).value.text, String(await bytes(names.filter(name => name.startsWith('materials/')))));
  assert.deepEqual((await api('linkedAssets', { ...meta, linkId: metaLink, offset: 0, limit: 100 })).value, scoped);
  await expect.poll(async () => (await api('metadataStatus', meta)).value?.state).toBe('current');
  const scopedMeta = (await api('metadataStatus', meta)).value.latest;
  const scopedRows = (await api('metadataFiles', { ...meta, resultId: scopedMeta.id, offset: 0, limit: 100 })).value.files;
  assert.deepEqual(scopedRows.map(file => file.asset.name), scoped.items.map(item => item.name));
  await writeFile(path.join(nested, 'outside-edit.txt'), 'new');
  assert.equal((await metric('fileCount')).value.text, '27');
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await card(research).press('Enter');
  await page.getByLabel('Linked source').selectOption({ label: 'Directory · File count' });
  await page.getByRole('button', { name: 'Capture source', exact: true }).click();
  await expect.poll(async () => {
    const source = (await view()).space.nodes.find(node => node.id === research);
    return JSON.parse(source.content.payload).sources[0]?.versions[0]?.material.text;
  }).toBe('27');
  await back();

  const addNote = async text => {
    await page.getByRole('button', { name: 'Add note', exact: true }).click();
    const field = page.getByRole('textbox', { name: 'Note text' });
    await field.fill(text);
    await field.press('Escape');
    await expect.poll(async () => (await view()).space.nodes.some(node => node.content.text === text)).toBe(true);
    return (await view()).space.nodes.find(node => node.content.text === text).id;
  };
  const display = await addNote('Folder summary');
  const written = await addNote('Text from another note');
  await connect(directory + ':fileCount', display + ':text', 'Directory · File count → Untitled note · text');
  await connect(directory + ':folderSize', display + ':text', 'Directory · Folder size → Untitled note · text');
  await connect(written + ':text', display + ':text', 'Untitled note · text → Untitled note · text');
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const values = card(display).locator('.note-linked-value');
  const scopedBytes = await bytes([...names.filter(name => name.startsWith('materials/')), 'materials/outside-edit.txt']);
  await expect(values).toHaveText(['File count 27', 'Folder size ' + formatBytes(scopedBytes), 'Text from another note']);
  await expect(card(display).locator('.react-flow__handle-left')).toHaveAttribute('data-connected', 'true');
  await expect(card(display).getByText('Folder summary', { exact: true })).toBeVisible();
  const noteGraph = await view();
  const incoming = noteGraph.space.links.filter(link => link.target.nodeId === display);
  const incomingEdges = page.locator(incoming.map(link => '.react-flow__edge[data-id="' + link.id + '"]').join(', '));
  await expect(incomingEdges.locator('.react-flow__edge-text')).toHaveText(['File count', 'Folder size', 'Text']);
  await expect.poll(() => incomingEdges.evaluateAll(edges => {
    if (edges.length !== 3) return false;
    const lanes = edges.map(edge => {
      const label = edge.querySelector('.react-flow__edge-textbg')?.getBoundingClientRect();
      const path = edge.querySelector('.react-flow__edge-path');
      const length = path.getTotalLength();
      const [, mergeX, targetY, targetX] = path.getAttribute('d').match(/H([^HV]+)V([^HV]+)H([^HV]+)$/) ?? [];
      const branch = path.getPointAtLength(length - 42);
      const tip = path.getPointAtLength(length);
      const rightAngle = Math.abs(+targetX - tip.x) < .1 && Math.abs(+targetY - tip.y) < .1 &&
        Math.abs(+mergeX - (tip.x - 32)) < .1 && (Math.abs(branch.y - tip.y) < .1 || Math.abs(branch.x - +mergeX) < .1);
      return { label, branch, tip, rightAngle };
    });
    if (lanes.some(lane => !lane.label?.height || !lane.rightAngle)) return false;
    const topDown = lanes.map(lane => lane.label).sort((a, b) => a.top - b.top);
    return topDown.every((label, index) => index === 0 || topDown[index - 1].bottom < label.top) &&
      new Set(lanes.map(lane => Math.round(lane.branch.y))).size === 3 &&
      lanes.every(lane => Math.hypot(lane.tip.x - lanes[0].tip.x, lane.tip.y - lanes[0].tip.y) < .1);
  })).toBe(true);
  assert.ok(await card(display).evaluate(node => {
    const label = node.querySelector('.note-output-label').getBoundingClientRect();
    const port = node.querySelector('.react-flow__handle-right').getBoundingClientRect();
    return label.right < port.left && Math.abs((label.top + label.bottom) - (port.top + port.bottom)) <= 2;
  }));
  const repeated = await addNote('Repeated summary');
  await connect(display + ':text', repeated + ':text', 'Untitled note · text → Untitled note · text');
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const repeatedValue = card(repeated).locator('.note-linked-value');
  const forwardedText = (count, bytes) => ['Folder summary', 'File count ' + count, 'Folder size ' + formatBytes(bytes), 'Text from another note'].join('\n');
  const repeatedGraph = await view();
  const forwardedLink = repeatedGraph.space.links.find(link => link.target.nodeId === repeated);
  const readForwarded = sourceRevision => api('linkedText', {
    projectId: created.space.projectId, targetId: repeated, linkId: forwardedLink.id, sourceRevision,
  });
  const previousText = (await readForwarded()).value;
  assert.equal(previousText.text, forwardedText(27, scopedBytes));
  await expect.poll(() => repeatedValue.textContent()).toBe(forwardedText(27, scopedBytes));

  await writeFile(path.join(nested, 'note-live.txt'), 'more');
  await expect(values).toHaveText(['File count 28', 'Folder size ' + formatBytes(scopedBytes + 4), 'Text from another note']);
  await expect.poll(() => repeatedValue.textContent()).toBe(forwardedText(28, scopedBytes + 4));
  assert.equal((await readForwarded(previousText.sourceRevision)).error.code, 'SOURCE_CHANGED');

  const rejected = await api('apply', { projectId: created.space.projectId, operationId: randomUUID(), baseRevision: repeatedGraph.revision,
    change: { kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' },
      target: { nodeId: display, portId: 'text' } } });
  assert.equal(rejected.error.code, 'LINK_INCOMPATIBLE');
  await chromeCommand(page, 'View', 'Data Links…');
  const links = page.getByRole('region', { name: 'Data Links' });
  await links.getByLabel('Source port').selectOption(directory + ':files');
  await expect(links.getByLabel('Target port').locator('option').filter({ hasText: 'Untitled note' })).toHaveCount(0);
  await links.getByRole('button', { name: 'Close links' }).click();
  assert.equal((await view()).space.nodes.find(node => node.id === display).content.text, 'Folder summary');

  const edgeFor = port => page.locator('.react-flow__edge[data-id="' + incoming.find(link => link.source.portId === port).id + '"]');
  const pointOnEdge = async edge => edge.evaluate(element => {
    const path = element.querySelector('.react-flow__edge-interaction');
    const matrix = path.getScreenCTM();
    const length = path.getTotalLength();
    // Find a clickable point on this branch, away from the part shared with the other edges.
    for (let step = 2; step < 18; step++) {
      const point = path.getPointAtLength(length * step / 20).matrixTransform(matrix);
      if (document.elementFromPoint(point.x, point.y)?.closest('.react-flow__edge') === element) {
        return { x: point.x, y: point.y };
      }
    }
    throw new Error('Could not hit the link on Space');
  });
  const countEdge = edgeFor('fileCount');
  const sizeEdge = edgeFor('folderSize');
  const countPoint = await pointOnEdge(countEdge);
  await page.mouse.click(countPoint.x, countPoint.y);
  await expect(countEdge).toHaveCount(1);
  await page.keyboard.down('Control');
  await page.mouse.click(countPoint.x, countPoint.y);
  await page.keyboard.up('Control');
  await expect(countEdge).toHaveCount(0);
  await expect(sizeEdge).toHaveCount(1);
  await expect(values).toHaveText(['Folder size ' + formatBytes(scopedBytes + 4), 'Text from another note']);
  await page.keyboard.press('Control+z');
  await expect(countEdge).toHaveCount(1);

  const sizePoint = await pointOnEdge(sizeEdge);
  await page.mouse.click(sizePoint.x, sizePoint.y, { button: 'right' });
  const linkMenu = page.getByRole('menu', { name: 'Link actions' });
  await expect(linkMenu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(linkMenu).toHaveCount(0);
  await expect(sizeEdge).toHaveCount(1);
  await page.mouse.click(sizePoint.x, sizePoint.y, { button: 'right' });
  await linkMenu.getByRole('menuitem', { name: 'Remove link', exact: true }).click();
  await expect(sizeEdge).toHaveCount(0);
  await expect(countEdge).toHaveCount(1);
  await page.keyboard.press('Control+z');
  await expect(sizeEdge).toHaveCount(1);
  await page.keyboard.press('Control+Shift+z');
  await expect(sizeEdge).toHaveCount(0);
  assert.equal((await view()).space.links.some(link => link.id === incoming.find(item => item.source.portId === 'folderSize').id), false);

  const selected = path.join(project, 'Empty selection');
  const movedSelection = path.join(project, 'Moved externally');
  await mkdir(selected);
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await card(directory).press('Enter');
  const selectedFolder = workspace.getByRole('button', { name: 'Empty selection', exact: true });
  await selectedFolder.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Use for preview and outputs', exact: true }).click();
  await expect(selectedFolder.locator('.directory-preview-marker')).toBeVisible();
  await back();
  await expect(preview.getByText('Empty folder', { exact: true })).toBeVisible();
  assert.equal((await metric('fileCount')).value.text, '0');
  assert.equal((await metric('folderSize')).value.text, '0');
  assert.equal((await api('linkedAssets', { ...meta, linkId: metaLink, offset: 0, limit: 100 })).value.total, 0);

  async function assertUnavailableScope() {
    await expect(preview.getByText('Empty selection', { exact: true })).toBeVisible();
    await expect(preview.getByText('Folder unavailable', { exact: true })).toBeVisible();
    const selection = (await view()).space.nodes.find(node => node.id === directory).content.payload;
    assert.deepEqual(JSON.parse(selection).folder, ['Empty selection']);
    for (const port of ['fileCount', 'folderSize']) assert.equal((await metric(port)).ok, false);
    assert.equal((await api('linkedAssets', { ...meta, linkId: metaLink, offset: 0, limit: 100 })).ok, false);
    assert.equal((await api('metadataStatus', meta)).value.state, 'sourceUnavailable');
  }

  await rename(selected, movedSelection);
  await assertUnavailableScope();
  await rename(movedSelection, selected);
  await expect(preview.getByText('Empty folder', { exact: true })).toBeVisible();
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
  await card(directory).press('Enter');
  await selectedFolder.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete…', exact: true }).click();
  await expect(workspace.getByText('Entry deleted. Choose a folder for the preview and outputs.')).toBeVisible();
  await back();
  await assertUnavailableScope();
  assert.equal(await readFile(path.join(project, 'root-only.txt'), 'utf8'), 'File outside the selected folder');

  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    platform: process.platform, listedFiles: firstPage.total, unavailableEntries: firstPage.unavailableCount,
    protectedStorageAndExternalLinksExcluded: true, nestedPager: true, metadataHashesAndHeader: true,
    directoryComparisonRejected: true, sameLengthExternalEditDetected: true,
    staleCursorRejected: true, revokedPreview: true, preservedResultsAfterRestart: true,
    selectedFolderScopedAllOutputs: true, outsideFileIgnoredByOutputsAndAnalysis: true, missingFolderNeverFallsBackToRoot: true,
    folderSizeInBytes: true, liveCountCapturedInResearch: true,
    multipleFolderExclusionsFromPreviewAndAllOutputs: true, excludedSelectedFolderDoesNotChangeScope: true,
    noteShowsMultipleLinkedValues: true, noteRefreshesAfterExternalChanges: true, noteRejectsFileCollections: true,
    incomingPathsAndLabelsSeparated: true, incomingBranchesJoinAtRightAngles: true, noteOutputLabelCentered: true, noteForwardsLiveText: true,
    removeLinkByControlClickAndContextMenu: true, undoRedoLinkRemoval: true,
  }, null, 2) + '\n');
  console.log('Directory Data Links on Windows PASS. Evidence: ' + run);
} finally {
  await app.close();
}
