import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { bundledExifTool } from '../apps/desktop/bundled-metadata.mjs';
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
const run = await mkdtemp(path.join(qualification, 'inspector-heif-'));
const title = 'HEIF item inventory';
const project = path.join(run, title);
const analyzer = 'HEIF item inventory';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const pathCanary = 'PRIVATE_HEIF_LOCATION';
const privateUrl = 'https://localhost/' + pathCanary;
const xmpCanary = 'PRIVATE_HEIF_XMP';
const xmp = Buffer.from('<x:xmpmeta xmlns:x="adobe:ns:meta/">' + xmpCanary + '</x:xmpmeta>');
const heifExif = Buffer.from('0000000049492a0008000000000000000000', 'hex');
const join = (...parts) => Buffer.concat(parts.map(part => Buffer.isBuffer(part) ? part : Buffer.from(part)));
const u8 = value => Buffer.from([value]);
const u16 = value => { const data = Buffer.alloc(2); data.writeUInt16BE(value); return data; };
const u32 = value => { const data = Buffer.alloc(4); data.writeUInt32BE(value); return data; };
const box = (kind, ...parts) => {
  const payload = join(...parts);
  return join(u32(payload.length + 8), kind, payload);
};
const full = (kind, version, flags, ...parts) => box(kind, u32((version << 24) | flags), ...parts);
const primaryId = 70001;
const tileIds = [70003, 70002, 70005, 70004];
const alphaId = 70006, depthId = 70007, thumbnailId = 70008, gainId = 70009, toneId = 70010;
const xmpId = 70011, exifId = 70012;
const picture = Buffer.from([0x12, 0, 0x32, 3, 7]);
const dimension = (width, height) => full('ispe', 0, 0, u32(width), u32(height));
const aux = type => full('auxC', 0, 0, type, [0]);

