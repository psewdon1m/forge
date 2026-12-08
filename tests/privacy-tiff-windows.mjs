import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { unzipSync, zipSync } from 'fflate';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';
import { encodeRasterPng, readRasterSequence } from '../apps/desktop/privacy-raster-sequence.mjs';
import { chromeCommand } from './chrome-command.mjs';
import { tiffFixture } from './privacy-tiff-fixture.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe')
  : process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-tiff-'));
const core = new CoreClient(executable);
const title = 'TIFF qualification';
const project = path.join(run, title);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const rasterSaver = folder => ({ folder, requireVerification: true, policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' });
const rgb = { width: 2, height: 1, channels: 3, samples: [0, 257, 65535, 128, 129, 32768] };
const gray = { width: 2, height: 3, channels: 1, photometric: 0, orientation: 6,
  samples: [65535, 0, 32768, 16384, 32896, 8192] };
const straight = { width: 2, height: 1, channels: 4, planar: true, alpha: 2,
  samples: [63600, 25600, 32100, 0, 1000, 30000, 65535, 32768] };
const associated = { width: 2, height: 1, channels: 2, alpha: 1, samples: [0, 0, 16384, 32768] };
const page = (width, height, values) => ({ width, height, pixels: Buffer.from(values) });
const monochrome = [127, 127, 0, 223, 191, 255].flatMap(value => [value, value, value]);
const fixtures = [
  { name: '01-rgb.tif', input: tiffFixture([rgb]).bytes, pages: [page(2, 1, [0, 1, 255, 0, 1, 128])] },
  { name: '02-pages.tiff', input: tiffFixture([gray, straight], { big: true, little: false }).bytes,
    pages: [page(3, 2, monochrome), page(2, 1, [255, 255, 255, 129, 186, 255])] },
  { name: '03-gray-alpha.tiff', input: tiffFixture([associated], { big: true }).bytes,
    pages: [page(2, 1, [255, 255, 255, 191, 191, 191])] },
];
const names = ['file-0001.png', 'file-0002.pdf', 'file-0003.png'];
let revision;
let app;

function worker(args, input) {
  const result = spawnSync(nativeToolPath(executable), args, { input, timeout: 20_000, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}
function checkArtifact(bytes, pages) {
  assert(!bytes.includes('HOST-TIFF-CANARY'));
  const proof = pages.map(({ width, height, pixels }) => ({ width, height, widthMpt: width * 750,
    heightMpt: height * 750, pixelSha256: sha(pixels) }));
  let result;
  if (proof.length === 1) {
    const [{ width, height, pixelSha256 }] = proof;
    result = JSON.parse(worker(['--verify-privacy-png', String(width), String(height), pixelSha256], bytes));
  } else {
    const plan = Buffer.from(JSON.stringify(proof));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(plan.length);
    result = JSON.parse(worker(['--verify-privacy-pdf'], Buffer.concat([length, plan, bytes])));
    assert.deepEqual(result.pages, proof);
  }
  assert.equal(result.sha256, sha(bytes));
}
async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } })).revision;
}
async function portal(kind, label, x, y, payload = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x, y }, content: {
    kind: 'portal', typeId: `forge.${kind}`, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
async function connect(source, portId, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: source, portId }, target: { nodeId: target, portId: input } });
}
async function producer(input, kind, label, directory, y, config, saverConfig = rasterSaver(directory)) {
  const node = await portal(kind, label, 320, y, { config });
  const saver = await portal('saver', `${label} Saver`, 650, y, { config: saverConfig });
  await connect(input, 'files', node, 'files');
  await connect(node, 'files', saver, 'files');
  await connect(node, 'signal', saver, 'trigger');
  return node;
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const folder of ['sources', 'negative', 'inventory', 'safe', 'strict', 'redacted', 'blocked', 'archives', 'archive-output']) {
    await mkdir(path.join(project, folder));
  }
  for (const fixture of fixtures) {
    await writeFile(path.join(project, 'sources', fixture.name), fixture.input);
    const rendered = worker(['--render-privacy-raster', 'tiff'], fixture.input);
    assert.equal(rendered.at(-1), 0, fixture.name);
    const views = readRasterSequence(rendered.subarray(0, -1)).pages;
    assert.deepEqual(views.map(({ width, height, pixels }) => ({ width, height, pixels })), fixture.pages);
  }
  const altered = { ...straight, samples: [1, 2, 3, 0, ...straight.samples.slice(4)] };
  const alternate = worker(['--render-privacy-raster', 'tiff'], tiffFixture([gray, altered], { big: true, little: false }).bytes);
  const original = worker(['--render-privacy-raster', 'tiff'], fixtures[1].input);
  assert.deepEqual(alternate, original);
  const unsafe = [
    { name: '02-custom-range.tif', input: tiffFixture([{ ...rgb, extra: [{ tag: 341, type: 3, values: [900] }] }]).bytes },
    { name: '03-invalid-matte.tif', input: tiffFixture([{ ...associated, samples: [500, 0, 16384, 32768] }], { big: true }).bytes },
    { name: '04-signed.tif', input: tiffFixture([{ ...rgb, sampleFormat: 2 }]).bytes },
    { name: '05-truncated.tif', input: fixtures[0].input.subarray(0, fixtures[0].input.length - 18) },
    { name: '06-limit.tif', input: tiffFixture([{ ...rgb, width: 19201 }]).bytes, limit: true },
    { name: '07-preview.tif', input: tiffFixture([{ ...rgb, extra: [{ tag: 255, type: 3, values: [2] }] }]).bytes },
    { name: '08-subifd.tif', input: tiffFixture([{ ...rgb, children: [2, 3] }], { big: true }).bytes },
  ];
  await writeFile(path.join(project, 'negative', '01-good.tif'), fixtures[0].input);
  for (const fixture of unsafe) {
    await writeFile(path.join(project, 'negative', fixture.name), fixture.input);
    assert.equal(worker(['--render-privacy-raster', 'tiff'], fixture.input).at(-1), fixture.limit ? 1 : 2, fixture.name);
  }

  const nestedClassic = tiffFixture([{ ...rgb, children: [2, 3] }]);
  const nestedBig = tiffFixture([{ ...rgb, children: [2, 3] }], { big: true, little: false });
  const cycle = tiffFixture([rgb], { big: true });
  cycle.bytes.writeBigUInt64LE(BigInt(cycle.directories[0].start), cycle.directories[0].next);
  const largeIfd = tiffFixture([{ ...rgb, extra: Array.from({ length: 512 }, (_, index) =>
    ({ tag: 50000 + index, type: 3, values: [1] })) }]);
  const inventoryCases = [
    ['classic-subifd.tif', nestedClassic.bytes, 'complete', 'TIFF', 3],
    ['wide-subifd.tif', nestedBig.bytes, 'complete', 'BigTIFF', 3],
    ['wide-cycle.tif', cycle.bytes, 'malformed', 'BigTIFF', 1],
    ['entries-limit.tif', largeIfd.bytes, 'limit', 'TIFF', 0],
  ];
  for (const [name, bytes] of inventoryCases) await writeFile(path.join(project, 'inventory', name), bytes);
  const inventoryInput = await portal('directory', 'Inventory TIFFs', 0, 0, { folder: ['inventory'] });
  const inspector = await portal('metadata', 'TIFF Inspection', 320, 0);
  await connect(inventoryInput, 'files', inspector, 'files');
  const report = await request({ kind: 'runMetadata', request: { targetId: inspector, baseRevision: revision, operationId: randomUUID() } });
  const { files: inventoryFiles } = await request({ kind: 'metadataFiles', targetId: inspector, resultId: report.id, offset: 0, limit: 10 });
  for (const [name, _bytes, status, format, count] of inventoryCases) {
    const file = inventoryFiles.find(item => path.basename(item.asset.name) === name);
    assert(file, name);
    assert.equal(file.inspection.fields.find(field => field.label === 'Format signature')?.value, format);
    const { algorithm, structure } = await request({ kind: 'metadataDeep', targetId: inspector, resultId: report.id, versionId: file.asset.versionId });
    assert.equal(algorithm, 'forge.metadata.deep.v15');
    assert.equal(structure.coverage.find(item => item.analyzer === 'TIFF directories')?.status, status, name);
    assert.equal(structure.observations.find(item => item.property === 'Directory format')?.value, format);
    assert.equal(structure.observations.find(item => item.property === 'Image file directories inspected')?.value, count);
  }

  const sources = await portal('directory', 'Source TIFFs', 0, 250, { folder: ['sources'] });
  const negative = await portal('directory', 'Mixed TIFFs', 0, 600, { folder: ['negative'] });
  const zip = Buffer.from(zipSync({ 'private-folder/private-pages.tiff': fixtures[1].input }));
  await writeFile(path.join(project, 'archives', 'input.zip'), zip);
  const archives = await portal('directory', 'Archive TIFFs', 0, 1250, { folder: ['archives'] });
  const safe = await producer(sources, 'metadata-cleaner', 'Safe', 'safe', 250, { cleanerOptionsSchemaVersion: 2, mode: 'safe' });
  const strict = await producer(sources, 'metadata-cleaner', 'Uncompromising', 'strict', 500, { cleanerOptionsSchemaVersion: 2, mode: 'uncompromising' });
  const blocked = await producer(negative, 'metadata-cleaner', 'Mixed', 'blocked', 750, { cleanerOptionsSchemaVersion: 2, mode: 'uncompromising' });
  const redaction = await producer(sources, 'content-redaction', 'TIFF Redaction', 'redacted', 1000, {});
  const archive = await producer(archives, 'metadata-cleaner', 'Archive TIFF', 'archive-output', 1250,
    { cleanerOptionsSchemaVersion: 2, mode: 'uncompromising', rebuildZipMembers: true },
    { ...rasterSaver('archive-output'), policyId: 'privacy.verified-archives.v1',
      policyDigest: 'a228dd16adbe58bf1a258c0df2f7b2baab485056b0c228fc3277ca0ecde8d8fd' });
  const { files: redactionFiles } = await request({ kind: 'redactionInputs', targetId: redaction });
  assert.deepEqual(redactionFiles.map(item => [item.format, item.paginated, item.supported]), fixtures.map(() => ['tiff', true, true]));
  core.close();

  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } :
      { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') } });
  const window = await app.firstWindow();
  await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, project);
  await chromeCommand(window, 'File', 'Projects');
  await window.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(window.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await window.getByRole('button', { name: 'Fit all', exact: true }).click();
  const runWorkflow = nodeId => window.evaluate(async id => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    const result = await api.runWorkflow({ projectId: space.projectId, nodeId: id });
    const cleaner = await api.metadataCleanerStatus({ projectId: space.projectId, targetId: id });
    return { error: result.error, status: result.value?.failed, cleaner: cleaner.value?.last };
  }, nodeId);
  for (const id of [safe, strict]) {
    const result = await runWorkflow(id);
    assert.deepEqual([result.status, result.cleaner?.cleaned, result.cleaner?.failed], [0, 3, 0], JSON.stringify(result));
  }
  const mixed = await runWorkflow(blocked);
  assert.deepEqual([mixed.cleaner?.cleaned, mixed.cleaner?.failed], [1, unsafe.length], JSON.stringify(mixed));
  assert.deepEqual(await readdir(path.join(project, 'blocked')), []);
  const archivedTiff = await runWorkflow(archive);
  assert.deepEqual([archivedTiff.status, archivedTiff.cleaner?.cleaned, archivedTiff.cleaner?.failed], [0, 1, 0], JSON.stringify(archivedTiff));
  const archiveOutput = path.join(project, 'archive-output', 'publication');
  await expect.poll(() => readdir(archiveOutput).catch(() => [])).toEqual(['file-0001.zip']);
  const publishedArchive = await readFile(path.join(archiveOutput, 'file-0001.zip'));
  const members = unzipSync(publishedArchive);
  assert.deepEqual(Object.keys(members), ['file-0001.pdf']);
  checkArtifact(Buffer.from(members['file-0001.pdf']), fixtures[1].pages);
  assert(!publishedArchive.includes('private-pages.tiff') && !publishedArchive.includes('HOST-TIFF-CANARY'));
  assert.deepEqual(await readFile(path.join(project, 'archives', 'input.zip')), zip);

  const mask = [{ x0: 0, y0: 0, x1: 1, y1: 1 }];
  for (const [index, file] of redactionFiles.entries()) {
    for (const [pageIndex, pixels] of fixtures[index].pages.entries()) {
      const regions = index === 1 && pageIndex === 1 ? mask : [];
      const approved = await window.evaluate(async ({ targetId, sourceVersion, page, regions }) => {
        const api = window.forge.project;
        const { space } = (await api.view()).value;
        const selection = { projectId: space.projectId, targetId, sourceVersion, page };
        let preview = await api.redactionPreview({ ...selection, regions: [], operationId: crypto.randomUUID() });
        if (!preview.ok) return preview;
        if (regions.length) {
          const { binding, revision } = preview.value.draft;
          const edited = await api.redactionEditDraft({ ...selection, binding, revision, action: { kind: 'replace', regions } });
          if (!edited.ok) return edited;
          preview = await api.redactionPreview({ ...selection, regions, operationId: crypto.randomUUID() });
          if (!preview.ok) return preview;
        }
        const approval = await api.redactionApprove({ ...selection, regions, approvalToken: preview.value.approvalToken });
        if (!approval.ok) return approval;
        return { ok: true, width: preview.value.width, height: preview.value.height, pageCount: preview.value.pageCount };
      }, { targetId: redaction, sourceVersion: file.sourceVersion, page: pageIndex + 1, regions });
      assert.deepEqual(approved, { ok: true, width: pixels.width, height: pixels.height, pageCount: fixtures[index].pages.length });
    }
  }
  assert.equal((await runWorkflow(redaction)).status, 0);
  for (const folder of ['safe', 'strict', 'redacted']) {
    const publication = path.join(project, folder, 'publication');
    await expect.poll(() => readdir(publication).catch(() => [])).toEqual(names);
    for (const [index, name] of names.entries()) {
      const bytes = await readFile(path.join(publication, name));
      const pages = fixtures[index].pages;
      checkArtifact(bytes, folder === 'redacted' && index === 1 ? [pages[0], page(2, 1, [0, 0, 0, 129, 186, 255])] : pages);
      if (folder === 'strict') assert.deepEqual(bytes, await readFile(path.join(project, 'safe', 'publication', name)));
      assert.deepEqual(await readFile(path.join(project, 'sources', fixtures[index].name)), fixtures[index].input);
    }
  }
  await app.close();
  app = undefined;
  const sourceVersion = redactionFiles[1].sourceVersion;
  const db = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'));
  try {
    const binding = [redaction, sourceVersion, 2];
    const entry = db.prepare('SELECT plan FROM privacy_redaction_pdf_pages WHERE target_id = ? AND source_version_id = ? AND page = ?').get(...binding);
    const old = JSON.parse(Buffer.from(entry.plan));
    assert.equal(old.renderer, 'forge-tiff-visible-pages-v2/tiff-0.11.3');
    old.renderer = 'forge-tiff-visible-pages-v1/tiff-0.11.3';
    const changed = db.prepare('UPDATE privacy_redaction_pdf_pages SET plan = ? WHERE target_id = ? AND source_version_id = ? AND page = ?');
    assert.equal(changed.run(Buffer.from(JSON.stringify(old)), ...binding).changes, 1);
  } finally { db.close(); }
  const reopened = new CoreClient(executable);
  try {
    assert((await reopened.request({ kind: 'open', directory: project })).ok);
    const input = await reopened.request({ kind: 'redactionInputs', targetId: redaction });
    assert.deepEqual(input.value?.files.find(item => item.sourceVersion === sourceVersion)?.reviewedPages, [1]);
    const { width, height, pixels } = fixtures[1].pages[1];
    const originalRaster = path.join(run, 'previous-tiff-review.rgb');
    await writeFile(originalRaster, pixels);
    const review = await reopened.request({ kind: 'reviewRedactionPdf', targetId: redaction, sourceVersion, originalRaster, regions: [],
      render: { page: 2, pageCount: 2, sourceSha256: sha(fixtures[1].input), previewSha256: sha(encodeRasterPng({ width, height, pixels })),
        rasterOutput: 'pdf', pixels: { width, height, widthMpt: width * 750, heightMpt: height * 750, pixelSha256: sha(pixels) } },
    });
    assert(review.ok && review.value.approvalOutdated, JSON.stringify(review));
    assert.deepEqual(review.value.draft.regions, mask);
  } finally { reopened.close(); }
  console.log(JSON.stringify({ outcome: 'PASS', installed: Boolean(slot), run, outputsPerMode: names.length,
    boundedInventory: inventoryCases.map(([name, _bytes, status]) => [name, status]), mixedBatchBlocked: true,
    planarAlpha: true, associatedGrayAlpha: true, orientedWhiteIsZero: true, hiddenRgbIndependent: true, exactRedactionPixels: true,
    bigTiffMemberRebuiltAndVerified: true, previousApprovalRequiresRenewal: true, matchingDraftRetained: true }));
} finally {
  core.close();
  await app?.close();
}
