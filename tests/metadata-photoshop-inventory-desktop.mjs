import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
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
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'inspector-photoshop-'));
const title = 'Photoshop resource inventory';
const project = path.join(run, title);
const analyzer = 'Photoshop resource inventory';
const protection = 'PRIVATE_PHOTOSHOP_PATH_CANARY';
const linkPath = 'https://localhost/' + protection;
const image = await readFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png'));
const xmp = Buffer.from('<x:xmpmeta xmlns:x="adobe:ns:meta/">PRIVATE_PHOTOSHOP_XMP</x:xmpmeta>');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const b8 = n => Buffer.from([n]);
const b16 = n => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const b32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const b64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const join = (...parts) => Buffer.concat(parts.map(part => Buffer.isBuffer(part) ? part : Buffer.from(part)));
const padding = (length, align) => Buffer.alloc((align - length % align) % align);
const pascal = (text, align = 1) => join(b8(text.length), text, padding(text.length + 1, align));
const unicode = text => join(b32(text.length), Buffer.from(text, 'utf16le').swap16());
const section = (content, length = b32, align = 1) => join(length(content.length), content, padding(content.length, align));
const classId = text => join(b32(text.length === 4 ? 0 : text.length), text);
const entry = (name, type, data) => join(classId(name), type, data);
const object = (...fields) => join(unicode(''), classId('null'), b32(fields.length), ...fields);
const descriptor = (...fields) => join(b32(16), object(...fields));
const tagged = (key, bytes, length = b32, align = 1) => join('8BIM', key, section(bytes, length, align));
const imageResource = (id, bytes) => join('8BIM', b16(id), pascal('', 2), section(bytes, b32, 2));

function layer(extra, { hidden = false, size = b32, channelBytes = 0 } = {}) {
  const channels = channelBytes ? join(b16(1), b16(0), size(channelBytes)) : b16(0);
  return join(b32(0), b32(0), b32(1), b32(1), channels, '8BIMnorm', [255, 0, hidden ? 2 : 0, 0],
    section(join(b32(0), b32(0), pascal(protection, 4), extra)));
}
function placed(id, old = false) {
  const props = descriptor(entry('warp', 'ObAr', join(b32(2), object(
    entry('xval', 'UnFl', join('#Pxl', b32(2), Buffer.alloc(16)))))),
  entry('Idnt', 'TEXT', unicode(id + '\0')));
  return old ? tagged('plLd', join('plcL', b32(3), pascal(id))) : tagged('SoLd', join('soLD', b32(5), props));
}
function link(kind, id, content, declared = content.length) {
  const data = join(kind, b32(4), pascal(id), unicode(protection + '.png'), 'PNG ', '8BIM', b64(declared), [0], content);
  return section(data, b64, 4);
}
function fixture({ large = false, group = false, duplicate = false, noLink = false, badLink = false,
  overflow = false, exceed = false, alternate = false, badChannels = false, undecodable = false } = {}) {
  const size = large ? b64 : b32;
  const header = join('8BPS', b16(large ? 2 : 1), Buffer.alloc(6), b16(3), b32(1), b32(1), b16(alternate ? 32 : 8), b16(3));
  const resource = exceed
    ? join(...Array.from({ length: 132 }, () => imageResource(1057, b8(1))))
    : imageResource(1060, xmp);
  const state = { size };
  const records = group
    ? [layer(tagged('lsct', b32(3)), state), layer(placed('fixture-embed'), state),
      layer(placed('fixture-ext', true), state), layer(tagged('lsct', b32(1)), { ...state, hidden: true })]
    : [layer(placed('fixture-embed'), badChannels ? { ...state, channelBytes: 128 } : state)];
  const layerInfo = join(b16(records.length), ...records);
  const assets = overflow ? Buffer.alloc(4 * 1024 * 1024 + 1, 65) : image;
  const embedded = link('liFD', 'fixture-embed', assets, badLink ? assets.length + 16 : assets.length);
  const linked = noLink ? Buffer.alloc(0) : tagged(large ? 'lnk2' : 'lnkD',
    duplicate ? join(embedded, embedded) : embedded, size, 4);
  const external = group ? tagged('lnkE', link('liFE', 'fixture-ext',
    join(descriptor(entry('fullPath', 'TEXT', unicode(linkPath))), Buffer.alloc(24)), 0), size, 4) : Buffer.alloc(0);
  const alternateLayers = alternate ? tagged('Lr32', layerInfo, size, 4) : Buffer.alloc(0);
  const combined = join(alternate ? size(0) : section(layerInfo, size), b32(0), alternateLayers, linked, external);
  return join(header, b32(0), section(resource), section(combined, size), b16(undecodable ? 4 : 0), [0, 0, 0]);
}

