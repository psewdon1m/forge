import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
assert(executable, 'Select the exact installed or dev Core');

const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'inspector-webp-'));
const title = 'WebP frame inventory';
const project = path.join(run, title);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const join = (...parts) => Buffer.concat(parts.map(value => Buffer.isBuffer(value) ? value : Buffer.from(value)));
const u24 = number => { const bytes = Buffer.alloc(3); bytes.writeUIntLE(number, 0, 3); return bytes; };
const u32 = number => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(number); return bytes; };
const chunk = (kind, payload, pad = 0) => join(kind, u32(payload.length), payload, payload.length % 2 ? [pad] : []);
const riff = (...items) => {
  const body = join('WEBP', ...items);
  return join('RIFF', u32(body.length), body);
};
const header = (flags, width = 4, height = 4) => chunk('VP8X', join([flags, 0, 0, 0], u24(width - 1), u24(height - 1)));
const animation = chunk('ANIM', Buffer.from([7, 5, 3, 11, 4, 0]));
const largeCode = Buffer.from('2f03c000000750ad3ed4bcff8188e87f00', 'hex');
const smallCode = Buffer.from('2f0140001007d0887617ac788188e87f00', 'hex');
const code = chunk('VP8L', largeCode);
const mini = chunk('VP8L', smallCode);
const frame = (x, y, width, height, duration, flags, ...parts) =>
  chunk('ANMF', join(u24(x), u24(y), u24(width - 1), u24(height - 1), u24(duration), [flags], ...parts));

const xmp = Buffer.from('<x:xmpmeta xmlns:x="adobe:ns:meta/">PRIVATE_WEBP_PAYLOAD_CANARY</x:xmpmeta>');
const exif = Buffer.from('45786966000049492a0008000000000000000000', 'hex');
const color = Buffer.alloc(128);
color.writeUInt32BE(color.length);
color.write('acsp', 36);
const withExif = chunk('EXIF', exif);
const withXmp = chunk('XMP ', xmp);
const withIcc = chunk('ICCP', color);
const first = frame(0, 0, 4, 4, 17, 2, code);
const second = frame(1, 1, 2, 2, 65, 1, mini, chunk('ZZZZ', Buffer.from([7])));
const good = riff(header(0x3e), withIcc, animation, first, second, withExif, withXmp);
const trailing = chunk('JUNK', Buffer.from('UNPARSED_TRAILER'));
const oversized = Buffer.alloc(4 * 1024 * 1024 + 1);
const many = Array.from({ length: 128 }, () => first);
const fixtures = {
  '01-animated.webp': good,
  '02-simple.webp': riff(code),
  '03-extended.webp': riff(header(0x04), code, withXmp),
  '04-bad-rectangle.webp': riff(header(0x12), animation, first, frame(2, 1, 2, 2, 65, 1, mini)),
  '05-dimension-conflict.webp': riff(header(0x02), animation, frame(0, 0, 2, 2, 17, 2, code)),
  '06-extra-image.webp': riff(header(0x02), animation, frame(0, 0, 4, 4, 17, 2, code, code)),
  '07-nested-pad.webp': riff(header(0x02), animation, frame(0, 0, 4, 4, 17, 2, code, chunk('ZZZZ', Buffer.from([7]), 9))),
  '08-animation-declaration.webp': riff(header(0), animation, first),
  '09-malformed-container.webp': good.subarray(0, -1),
  '10-trailer.webp': join(good, trailing),
  '11-empty-metadata.webp': riff(header(0x04), code, chunk('XMP ', Buffer.alloc(0))),
  '12-duplicate-metadata.webp': riff(header(0x04), code, withXmp, withXmp),
  '13-payload-limit.webp': riff(header(0x04), code, chunk('XMP ', oversized)),
  '14-structure-limit.webp': riff(header(0x02), animation, ...many),
  '15-missing-animation.webp': riff(header(0x02), code),
  '16-metadata-beyond-boundary.webp': join(riff(code), withXmp),
};

const referenceRoot = process.env.FORGE_TEST_WEBP_INVENTORY_REFERENCE;
const reference = referenceRoot ? JSON.parse(await readFile(path.join(referenceRoot, 'expected.json'), 'utf8')).cases : [];
for (const row of reference) {
  fixtures[row.name] = await readFile(path.join(referenceRoot, row.name));
  assert.equal(sha(fixtures[row.name]), row.sha256, row.name);
}