function fixture({ absolute = false, wide = true, invalidRef = false, duplicate = false, cycle = false, badRange = false,
  badProperty = false, external = false, protectedItem = false, construction = false, extraItems = 0,
  large = false, badGrid = false } = {}) {
  const n = id => wide ? u32(id) : u16(id - 69999);
  const definitions = [
    { id: primaryId, type: 'grid', payload: join([0, 0, 1, badGrid ? 2 : 1], u16(12), u16(14)), props: [0x8001] },
    ...tileIds.map(id => ({ id, type: 'av01', payload: picture, hidden: true, props: [0x8002, 3] })),
    { id: alphaId, type: 'av01', payload: picture, hidden: true, props: [0x8004, 2] },
    { id: depthId, type: 'av01', payload: picture, hidden: true, props: [0x8005, 2] },
    { id: thumbnailId, type: 'av01', payload: picture, hidden: true, props: [2] },
    { id: gainId, type: 'av01', payload: large ? Buffer.alloc(4 * 1024 * 1024 + 1, 91) : picture, hidden: true, props: [2] },
    { id: toneId, type: 'tmap', payload: Buffer.from([0, 1, 2]), props: [1] },
    { id: xmpId, type: 'mime', payload: xmp, extra: 'application/rdf+xml\0\0' },
    { id: exifId, type: 'Exif', payload: heifExif },
    ...Array.from({ length: extraItems }, (_, index) => ({ id: 70100 + index, type: 'av01', payload: picture })),
  ];
  const declarations = definitions.map(({ id, type, extra, hidden }) =>
    full('infe', wide ? 3 : 2, Number(Boolean(hidden)), n(id), u16(id === alphaId && protectedItem ? 1 : 0),
      type, pathCanary, [0], extra ?? Buffer.alloc(0)));
  const associations = definitions.filter(item => item.props).map(({ id, props }) =>
    join(n(id), u8(props.length), ...props.map(value => wide
      ? u16(badProperty && id === alphaId ? 0x807f : value)
      : u8(value & 0x7f | (value & 0x8000 ? 0x80 : 0)))));
  const edge = (kind, from, ...to) => box(kind, n(from), u16(to.length), ...to.map(n));
  const edges = [
    edge('dimg', primaryId, ...(invalidRef ? [...tileIds.slice(0, 3), 70121] : tileIds)),
    edge('auxl', alphaId, primaryId), edge('auxl', depthId, primaryId), edge('thmb', thumbnailId, primaryId),
    edge('dimg', toneId, primaryId, gainId), edge('cdsc', xmpId, primaryId), edge('cdsc', exifId, primaryId),
  ];
  if (cycle) edges.push(edge('dimg', tileIds[0], primaryId));
  if (duplicate) edges.push(edge('auxl', alphaId, primaryId));
  const ftyp = box('ftyp', absolute ? 'mif1' : 'avif', u32(0), 'mif1avif');
  const chunks = definitions.flatMap(({ id, payload }) => id === xmpId
    ? [payload.subarray(0, 8), Buffer.from('gap'), payload.subarray(8)] : [payload]);
  const imageBytes = join(...chunks);
  const metadata = origin => {
    let offset = 0;
    const locations = definitions.map(({ id, payload }) => {
      const start = offset;
      offset += payload.length + (id === xmpId ? 3 : 0);
      const extents = id === xmpId ? [[start, 8], [start + 11, payload.length - 8]] : [[start, payload.length]];
      const startOfItem = badRange && id === alphaId ? origin + imageBytes.length : origin;
      return join(n(id), u16(construction && id === alphaId ? 2 : absolute ? 0 : 1),
        u16(external && id === alphaId ? 1 : 0), u16(extents.length),
        ...extents.map(([offset, length]) => join(u32(startOfItem + offset), u32(length))));
    });
    return full('meta', 0, 0, full('hdlr', 0, 0, u32(0), 'pict', Buffer.alloc(12), [0]),
      full('pitm', wide ? 1 : 0, 0, n(primaryId)),
      full('iinf', wide ? 1 : 0, 0, wide ? u32(declarations.length) : u16(declarations.length), ...declarations),
      full('iref', wide ? 1 : 0, 0, ...edges),
      full('iloc', wide ? 2 : 1, 0, [0x44, 0], wide ? u32(locations.length) : u16(locations.length), ...locations),
      box('iprp', box('ipco', dimension(12, 14), dimension(6, 7), full('pixi', 0, 0, [3, 8, 8, 8]),
        aux('urn:mpeg:mpegB:cicp:systems:auxiliary:alpha'), aux('urn:mpeg:mpegB:cicp:systems:auxiliary:depth')),
      full('ipma', wide ? 1 : 0, wide ? 1 : 0, u32(associations.length), ...associations)),
      box('grpl', full('altr', 0, 0, u32(9000), u32(2), u32(wide ? primaryId : primaryId - 69999), u32(wide ? toneId : toneId - 69999))),
      external ? box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 0, privateUrl, [0]))) : Buffer.alloc(0),
      absolute ? Buffer.alloc(0) : box('idat', imageBytes));
  };
  const meta = metadata(0);
  return absolute ? join(ftyp, metadata(ftyp.length + meta.length + 8), box('mdat', imageBytes)) : join(ftyp, meta);
}

const fixtures = {
  '01-items.avif': fixture(),
  '02-classic.heif': fixture({ absolute: true, wide: false }),
  '03-external.avif': fixture({ external: true }),
  '04-dangling.avif': fixture({ invalidRef: true }),
  '05-cycle.avif': fixture({ cycle: true }),
  '06-duplicate.avif': fixture({ duplicate: true }),
  '07-bad-range.avif': fixture({ badRange: true, absolute: true }),
  '08-bad-property.avif': fixture({ badProperty: true }),
  '09-protected.avif': fixture({ protectedItem: true }),
  '10-item-construction.avif': fixture({ construction: true }),
  '11-item-limit.avif': fixture({ extraItems: 85 }),
  '12-byte-limit.avif': fixture({ large: true }),
  '13-bad-grid.avif': fixture({ badGrid: true }),
};
const corpus = process.env.FORGE_TEST_HEIF_INVENTORY_REFERENCE;
const reference = corpus ? JSON.parse(await readFile(path.join(corpus, 'expected.json'), 'utf8')) : [];
for (const item of reference) {
  fixtures[item.name] = await readFile(path.join(corpus, item.name));
  assert.equal(sha(fixtures[item.name]), item.sha256, item.name);
}