const fixtures = {
  '01-groups.psd': fixture({ group: true }),
  '02-groups.psb': fixture({ large: true, group: true }),
  '03-alternate.psb': fixture({ large: true, alternate: true }),
  '04-bad-link.psd': fixture({ badLink: true }),
  '05-missing-link.psd': fixture({ noLink: true }),
  '06-duplicate.psb': fixture({ large: true, duplicate: true }),
  '07-budget.psd': fixture({ exceed: true }),
  '08-bad-channel.psb': fixture({ large: true, badChannels: true }),
  '09-large-object.psb': fixture({ large: true, overflow: true }),
  '10-unsupported-composite.psd': fixture({ undecodable: true }),
  '11-short.psd': Buffer.from('8BPS'),
};
const reference = process.env.FORGE_TEST_PHOTOSHOP_INVENTORY_REFERENCE;
const originals = process.env.FORGE_TEST_PHOTOSHOP_REFERENCE;
const real = reference ? JSON.parse(await readFile(reference, 'utf8')) : [];
for (const item of real) {
  fixtures[item.file] = await readFile(path.join(originals, item.file));
  assert.equal(sha(fixtures[item.file]), item.sha256, item.file);
}

process.env.FORGE_METADATA_EXIFTOOL = path.join(run, 'reader-not-installed.exe');
const core = new CoreClient(executable);
let app;
const nodes = (report, kind) => (report.structure.resources ?? []).filter(node => node.kind === kind && node.id.startsWith('root:'));
const edge = (report, source, kind = 'references') => report.structure.relationships.find(row => row.from === source.id && row.kind === kind);
const issues = report => report.structure.diagnostics.map(row => row.reason).filter(Boolean);
const status = report => report.structure.coverage.find(row => row.file === 'root' && row.analyzer === analyzer)?.status;