const container = 'WebP container', layout = 'WebP image and frame layout', payloads = 'WebP embedded payloads';
const observation = (report, id, field) => report.structure.observations.find(row => row.file === id && row.property === field)?.value;
const status = (report, analyzer) => report.structure.coverage.find(row => row.analyzer === analyzer && row.file === 'root')?.status;
const has = (report, reason) => report.structure.diagnostics.some(row => row.reason === reason);
const frames = report => (report.structure.resources ?? []).filter(row => row.kind === 'WebP frame');
const item = (report, name) => report.structure.artifacts.find(row => row.name === name);
const managed = ['webp-metadata-1-1.icc', 'webp-metadata-2-1.bin', 'webp-metadata-3-1.xmp'];

process.env.FORGE_METADATA_EXIFTOOL = path.join(run, 'reader-not-installed.exe');
const core = new CoreClient(executable);
let app;
try {
  const request = async (kind, values = {}) => {
    const reply = await core.request({ kind, ...values });
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  await request('createIn', { parent: run, title });
  await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(project, name), bytes)));
  const initial = await request('view');
  const projectId = initial.space.projectId;
  let revision = initial.revision;
  const apply = async change => {
    revision = (await request('apply', { request: { change, baseRevision: revision, operationId: randomUUID() } })).revision;
  };
  const portal = async (kind, x) => {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: kind, position: { x, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: '{}',
    } } });
    return id;
  };
  const directory = await portal('directory', 0), targetId = await portal('metadata', 320), dataset = await portal('dataset', 640);
  const wire = (from, output, to, input) => apply({ kind: 'connect', id: randomUUID(), source: { nodeId: from, portId: output },
    target: { nodeId: to, portId: input } });
  await wire(directory, 'files', targetId, 'files');
  await wire(targetId, 'metadata', dataset, 'data');
  const { id: resultId } = await request('runMetadata', { request: { baseRevision: revision, operationId: randomUUID(), targetId } });
  const { files } = await request('metadataFiles', { targetId, resultId, offset: 0, limit: 100 });
  const select = name => {
    const file = files.find(row => row.asset.name === name);
    assert(file, name);
    return { targetId, resultId, versionId: file.asset.versionId };
  };
  const reports = {};
  for (const [name, bytes] of Object.entries(fixtures)) {
    const report = reports[name] = await request('metadataDeep', select(name));
    assert.equal(report.algorithm, 'forge.metadata.deep.v21');
    assert.equal(report.fileSha256, sha(bytes), name);
    assert.equal(status(report, 'WebP pixel decoding'), 'unsupported', name);
    const end = observation(report, 'root', 'Declared RIFF bytes') ?? bytes.length;
    assert((report.structure.resources ?? []).every(row => row.offset >= 12 && row.offset + row.bytes <= end), name);
  }

  const main = reports['01-animated.webp'];
  assert.equal(status(main, layout), 'complete', JSON.stringify(main.structure.diagnostics));
  assert.equal(status(main, payloads), 'complete');
  assert.deepEqual(observation(main, 'root', 'Canvas dimensions'), [4, 4]);
  assert.equal(observation(main, 'root', 'Animation duration in milliseconds'), 82);
  assert.equal(observation(main, 'root', 'Animation loop count'), 4);
  assert.deepEqual(observation(main, 'root', 'Animation background RGBA'), [3, 5, 7, 11]);
  const [frameOne, frameTwo] = frames(main);
  assert.equal(frames(main).length, 2);
  assert.equal(observation(main, frameOne.id, 'Frame start in milliseconds'), 0);
  assert.equal(observation(main, frameTwo.id, 'Frame start in milliseconds'), 17);
  assert.deepEqual(observation(main, frameTwo.id, 'Frame rectangle'), { x: 2, y: 2, size: [2, 2] });
  assert.equal(observation(main, frameOne.id, 'Frame blend'), 'Replace rectangle');
  assert.equal(observation(main, frameTwo.id, 'Frame disposal'), 'Clear frame to background');
  assert(main.structure.blocks.some(row => row.file === frameTwo.id && row.kind === 'ZZZZ'));
  for (const name of ['02-simple.webp', '03-extended.webp']) {
    assert.equal(status(reports[name], layout), 'complete', name);
    assert.equal(frames(reports[name]).length, 0, name);
  }

  for (const [name, analyzer, state, issue] of [
    ['04-bad-rectangle.webp', layout, 'malformed', 'webp_frame_invalid'],
    ['05-dimension-conflict.webp', layout, 'malformed', 'webp_frame_invalid'],
    ['06-extra-image.webp', layout, 'malformed', 'webp_frame_invalid'],
    ['07-nested-pad.webp', layout, 'malformed', 'webp_frame_invalid'],
    ['08-animation-declaration.webp', layout, 'malformed', 'webp_animation_invalid'],
    ['09-malformed-container.webp', container, 'malformed', 'webp_container_invalid'],
    ['10-trailer.webp', container, 'partial', 'webp_trailing_data'],
    ['11-empty-metadata.webp', payloads, 'partial', 'webp_metadata_invalid'],
    ['12-duplicate-metadata.webp', payloads, 'partial', 'webp_metadata_invalid'],
    ['14-structure-limit.webp', container, 'limit', 'structure_block_limit'],
    ['15-missing-animation.webp', layout, 'malformed', 'webp_animation_invalid'],
    ['16-metadata-beyond-boundary.webp', container, 'partial', 'webp_trailing_data'],
  ]) {
    const report = reports[name];
    assert.equal(status(report, analyzer), state, JSON.stringify({ name, issues: report.structure.diagnostics }));
    assert(has(report, issue), name);
  }
  assert.equal(frames(reports['04-bad-rectangle.webp']).length, 1);
  assert(!item(reports['04-bad-rectangle.webp'], 'webp-frame-2-vp8l.bin'));
  assert(!item(reports['11-empty-metadata.webp'], managed[2]));
  assert.equal(item(reports['12-duplicate-metadata.webp'], 'webp-metadata-3-2.xmp').sha256, sha(xmp));
  assert.equal(item(reports['13-payload-limit.webp'], managed[2]).reason, 'member_byte_limit');
  assert.equal(status(reports['10-trailer.webp'], layout), 'complete');
  assert(!reports['10-trailer.webp'].structure.blocks.some(row => row.kind === 'JUNK'));
  assert(!item(reports['16-metadata-beyond-boundary.webp'], managed[2]));
  const exactAssets = [...managed.map((name, index) => [name, [color, exif, xmp][index]]),
    ['webp-frame-1-vp8l.bin', largeCode], ['webp-frame-2-vp8l.bin', smallCode]];
  for (const [name, bytes] of exactAssets) {
    const artifact = item(main, name);
    assert.equal(artifact?.sha256, sha(bytes), name);
    const destination = path.join(run, name);
    await request('metadataExportArtifact', { ...select('01-animated.webp'), artifactId: artifact.id, destination });
    assert.deepEqual(await readFile(destination), bytes);
  }

  for (const row of reference) {
    const report = reports[row.name];
    if (row.referenceRejected) {
      assert(has(report, row.fileBytes < row.storedRiffBytes ? 'webp_container_invalid' : 'webp_frame_invalid'), row.name);
      continue;
    }
    assert.equal(status(report, layout), 'complete', JSON.stringify({ name: row.name, issues: report.structure.diagnostics }));
    assert.deepEqual(observation(report, 'root', 'Canvas dimensions'), row.size, row.name);
    if (row.frames > 1) {
      assert.equal(observation(report, 'root', 'Animation loop count'), row.loop, row.name);
      assert.deepEqual(frames(report).map(frame => observation(report, frame.id, 'Frame duration in milliseconds')), row.durations, row.name);
    }
    for (const [name, key] of managed.map((name, index) => [name, ['icc_profile', 'exif', 'xmp'][index]])) {
      if (row.metadata[key]) assert.equal(item(report, name)?.sha256, row.metadata[key], row.name + ' ' + key);
    }
  }

  const staged = path.join(run, 'private.json');
  const stored = { ...select('10-trailer.webp'), reportKind: 'deep' };
  await writeFile(staged, JSON.stringify(reports['10-trailer.webp']));
  await request('metadataReport', { ...stored, staged });
  const publicReport = await request('metadataPublicReport', stored);
  const data = await request('datasetWorkbook', { nodeId: dataset });
  assert(publicReport.structureIssues.includes('webp_trailing_data'));
  assert(data.workbook.sheets.flatMap(sheet => sheet.rows).some(row => row.cells[3]?.startsWith?.('webp_trailing_data')));
  for (const value of [publicReport, data]) {
    for (const secret of ['PRIVATE_WEBP_PAYLOAD_CANARY', managed[2], sha(xmp)]) assert(!JSON.stringify(value).includes(secret), secret);
  }

  for (const [name, bytes] of Object.entries(fixtures)) assert.deepEqual(await readFile(path.join(project, name)), bytes, name);
  const stale = '10-trailer.webp';
  const target = path.join(project, stale);
  const times = await stat(target);
  const changed = Buffer.from(fixtures[stale]);
  changed[changed.length - 1] ^= 1;
  await writeFile(target, changed);
  await utimes(target, times.atime, times.mtime);
  const blocked = path.join(run, 'blocked.xmp');
  const refused = await core.request({ kind: 'metadataExportArtifact', ...select(stale), artifactId: item(reports[stale], managed[2]).id,
    destination: blocked });
  assert.equal(refused.error?.code, 'SOURCE_CHANGED');
  await assert.rejects(readFile(blocked), { code: 'ENOENT' });
  await writeFile(path.join(run, 'core-observations.json'), JSON.stringify({ reports, publicReport }, null, 2));
  await core.close();

  app = await _electron.launch({
    executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    },
  });
  const page = await app.firstWindow();
  const win = await app.browserWindow(page);
  await win.evaluate(window => window.webContents.setBackgroundThrottling(false));
  await win.dispose();
  const uiExport = path.join(run, 'desktop-export.xmp');
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected.project] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: selected.uiExport });
  }, { project, uiExport });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);
  await expect.poll(async () => {
    const reply = await page.evaluate(input => window.forge.project.metadataStatus(input), { projectId, targetId });
    return reply.ok && reply.value.state === 'current' && reply.value.latest?.itemCount;
  }, { timeout: 65_000 }).toBe(files.length);
  await page.locator('.react-flow__node[data-id="' + targetId + '"]').dblclick();
  const fields = page.getByRole('region', { name: 'Selected file fields' });
  await page.getByRole('button', { name: '01-animated.webp', exact: true }).click();
  await fields.getByRole('button', { name: 'Structure', exact: true }).click();
  const tree = fields.getByRole('region', { name: 'Structure resources' });
  await tree.getByRole('button', { name: 'Frame 2', exact: true }).click({ timeout: 65_000 });
  const observations = fields.getByRole('table', { name: 'Structure observations' });
  await expect(observations.getByRole('row', { name: /Frame duration in milliseconds/ })).toContainText('65');
  await expect(observations.getByRole('row', { name: /Frame disposal/ })).toContainText('Clear frame to background');
  await fields.getByRole('button', { name: 'Embedded assets', exact: true }).click();
  await fields.getByRole('button', { name: managed[2], exact: true }).click();
  await fields.getByRole('button', { name: 'Export embedded asset', exact: true }).click();
  await expect(fields.getByText('Embedded asset exported.', { exact: true })).toBeVisible();
  assert.deepEqual(await readFile(uiExport), xmp);
  await page.getByRole('button', { name: '04-bad-rectangle.webp', exact: true }).click();
  await fields.getByRole('button', { name: 'Coverage', exact: true }).click();
  await expect(fields.getByText(/WebP container · Complete/)).toBeVisible({ timeout: 65_000 });
  await expect(fields.getByText(/WebP image and frame layout · Invalid or damaged/)).toBeVisible();

  const evidence = { outcome: 'PASS', run, installed: Boolean(slot), coreSha256: sha(await readFile(executable)),
    synthetic: Object.keys(fixtures).length - reference.length, reference: reference.length, exactPayloads: exactAssets.length,
    desktopExport: true, staleExportBlocked: true, privateDataExcluded: true };
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} catch (error) {
  if (app) {
    const page = await app.firstWindow();
    await writeFile(path.join(run, 'desktop-state.txt'), await page.locator('body').ariaSnapshot()).catch(() => {});
  }
  console.error('WebP evidence: ' + run);
  throw error;
} finally {
  core.close();
  await app?.close();
}