process.env.FORGE_METADATA_EXIFTOOL = path.join(run, 'reader-not-installed.exe');
const core = new CoreClient(executable);
let app, readerCore;
const byItem = (report, id) => report.structure.resources.find(node => node.kind === 'heifItem' &&
  report.structure.observations.some(row => row.file === node.id && row.property === 'Item ID' && row.value === id));
const nodeId = (report, node) => report.structure.observations.find(row => row.file === node && row.property === 'Item ID')?.value;
const links = (report, role) => report.structure.relationships.filter(link => link.role === role)
  .map(({ from, to }) => [nodeId(report, from), nodeId(report, to)]);
const hasIssue = (report, reason) => report.structure.diagnostics.some(value => value.reason === reason);
const coverage = report => report.structure.coverage.find(value => value.file === 'root' && value.analyzer === analyzer)?.status;

try {
  const request = async (kind, args = {}) => {
    const reply = await core.request({ kind, ...args });
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  await request('createIn', { parent: run, title });
  await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(project, name), bytes)));
  const initial = await request('view');
  const projectId = initial.space.projectId;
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
  const directory = await portal('directory', 0), targetId = await portal('metadata', 320), dataset = await portal('dataset', 640);
  const wire = (from, out, to, input) => apply({ kind: 'connect', id: randomUUID(), source: { nodeId: from, portId: out }, target: { nodeId: to, portId: input } });
  await wire(directory, 'files', targetId, 'files');
  await wire(targetId, 'metadata', dataset, 'data');
  const result = await request('runMetadata', { request: { baseRevision: revision, operationId: randomUUID(), targetId } });
  const { files } = await request('metadataFiles', { targetId, resultId: result.id, offset: 0, limit: 100 });
  const select = (name, resultId = result.id) => {
    const entry = files.find(file => file.asset.name === name);
    assert(entry, name);
    return { targetId, resultId, versionId: entry.asset.versionId };
  };
  const reports = {};
  for (const [name, bytes] of Object.entries(fixtures)) {
    const report = reports[name] = await request('metadataDeep', select(name));
    assert.equal(report.algorithm, 'forge.metadata.deep.v20');
    assert.equal(report.fileSha256, sha(bytes), name);
    assert(!JSON.stringify(report.structure).includes(pathCanary), name);
    for (const node of (report.structure.resources ?? []).filter(row => row.id.startsWith('root:'))) {
      assert(node.offset >= 0 && node.bytes > 0 && node.offset + node.bytes <= bytes.length, name);
    }
  }
  for (const [name, transform] of [['01-items.avif', id => id], ['02-classic.heif', id => id - 69999]]) {
    const report = reports[name];
    assert.equal(coverage(report), 'complete', JSON.stringify(report.structure.diagnostics));
    assert.deepEqual(links(report, 'Grid tile'), tileIds.map(id => [transform(primaryId), transform(id)]));
    for (const [role, from, to] of [['Alpha channel', alphaId, primaryId], ['Depth map', depthId, primaryId],
      ['Thumbnail', thumbnailId, primaryId], ['Gain map', toneId, gainId], ['Base image', toneId, primaryId]]) {
      assert.deepEqual(links(report, role), [[transform(from), transform(to)]], role);
    }
    assert.equal(byItem(report, transform(alphaId)).visible, false);
    assert.equal(links(report, 'Alternate representation').length, 2);
    for (const [id, ext, bytes] of [[xmpId, 'xmp', xmp], [exifId, 'bin', heifExif], [alphaId, 'bin', picture]]) {
      const filename = 'item-' + transform(id) + '.' + ext;
      const asset = report.structure.artifacts.find(row => row.name === filename);
      assert.equal(asset?.sha256, sha(bytes), filename);
      const destination = path.join(run, name + '-' + filename);
      await request('metadataExportArtifact', { ...select(name), artifactId: asset.id, destination });
      assert.deepEqual(await readFile(destination), bytes);
    }
  }
  for (const [name, reason] of Object.entries({
    '03-external.avif': 'heif_external_resource', '04-dangling.avif': 'heif_item_references_invalid',
    '05-cycle.avif': 'heif_derivation_cycle', '06-duplicate.avif': 'heif_item_references_invalid',
    '07-bad-range.avif': 'heif_item_location_invalid', '08-bad-property.avif': 'heif_item_properties_invalid',
    '09-protected.avif': 'heif_item_protected', '10-item-construction.avif': 'heif_item_construction_unsupported',
    '11-item-limit.avif': 'heif_inventory_limit', '12-byte-limit.avif': 'member_byte_limit',
    '13-bad-grid.avif': 'heif_item_references_invalid',
  })) {
    assert(hasIssue(reports[name], reason), JSON.stringify({ name, reasons: reports[name].structure.diagnostics }));
  }
  for (const name of ['03-external.avif','07-bad-range.avif','09-protected.avif','10-item-construction.avif']) {
    assert(!reports[name].structure.artifacts.some(artifact => artifact.name === 'item-' + alphaId + '.bin'), name);
    assert(reports[name].structure.artifacts.some(artifact => artifact.name === 'item-' + xmpId + '.xmp'), name);
  }
  assert.equal(links(reports['05-cycle.avif'], 'Grid tile').length, 0);
  const oversized = reports['12-byte-limit.avif'].structure.artifacts.find(row => row.reason === 'member_byte_limit');
  assert(oversized && oversized.sha256 === null);
  const blocked = path.join(run, 'blocked.bin');
  assert.equal((await core.request({ kind: 'metadataExportArtifact', ...select('12-byte-limit.avif'), artifactId: oversized.id, destination: blocked })).ok, false);
  await assert.rejects(readFile(blocked), { code: 'ENOENT' });

  for (const { name, expected, status, itemDigests } of reference) {
    const report = reports[name];
    assert.equal(coverage(report), status, JSON.stringify({ name, issues: report.structure.diagnostics }));
    for (const [role, edges] of Object.entries(expected)) {
      assert.deepEqual(links(report, role), edges, name + ' · ' + role);
    }
    for (const [id, digest] of Object.entries(itemDigests)) {
      const asset = report.structure.artifacts.find(row => row.name === 'item-' + id + '.bin' || row.name === 'item-' + id + '.xmp');
      assert.equal(asset?.sha256, digest, name + ' · item ' + id);
    }
    if (name === 'colors-animated-8bpc-alpha-exif-xmp.avif') {
      assert(report.structure.coverage.some(row => row.analyzer === 'HEIF sequence samples' && row.status === 'unsupported'));
    }
  }
  const external = '03-external.avif';
  const staged = path.join(run, 'private-report.json');
  await writeFile(staged, JSON.stringify(reports[external]));
  const stored = { ...select(external), reportKind: 'deep' };
  await request('metadataReport', { ...stored, staged });
  const publicReport = await request('metadataPublicReport', stored);
  const data = await request('datasetWorkbook', { nodeId: dataset });
  assert(publicReport.structureIssues.includes('heif_external_resource'));
  assert(data.workbook.sheets.flatMap(sheet => sheet.rows).some(row => row.cells[3]?.startsWith?.('heif_external_resource')));
  for (const output of [publicReport, data]) for (const secret of [pathCanary, xmpCanary, sha(xmp), 'item-' + xmpId + '.xmp']) {
    assert(!JSON.stringify(output).includes(secret), secret);
  }
  for (const [name, bytes] of Object.entries(fixtures)) assert.deepEqual(await readFile(path.join(project, name)), bytes, name);
  await writeFile(path.join(run, 'core-observations.json'), JSON.stringify({ publicReport, reports }, null, 2));
  await core.close();

  const exifTool = slot
    ? await bundledExifTool(path.join(slot, 'resources'), path.join(run, 'Qualified reader'))
    : process.env.FORGE_TEST_HEIF_EXIFTOOL;
  if (slot) assert(exifTool, 'The installed Metadata Runtime must provide ExifTool');
  if (exifTool) {
    process.env.FORGE_METADATA_EXIFTOOL = exifTool;
    readerCore = new CoreClient(executable);
    const call = async (kind, args = {}) => {
      const reply = await readerCore.request({ kind, ...args });
      assert(reply.ok, JSON.stringify(reply.error));
      return reply.value;
    };
    await call('open', { directory: project });
    const deep = await call('metadataDeep', select(external));
    const quickTime = deep.extractors.find(row => row.tool === 'ExifTool' && row.status === 'complete');
    assert(quickTime?.protectedPathTags?.includes('QuickTime:URL'));
    assert.equal(quickTime.tags['QuickTime:URL'], 'Private URL present');
    assert(!JSON.stringify(deep).includes(pathCanary));
    await writeFile(staged, JSON.stringify(deep));
    await call('metadataReport', { ...stored, staged });
    for (const output of [await call('metadataPublicReport', stored), await call('datasetWorkbook', { nodeId: dataset })]) {
      assert(!JSON.stringify(output).includes(pathCanary));
    }
    const reveal = { ...select(external), reader: 'ExifTool', key: 'QuickTime:URL', fileSha256: deep.fileSha256 };
    assert.equal(await call('metadataProtectedTag', reveal), privateUrl);
    const stale = await readerCore.request({ kind: 'metadataProtectedTag', ...reveal, fileSha256: '0'.repeat(64) });
    assert.equal(stale.error?.code, 'SOURCE_CHANGED');
    await readerCore.close();
  }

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
  await app.evaluate(({ dialog }, project) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] });
  }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);
  await expect.poll(async () => {
    const result = await page.evaluate(input => window.forge.project.metadataStatus(input), { projectId, targetId });
    return result.ok && result.value.state === 'current' && result.value.latest?.itemCount;
  }, { timeout: 45_000 }).toBe(files.length);
  await page.locator('.react-flow__node[data-id="' + targetId + '"]').dblclick();
  const fields = page.getByRole('region', { name: 'Selected file fields' });
  await page.getByRole('button', { name: '01-items.avif', exact: true }).click();
  await fields.getByRole('button', { name: 'Structure', exact: true }).click();
  const tree = fields.getByRole('region', { name: 'Structure resources' });
  await tree.getByRole('button', { name: 'Primary image (70001)' }).click({ timeout: 60_000 });
  const edges = fields.getByRole('list', { name: 'Resource references' });
  await expect(edges.getByText('Grid tile ·').first()).toBeVisible();
  await edges.getByRole('button', { name: 'Alpha channel (70006)' }).click();
  await expect(fields.getByRole('table', { name: 'Structure observations' })).toContainText('Declared auxiliary role');
  await expect(fields).not.toContainText(pathCanary);
  if (exifTool) {
    await page.getByRole('button', { name: external, exact: true }).click();
    await fields.getByRole('button', { name: 'Raw tags', exact: true }).click();
    const raw = fields.getByRole('region', { name: 'Raw metadata' });
    const reveal = raw.getByRole('button', { name: 'Reveal private URL for QuickTime:URL', exact: true });
    await expect(reveal).toBeVisible({ timeout: 65_000 });
    await expect(raw).not.toContainText(privateUrl);
    await reveal.click();
    await expect(raw.getByText(privateUrl, { exact: true })).toBeVisible();
    await raw.getByRole('button', { name: 'Hide private URL for QuickTime:URL', exact: true }).click();
    await expect(raw).not.toContainText(privateUrl);
  }
  const summary = { outcome: 'PASS', run, installed: Boolean(slot), coreSha256: sha(await readFile(executable)),
    synthetic: Object.keys(fixtures).length - reference.length, reference: reference.length, exactEmbeddedExtraction: true,
    privateDataExcluded: true, sourcesPreserved: true, desktopRoleLinks: true,
    protectedExternalUrlCheckedWithExifTool: Boolean(exifTool) };
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary));
} catch (error) {
  if (app) {
    const page = await app.firstWindow();
    await writeFile(path.join(run, 'desktop-state.txt'), await page.locator('body').ariaSnapshot()).catch(() => {});
  }
  throw error;
} finally {
  core.close();
  readerCore?.close();
  await app?.close();
}
