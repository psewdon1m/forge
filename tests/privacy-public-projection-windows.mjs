import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { unzipSync, zipSync } from 'fflate';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(import.meta.dirname, '..');
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-host-projection-'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const captureBaseline = process.argv.includes('--capture-baseline');
const extended = process.argv.includes('--extended') && !captureBaseline;
const codes = ['PNG text', 'Metadata Cleaner', 'Content Redaction', 'Semantic De-identification', 'Forge', 'qa-username',
  'HOST-TEST-123', '192.0.2.5', '2001:db8::7', 'proxy.test.invalid', '77f80363-f01a-430f-b0b2-a27d421f5cdf',
  'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6'];
const palette = Buffer.from([11, 52, 90, 11, 52, 90, 11, 52, 90, 11, 52, 90]);

function u32(value, littleEndian = false) {
  const data = Buffer.alloc(4);
  if (littleEndian) data.writeUInt32LE(value);
  else data.writeUInt32BE(value);
  return data;
}
function chunk(kind, data) {
  const contents = Buffer.concat([Buffer.from(kind), data]);
  return Buffer.concat([u32(data.length), contents, u32(crc32(contents))]);
}
function fixture(host, animation = false) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = Buffer.concat([u32(2), u32(2), Buffer.from([8, 2, 0, 0, 0])]);
  const raw = Buffer.concat([Buffer.from([0]), palette.subarray(0, 6), Buffer.from([0]), palette.subarray(6)]);
  const controls = animation ? [chunk('acTL', Buffer.concat([u32(1), u32(3)])), chunk('fcTL', Buffer.concat([
    u32(0), u32(2), u32(2), Buffer.alloc(8), Buffer.from([0, 5, 0, 100, 0, 0]),
  ]))] : [];
  return Buffer.concat([signature, chunk('IHDR', header), ...controls, chunk('tEXt', Buffer.from(`Creator\0${codes.join(' ')} ${host}`)),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function wave(host) {
  const waveChunk = (type, data) => Buffer.concat([Buffer.from(type), u32(data.length, true), data, Buffer.alloc(data.length % 2)]);
  const format = Buffer.from([1, 0, 1, 0, 64, 31, 0, 0, 64, 31, 0, 0, 1, 0, 8, 0]);
  const properties = Buffer.concat([Buffer.from('INFO'), waveChunk('IART', Buffer.from(host))]);
  const body = Buffer.concat([Buffer.from('WAVE'), waveChunk('fmt ', format), waveChunk('LIST', properties), waveChunk('data', Buffer.from([128, 60, 180, 128]))]);
  return Buffer.concat([Buffer.from('RIFF'), u32(body.length, true), body]);
}
function scene(host) {
  const buffer = Buffer.alloc(36);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, index) => buffer.writeFloatLE(value, index * 4));
  return JSON.stringify({ asset: { version: '2.0', generator: host }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: host }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: buffer.length, uri: 'data:application/octet-stream;base64,' + buffer.toString('base64') }],
    bufferViews: [{ buffer: 0, byteLength: buffer.length, target: 34962 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
  });
}
async function extendedSources(folder, visibleLabel) {
  await mkdir(folder);
  const originalImage = fixture(visibleLabel);
  await Promise.all([writeFile(path.join(folder, 'a.apng'), fixture(visibleLabel, true)),
    writeFile(path.join(folder, 'b.wav'), wave(visibleLabel)), writeFile(path.join(folder, 'c.gltf'), scene(visibleLabel)),
    writeFile(path.join(folder, 'e.zip'), zipSync({ 'HOST-TEST-123.png': [originalImage, { comment: visibleLabel }] }))]);
  assert(process.env.FORGE_MEDIA_FFMPEG && process.env.FORGE_METADATA_FFPROBE, 'Supply the active dev video toolchain');
  const video = spawnSync(process.env.FORGE_MEDIA_FFMPEG, ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i',
    'color=c=blue:size=32x32:rate=10:duration=0.6', '-an', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p',
    '-metadata', `title=${visibleLabel}`, path.join(folder, 'd.mp4')], { windowsHide: true, timeout: 15_000 });
  assert.ifError(video.error);
  assert.equal(video.status, 0, video.stderr.toString());
}
function assertNeutral(text, secrets) {
  for (const secret of secrets) assert(!text.includes(secret), `Disclosed ${secret}`);
  assert.doesNotMatch(text, /privacy\.strict-|release-status-anonymous-v1|forge\.privacy|docProps\//u);
}

async function qualify(suffix, timezone) {
  const temp = path.join(run, `host-scratch-${suffix}`);
  await mkdir(temp);
  const profile = {
    USERNAME: `qa-username-${suffix}`, USERPROFILE: `C:\\Users\\qa-username-${suffix}`,
    HOME: `/home/qa-user-${suffix}`, COMPUTERNAME: `HOST-TEST-123-${suffix}`, TZ: timezone, HTTP_PROXY: 'http://proxy.test.invalid',
    TEMP: temp, TMP: temp, LC_ALL: suffix === 'a' ? 'en_US.UTF-8' : 'ru_RU.UTF-8',
  };
  const old = Object.fromEntries(Object.keys(profile).map(key => [key, process.env[key]]));
  Object.assign(process.env, profile);
  let core;
  try { core = new CoreClient(executable); }
  finally {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const title = `Privacy test ${suffix}`;
  const project = path.join(run, title);
  const visibleLabel = `${profile.USERPROFILE} ${profile.COMPUTERNAME}`;
  const filename = `HOST-TEST-123-${suffix}.png`;
  const source = path.join(project, 'inputs', filename);
  const bytes = fixture(visibleLabel);
  const forbidden = [...codes.filter(code => code !== 'PNG text'), visibleLabel, filename, sha(bytes)];
  let revision;

  async function request(command) {
    const reply = await core.request(command);
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  }
  async function apply(change) {
    revision = (await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } })).revision;
  }
  async function portal(typeId, label, payload = {}) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label, position: { x: 0, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + typeId, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
    } } });
    return id;
  }
  async function wire(nodeId, portId, target, input) {
    await apply({ kind: 'connect', id: randomUUID(), source: { nodeId, portId }, target: { nodeId: target, portId: input } });
  }

  try {
    await request({ kind: 'createIn', parent: run, title });
    revision = (await request({ kind: 'view' })).revision;
    const publication = path.join(project, 'release');
    await Promise.all([mkdir(path.dirname(source)), mkdir(publication)]);
    await writeFile(source, bytes);
    const input = await portal('directory', 'Input', { folder: ['inputs'] });
    const inspection = await portal('metadata', 'Inspection ' + visibleLabel);
    const cleaner = await portal('metadata-cleaner', `Cleaner ${profile.COMPUTERNAME} ${profile.USERPROFILE}`,
      { config: { cleanerOptionsSchemaVersion: 2, mode: 'safe', rebuildZipMembers: extended, preserveAnimation: extended } });
    const redaction = await portal('content-redaction', 'Redaction ' + visibleLabel);
    const report = await portal('dataset', 'Owner ' + visibleLabel);
    const forwarded = await portal('dataset', 'Forwarded results');
    const policyId = extended ? 'privacy.verified-animations.v1' : 'privacy.strict-raster.v1';
    const policyDigest = extended ? '7af0c1d687488798f2d4cbb118dec207ae2b9fbc94da12b6a656cefe18070a40'
      : 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6';
    const saver = await portal('saver', 'Verified release', { config: { folder: 'release', requireVerification: true, policyId, policyDigest } });
    for (const node of [inspection, cleaner, redaction]) {
      await wire(input, 'files', node, 'files');
      await wire(node, node === inspection ? 'metadata' : 'data', report, 'data');
    }
    if (extended) {
      await extendedSources(path.join(project, 'media'), visibleLabel);
      const media = await portal('directory', 'Media', { folder: ['media'] });
      await wire(media, 'files', cleaner, 'files');
    }
    await wire(report, 'rows', forwarded, 'data');
    await wire(cleaner, 'files', saver, 'files');
    await wire(redaction, 'files', saver, 'files');
    const inspected = await request({ kind: 'runMetadata', request: { targetId: inspection, operationId: randomUUID(), baseRevision: revision } });
    const { files } = await request({ kind: 'metadataFiles', targetId: inspection, resultId: inspected.id, offset: 0, limit: 10 });
    const selection = { targetId: inspection, resultId: inspected.id, versionId: files[0].asset.versionId, reportKind: 'deep' };
    const privateReport = { fileSha256: sha(bytes), sourceVersionId: selection.versionId, resultId: selection.resultId,
      extractors: [{ status: 'complete', tags: {
      Creator: forbidden.join(' '), PrivatePath: profile.USERPROFILE,
    } }], sourceName: filename, rawDiagnostic: visibleLabel };
    const staged = path.join(run, `private-${suffix}.json`);
    await writeFile(staged, JSON.stringify(privateReport));
    await request({ kind: 'metadataReport', ...selection, staged });
    assert.deepEqual(await request({ kind: 'metadataReport', ...selection }), privateReport);
    const publicJson = JSON.stringify(await request({ kind: 'metadataPublicReport', ...selection }));
    assertNeutral(publicJson, forbidden);
    const cleaned = await request({ kind: 'runMetadataCleaner', targetId: cleaner, operationId: randomUUID() });
    assert.deepEqual([cleaned.cleaned, cleaned.failed], [extended ? 6 : 1, 0]);
    const { files: [reviewFile] } = await request({ kind: 'redactionInputs', targetId: redaction });
    const binding = { targetId: redaction, sourceVersion: reviewFile.sourceVersion, regions: [{ x0: 0, y0: 0, x1: 1, y1: 1 }] };
    const preview = await request({ kind: 'redactionPreview', ...binding });
    await request({ kind: 'approveRedaction', ...binding, approvalToken: preview.approvalToken });
    await request({ kind: 'runRedaction', targetId: redaction, operationId: randomUUID() });

    const workbook = await request({ kind: 'datasetWorkbook', nodeId: forwarded });
    const workbookText = JSON.stringify(workbook.workbook);
    if (captureBaseline) {
      assert(workbookText.includes(profile.COMPUTERNAME) && workbookText.includes('privacy.strict-raster.v1'));
      console.log(JSON.stringify({ baselineNameDisclosure: true, baselinePolicyIdDisclosure: true, run }));
      return null;
    }
    const publicTabs = workbook.workbook.sheets.filter(sheet => sheet.publicReport);
    assert.deepEqual(publicTabs.map(sheet => sheet.name), ['Inspection results', 'Sanitization results', 'Mask verification']);
    assert(publicTabs.every(tab => tab.rows.length > 0));
    assertNeutral(JSON.stringify(publicTabs), forbidden);
    assert(publicTabs[0].rows.some(row => row.cells[2] === 'Embedded path' && row.cells[3] === 'Present'));
    assert(publicTabs[1].rows.some(row => row.cells[2] === 'Policy' && row.cells[3] === 'Raster and page reconstruction'));

    const exported = [];
    for (const tab of publicTabs) {
      const index = workbook.workbook.sheets.indexOf(tab);
      for (const extension of ['csv', 'tsv']) {
        const destination = path.join(run, `report-${suffix}-${index}.${extension}`);
        await request({ kind: 'exportWorkbook', nodeId: forwarded, sourceRevision: workbook.sourceRevision, sheet: index, destination });
        const bytes = await readFile(destination);
        assertNeutral(bytes.toString(), forbidden);
        exported.push(sha(bytes));
      }
    }
    const xlsx = path.join(run, `report-${suffix}.xlsx`);
    await request({ kind: 'exportWorkbook', nodeId: forwarded, sourceRevision: workbook.sourceRevision, sheet: 0, destination: xlsx });
    const spreadsheet = await readFile(xlsx);
    const parts = unzipSync(spreadsheet);
    assert(Object.hasOwn(parts, 'xl/_rels/workbook.xml.rels'));
    for (const [name, part] of Object.entries(parts)) {
      assert(!name.startsWith('docProps/'));
      const xml = Buffer.from(part).toString('utf8');
      assertNeutral(xml, forbidden);
      assert.doesNotMatch(xml, /TargetMode="External"|<f(?:\s|>)/u);
    }
    assert.equal((await request({ kind: 'datasetRead', path: xlsx })).workbook.sheets.length, workbook.workbook.sheets.length);
    exported.push(sha(spreadsheet), sha(publicJson));
    const count = extended ? 7 : 2;
    assert.equal(await request({ kind: 'publishVerifiedExport', targetId: saver, baseRevision: revision,
      operationId: randomUUID(), destination: publication }), count);
    const filesReleased = path.join(publication, 'publication');
    const expected = extended ? ['png', 'apng', 'wav', 'glb', 'mkv', 'zip', 'png'] : ['png', 'png'];
    const names = expected.map((format, index) => `file-${String(index + 1).padStart(4, '0')}.${format}`);
    assert.deepEqual(await readdir(filesReleased), names);
    for (const name of names) {
      const published = await readFile(path.join(filesReleased, name));
      assertNeutral(published.toString('latin1'), forbidden);
      if (name.endsWith('.zip')) {
        const members = unzipSync(published);
        assert.deepEqual(Object.keys(members), ['file-0001.png']);
        assertNeutral(Buffer.from(members['file-0001.png']).toString('latin1'), forbidden);
      }
      exported.push(sha(published));
    }
    assert.deepEqual(await readFile(source), bytes);
    return exported;
  } finally { core.close(); }
}

const first = await qualify('a', 'UTC');
if (!captureBaseline) {
  const second = await qualify('b', 'Pacific/Auckland');
  assert.deepEqual(first, second);
  assert(!(await readdir(run)).some(name => name.startsWith('.report-') || name.startsWith('.forge-export-')));
  console.log(JSON.stringify({ outcome: 'PASS', run, hostProfiles: 2, byteIdenticalPublicArtifacts: first.length,
    inspectedJson: true, workbookCarriesOnlyPublicProjection: true, deterministicNeutralReports: true,
    verifiedCoreFormats: extended ? ['PNG', 'APNG', 'WAV', 'GLB', 'MKV', 'ZIP'] : ['PNG'], verifiedFilesAndNoSidecars: extended ? 7 : 2 }));
}