try {
  const request = async (kind, args = {}) => {
    const reply = await core.request({ kind, ...args });
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  await request('createIn', { parent: run, title });
  await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(project, name), bytes)));
  const initial = await request('view'), projectId = initial.space.projectId;
  let revision = initial.revision;
  async function apply(change) {
    revision = (await request('apply', { request: { change, baseRevision: revision, operationId: randomUUID() } })).revision;
  }
  async function portal(kind, x) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: kind, position: { x, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: '{}',
    } } });
    return id;
  }
  const directory = await portal('directory', 0), targetId = await portal('metadata', 320);
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' }, target: { nodeId: targetId, portId: 'files' } });
  const result = await request('runMetadata', { request: { baseRevision: revision, operationId: randomUUID(), targetId } });
  const { files } = await request('metadataFiles', { targetId, resultId: result.id, offset: 0, limit: 100 });
  const selection = (name, resultId = result.id) => {
    const file = files.find(row => row.asset.name === name);
    assert(file, name);
    return { targetId, resultId, versionId: file.asset.versionId };
  };
  const reports = {};
  for (const [name, bytes] of Object.entries(fixtures)) {
    const report = reports[name] = await request('metadataDeep', selection(name));
    assert.equal(report.algorithm, 'forge.metadata.deep.v18');
    assert.equal(report.fileSha256, sha(bytes), name);
    for (const node of (report.structure.resources ?? []).filter(row => row.id.startsWith('root:'))) {
      assert(node.offset >= 0 && node.bytes >= 0 && node.offset + node.bytes <= bytes.length, JSON.stringify(node));
    }
    assert(!JSON.stringify(report.structure).includes(protection), name);
  }
  for (const name of ['01-groups.psd', '02-groups.psb']) {
    const report = reports[name], [group] = nodes(report, 'layerGroup');
    const [embedded] = nodes(report, 'embeddedSmartObject'), [external] = nodes(report, 'externalSmartObject');
    assert.equal(status(report), 'partial');
    assert(issues(report).includes('external_resource_reference_detected'));
    assert.equal(nodes(report, 'smartObjectLayer').length, 2);
    assert.deepEqual(nodes(report, 'smartObjectLayer').map(node => node.visible), [false, false]);
    for (const node of nodes(report, 'smartObjectLayer')) {
      assert(report.structure.relationships.some(row => row.from === group.id && row.to === node.id && row.kind === 'contains'));
    }
    assert.deepEqual(nodes(report, 'smartObjectLayer').map(node => edge(report, node)?.to).sort(),
      [embedded.id, external.id].sort());
    const asset = report.structure.artifacts.find(value => value.id === edge(report, embedded)?.to);
    assert.equal(asset?.sha256, sha(image));
    assert(!edge(report, external));
    assert.equal(report.structure.observations.find(row => row.file === external.id && row.property === 'Locator class')?.value, 'web');
    const destination = path.join(run, name + '.embedded.png');
    await request('metadataExportArtifact', { ...selection(name), artifactId: asset.id, destination });
    assert.deepEqual(await readFile(destination), image);
    const refused = await core.request({ kind: 'metadataExportArtifact', ...selection(name), artifactId: external.id,
      destination: path.join(run, 'external-export.bin') });
    assert.equal(refused.ok, false);
    await assert.rejects(readFile(path.join(run, 'external-export.bin')), { code: 'ENOENT' });
  }
  const alternate = reports['03-alternate.psb'];
  assert.equal(status(alternate), 'complete');
  assert.equal(nodes(alternate, 'layerInfo')[0]?.name, '32-bit layer information');
  for (const [name, expected] of Object.entries({
    '04-bad-link.psd': 'photoshop_linked_object_invalid', '05-missing-link.psd': 'photoshop_link_unresolved',
    '06-duplicate.psb': 'photoshop_link_unresolved', '07-budget.psd': 'structure_block_limit',
    '08-bad-channel.psb': 'photoshop_layer_invalid', '09-large-object.psb': 'member_byte_limit',
    '10-unsupported-composite.psd': 'photoshop_section_invalid', '11-short.psd': 'photoshop_header_invalid',
  })) {
    assert(issues(reports[name]).includes(expected), JSON.stringify({ name, found: issues(reports[name]) }));
  }
  const oversized = reports['09-large-object.psb'].structure.artifacts.find(row => row.reason === 'member_byte_limit');
  assert(oversized && oversized.sha256 === null);
  assert.equal((await core.request({ kind: 'metadataExportArtifact', ...selection('09-large-object.psb'), artifactId: oversized.id,
    destination: path.join(run, 'oversized.bin') })).ok, false);

  for (const item of real) {
    const report = reports[item.file], layers = ['layer', 'layerGroup', 'smartObjectLayer'].flatMap(kind => nodes(report, kind));
    assert.equal(layers.length, item.layers, item.file);
    assert.equal(layers.filter(layer => layer.visible === false).length, item.hidden, item.file);
    assert.equal(nodes(report, 'layerGroup').length, item.groups, item.file);
    assert.equal(nodes(report, 'smartObjectLayer').length, item.objects.length, item.file);
    const targets = nodes(report, 'smartObjectLayer').map(node => edge(report, node)?.to);
    assert(targets.every(Boolean), JSON.stringify({ file: item.file, issues: issues(report), targets }));
    const parsed = [];
    for (const target of targets) {
      const node = report.structure.resources.find(row => row.id === target);
      if (node.kind === 'externalSmartObject') {
        parsed.push(['external', null]);
        assert(!edge(report, node));
      } else {
        const artifact = report.structure.artifacts.find(row => row.id === edge(report, node)?.to);
        assert(artifact?.sha256, item.file);
        parsed.push(['data', artifact.sha256]);
      }
    }
    assert.deepEqual(parsed.sort(), item.objects.map(obj => [obj.kind, obj.sha256]).sort(), item.file);
  }

  const canonicalName = '01-groups.psd';
  const report = reports[canonicalName];
  const stored = { ...selection(canonicalName), reportKind: 'deep' };
  const staged = path.join(run, 'private-report.json');
  await writeFile(staged, JSON.stringify(report));
  await request('metadataReport', { ...stored, staged });
  const publicReport = await request('metadataPublicReport', stored);
  assert(publicReport.structureIssues.includes('external_resource_reference_detected'));
  for (const token of [protection, 'PRIVATE_PHOTOSHOP_XMP', 'metadata.xmp', 'smart-object-', sha(image)]) {
    assert(!JSON.stringify(publicReport).includes(token), token);
  }
  for (const [name, bytes] of Object.entries(fixtures)) {
    assert.deepEqual(await readFile(path.join(project, name)), bytes, name);
  }
  await writeFile(path.join(run, 'core-observations.json'), JSON.stringify({ publicReport, reports }, null, 2));
  core.close();

  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron,
    args: slot ? [] : [root], env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    } });
  const page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(browserWindow => browserWindow.webContents.setBackgroundThrottling(false));
  await window.dispose();
  await app.evaluate(({ dialog }, project) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] });
  }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);
  await expect.poll(async () => {
    const result = await page.evaluate(({ projectId, targetId, versionId }) => window.forge.project.metadataStatus({ projectId, targetId, versionId }),
      { projectId, ...selection(canonicalName) });
    return result.ok && result.value.state === 'current' && result.value.latest?.itemCount;
  }, { timeout: 45_000 }).toBe(files.length);
  await page.locator('.react-flow__node[data-id="' + targetId + '"]').dblclick();
  await expect(page.getByRole('navigation', { name: 'Metadata files' })).toBeVisible();
  await page.getByRole('button', { name: canonicalName, exact: true }).click();
  const inspector = page.getByRole('region', { name: 'Selected file fields' });
  await inspector.getByRole('button', { name: 'Structure', exact: true }).click();
  const tree = inspector.getByRole('region', { name: 'Structure resources' });
  await expect(tree.getByRole('button', { name: 'Layer group 4' })).toBeVisible({ timeout: 60_000 });
  await tree.getByRole('button', { name: 'Smart-object layer 3' }).click();
  await inspector.getByRole('list', { name: 'Resource references' }).getByRole('button', { name: 'External smart-object reference' }).click();
  await expect(inspector.getByRole('table', { name: 'Structure observations' })).toContainText('web');
  await expect(inspector).not.toContainText(protection);
  await inspector.getByRole('button', { name: 'Coverage', exact: true }).click();
  await expect(inspector.getByText(/An external Photoshop resource is referenced/)).toBeVisible();
  const evidence = { outcome: 'PASS', run, installed: Boolean(slot), coreSha256: sha(await readFile(executable)),
    synthetic: Object.keys(fixtures).length - real.length, real: real.length, originalBytesPreserved: true,
    externalLocatorPrivate: true, desktopResourceGraph: true, exactEmbeddedExtraction: true };
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} catch (error) {
  if (app) {
    const page = await app.firstWindow();
    await writeFile(path.join(run, 'desktop-state.txt'), await page.locator('body').ariaSnapshot()).catch(() => {});
  }
  throw error;
} finally {
  core.close();
  await app?.close();
}
