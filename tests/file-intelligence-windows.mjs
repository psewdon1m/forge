import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(import.meta.dirname, '..');
const evidence = path.join(root, '.local', 'qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'fi-stage1-'));
const title = 'Structure qualification';
const project = path.join(run, title);
const exe = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const core = new CoreClient(exe);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function zipStore(entries, align = false) {
  let offset = 0;
  const headers = [], directory = [];
  for (const [label, bytes] of entries) {
    const name = Buffer.from(label);
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    const padding = (64 - (offset + local.length + name.length) % 64) % 64;
    const extra = Buffer.alloc(align && padding ? padding + (padding < 4 ? 64 : 0) : 0);
    if (extra.length) {
      extra.writeUInt16LE(0x1986);
      extra.writeUInt16LE(extra.length - 4, 2);
    }
    local.writeUInt32LE(0x04034b50);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    for (const [header, fields] of [[local, [14, 18, 22, 26]], [central, [16, 20, 24, 28]]]) {
      header.writeUInt32LE(crc32(bytes), fields[0]);
      header.writeUInt32LE(bytes.length, fields[1]);
      header.writeUInt32LE(bytes.length, fields[2]);
      header.writeUInt16LE(name.length, fields[3]);
    }
    local.writeUInt16LE(extra.length, 28);
    central.writeUInt32LE(offset, 42);
    headers.push(local, name, extra, bytes);
    directory.push(central, name);
    offset += local.length + name.length + extra.length + bytes.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.reduce((size, value) => size + value.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...headers, ...directory, end]);
}

function rarStore(filename, data) {
  const name = Buffer.from(filename);
  const header = (type, flags, length) => {
    const bytes = Buffer.alloc(length);
    bytes[2] = type;
    bytes.writeUInt16LE(flags, 3);
    bytes.writeUInt16LE(length, 5);
    return bytes;
  };
  const archive = header(0x73, 0, 13);
  const file = header(0x74, 0x8000, 32 + name.length);
  file.writeUInt32LE(data.length, 7);
  file.writeUInt32LE(data.length, 11);
  file[15] = 2;
  file.writeUInt32LE(crc32(data), 16);
  file[24] = 20;
  file[25] = 0x30;
  file.writeUInt16LE(name.length, 26);
  file.writeUInt32LE(0x20, 28);
  name.copy(file, 32);
  const end = header(0x7b, 0, 7);
  for (const block of [archive, file, end]) block.writeUInt16LE(crc32(block.subarray(2)) & 0xffff);
  return Buffer.concat([Buffer.from('526172211a0700', 'hex'), archive, file, data, end]);
}

function pdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /CropBox [10 10 300 400] /Annots [4 0 R 5 0 R] >>',
    '<< /Type /Annot /Subtype /Link /A << /S /URI /URI (https://example.test/source) >> >>',
    '<< /Type /Annot /Subtype /FileAttachment /FS 6 0 R >>',
    '<< /Type /Filespec /F (attached.txt) /EF << /F 7 0 R >> >>',
    '<< /Type /EmbeddedFile /Length 5 >>\nstream\nhello\nendstream',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  return body + 'xref\n0 8\n0000000000 65535 f \n' + offsets.join('') +
    'trailer\n<< /Root 1 0 R /Size 8 >>\nstartxref\n' + body.length + '\n%%EOF\n';
}

function invoke(program, args) {
  execFileSync(program, args, { windowsHide: true });
}

async function request(command) {
  const reply = await core.request(command);
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}

try {
  await request({ kind: 'createIn', parent: run, title });
  const png = await readFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png'));
  const font = Buffer.alloc(82);
  font.writeUInt32BE(0x00010000, 0);
  font.writeUInt16BE(1, 4);
  font.write('head', 12);
  font.writeUInt32BE(28, 20);
  font.writeUInt32BE(54, 24);
  font.writeUInt32BE(0x5f0f3cf5, 40);
  const portableExecutable = await readFile(path.join(process.env.SystemRoot, 'System32', 'where.exe'));
  const fixture = {
    'scene.usdz': zipStore([
      ['scene.usda', Buffer.from('#usda 1.0\n(\n    metersPerUnit = 0.01\n    upAxis = "Z"\n)\ndef Xform "Root" {\n    asset diffuse = @textures/grid.png@\n    asset detail = @textures/missing.png@\n    def Mesh "Triangle" { }\n}\n')],
      ['textures/grid.png', png],
    ], true),
    'damaged.zip': Buffer.from('504b0304000000', 'hex'),
    'sample.rar': rarStore('member.txt', Buffer.from('fixture RAR resource')),
    'limits.zip': zipStore([['safe.json', Buffer.from('{"hello":true}')],
      ['../outside.txt', Buffer.from('path entry')],
      ['large.bin', Buffer.alloc(4 * 1024 * 1024 + 1)]]),
    'structure.pdf': Buffer.from(pdf()),
    'scene.gltf': Buffer.from(JSON.stringify({
      asset: { version: '2.0', generator: 'Fixture' },
      scenes: [{ nodes: [0] }], nodes: [{ name: 'Root', mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      accessors: [{ count: 3, min: [0, 0, 0], max: [2, 3, 0] }, { count: 3 }],
      materials: [{ name: 'Paint' }], animations: [{ name: 'Walk' }],
      images: [{ uri: 'external.png' }, { uri: 'data:image/png;base64,' + png.toString('base64') }],
      textures: [{ source: 0 }, { source: 1 }],
    })),
    'scene.fbx': Buffer.from('; FBX 7.4.0 project file\nFBXHeaderExtension: { }\nObjects: {\n Model: 1, "Root", "Null" { }\n AnimationStack: 2, "Walk", "" { }\n}\n'),
    'structured.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><g><rect width="2" height="3"/></g></svg>'),
    'numbers.json': Buffer.from('{"array":[1,2,null],"object":{"x":true}}'),
    'table.ttf': font,
    'program.exe': portableExecutable,
  };
  await Promise.all(Object.entries(fixture).map(([name, bytes]) => writeFile(path.join(project, name), bytes)));
  const ffmpeg = process.env.FORGE_MEDIA_FFMPEG;
  const exif = process.env.FORGE_METADATA_EXIFTOOL;
  if (ffmpeg && exif) {
    const photo = path.join(run, 'photo.jpg');
    invoke(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:size=32x24', '-frames:v', '1', '-threads', '1', photo]);
    invoke(exif, ['-overwrite_original', '-EXIF:Make=FixtureCamera', '-EXIF:Artist=Camera author', '-XMP-dc:Creator=Catalogue author', photo]);
    const image = await readFile(photo);
    await writeFile(path.join(project, 'conflicts.jpg'), image);
    await writeFile(path.join(project, 'nested.docx'), zipStore([
      ['word/document.xml', Buffer.from('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>')],
      ['word/media/photo.jpg', image],
    ]));
    invoke(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:size=48x32:rate=12', '-t', '0.5', '-c:v', 'mpeg4', path.join(project, 'sample.mp4')]);
    invoke(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=green:size=48x32', '-frames:v', '1', '-pix_fmt', 'gbrpf32le', '-c:v', 'exr', path.join(project, 'sample.exr')]);
    invoke(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=yellow:size=32x24', '-frames:v', '1', '-pix_fmt', 'rgb24', '-c:v', 'tiff', path.join(project, 'sample.tiff')]);
  }
  if (process.env.FORGE_METADATA_7Z) {
    await writeFile(path.join(run, 'sample-child.txt'), 'extracted using the archive tool');
    invoke(process.env.FORGE_METADATA_7Z, ['a', '-t7z', path.join(project, 'sample.7z'), path.join(run, 'sample-child.txt')]);
    invoke(process.env.FORGE_METADATA_7Z, ['a', '-t7z', '-pfixture', path.join(project, 'encrypted.7z'), path.join(run, 'sample-child.txt')]);
  }

  let revision = (await request({ kind: 'view' })).revision;
  const apply = async change => {
    await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } });
    revision++;
  };
  async function portal(kind) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: kind, position: { x: 0, y: 0 },
      content: { kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: '{}' } } });
    return id;
  }
  const directory = await portal('directory'), targetId = await portal('metadata'), dataset = await portal('dataset');
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' }, target: { nodeId: targetId, portId: 'files' } });
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: targetId, portId: 'metadata' }, target: { nodeId: dataset, portId: 'data' } });
  const result = await request({ kind: 'runMetadata', request: { baseRevision: revision, operationId: randomUUID(), targetId } });
  const before = await request({ kind: 'datasetWorkbook', nodeId: dataset });
  const { files } = await request({ kind: 'metadataFiles', targetId, resultId: result.id, offset: 0, limit: 100 });
  const selection = name => {
    const file = files.find(file => file.asset.name === name);
    assert(file, name);
    return { targetId, resultId: result.id, versionId: file.asset.versionId };
  };
  const reports = {};
  async function deep(name) {
    const { structure } = await request({ kind: 'metadataDeep', ...selection(name) });
    assert.equal(structure.version, 1);
    reports[name] = structure;
    return structure;
  }
  const observation = (data, key, file = 'root') => data.observations.find(value => value.file === file && value.property === key)?.value;
  const usd = await deep('scene.usdz');
  const texture = usd.artifacts.find(item => item.name === 'textures/grid.png');
  const scene = usd.artifacts.find(item => item.name === 'scene.usda');
  assert.equal(texture.sha256, sha(png));
  assert.equal(observation(usd, 'Format', texture.id), 'PNG');
  assert.equal(observation(usd, 'Meters per unit', scene.id), 0.01);
  assert(usd.relationships.some(link => link.from === scene.id && link.to === texture.id && link.kind === 'references'));
  assert(usd.observations.some(item => item.property === 'Dependency resolution' &&
    item.value.path === 'textures/missing.png' && item.value.status === 'unresolved in container'));
  assert.match(observation(usd, 'Inspected file identity'), /^[a-f0-9]{8}:[a-f0-9]{16}$/);
  assert(observation(usd, 'Inspected file hard links') >= 1);
  assert.equal(usd.observations.find(item => item.property === 'Inspected file identity').evidence.sourceClass,
    'host_observation');
  assert(usd.blocks.some(block => block.file === texture.id && block.kind === 'IHDR'));
  const destination = path.join(run, 'exported.png');
  await request({ kind: 'metadataExportArtifact', ...selection('scene.usdz'), artifactId: texture.id, destination });
  assert.deepEqual(await readFile(destination), png);
  const crossSource = await core.request({ kind: 'metadataExportArtifact', ...selection('numbers.json'), artifactId: texture.id, destination: path.join(run, 'cross.png') });
  assert.equal(crossSource.ok, false);
  const limits = await deep('limits.zip');
  assert.equal(limits.artifacts.find(item => item.name === '../outside.txt').status, 'unsupported');
  assert.equal(limits.artifacts.find(item => item.name === 'large.bin').status, 'limit');
  assert.equal(limits.artifacts.find(item => item.name === 'safe.json').status, 'complete');
  const bad = await deep('damaged.zip');
  assert(bad.diagnostics.some(report => report.status === 'malformed'));
  const document = await deep('structure.pdf');
  assert(observation(document, 'Object index').length >= 7);
  assert.deepEqual(observation(document, 'Pages inspected')[0].boxes.CropBox, [10, 10, 300, 400]);
  assert.deepEqual(observation(document, 'Pages inspected')[0].links, ['Private URL present']);
  assert(!JSON.stringify(document).includes('https://example.test/source'));
  const attachment = document.artifacts.find(item => item.name === 'attached.txt');
  assert.equal(attachment.sha256, sha('hello'));
  const gltf = await deep('scene.gltf');
  assert.equal(observation(gltf, 'Primitive triangles'), 1);
  assert.deepEqual(observation(gltf, 'Mesh-local bounds'), { min: [0, 0, 0], max: [2, 3, 0] });
  assert.deepEqual(observation(gltf, 'Animation names'), ['Walk']);
  assert.equal(observation(gltf, 'Declared dependency'), 'external.png');
  assert(gltf.artifacts.some(item => item.sha256 === sha(png)));
  assert(observation(await deep('scene.fbx'), 'Declared objects').some(entity => entity.name === 'Walk'));
  assert.equal(observation(await deep('structured.svg'), 'Element counts').rect, 1);
  assert.equal(observation(await deep('numbers.json'), 'Null values'), 1);
  assert((await deep('program.exe')).blocks.some(block => block.kind === '.text' && block.bytes > 0));
  assert((await deep('table.ttf')).blocks.some(block => block.kind === 'head' && block.offset === 28));
  if (ffmpeg && exif) {
    const tags = await deep('conflicts.jpg');
    const creators = tags.observations.filter(field => field.property === 'creator');
    assert(creators.some(field => field.value === 'Camera author' && field.evidence.key.endsWith(':Artist')));
    assert(creators.some(field => [field.value].flat().includes('Catalogue author') && field.evidence.key.endsWith(':Creator')));
    assert(tags.blocks.some(block => block.kind === 'APP1 EXIF'));
    assert(Array.isArray(observation(tags, 'Dominant colors')));
    const nested = await deep('nested.docx');
    const photo = nested.artifacts.find(item => item.name === 'word/media/photo.jpg');
    assert(nested.observations.some(field => field.file === photo.id && field.value === 'FixtureCamera'));
    const video = await deep('sample.mp4');
    assert(video.blocks.some(block => block.kind === 'moov'));
    assert(observation(video, 'Sampled frames') >= 3);
    const exr = await deep('sample.exr');
    const channels = observation(exr, 'Part 1 · channels');
    assert(channels.some(channel => channel.name === 'G' && channel.sampleType === 'FLOAT'));
    assert(exr.coverage.some(entry => entry.analyzer === 'OpenEXR chunk layout' && entry.status === 'complete'));
    const tiff = await deep('sample.tiff');
    assert(tiff.blocks.some(block => block.kind === 'TIFF image file directory' && block.offset > 0));
  }
  if (process.env.FORGE_METADATA_7Z) {
    assert.equal((await deep('sample.7z')).artifacts[0].sha256, sha('extracted using the archive tool'));
    assert.equal((await deep('sample.rar')).artifacts[0].sha256, sha('fixture RAR resource'));
    const encrypted = (await deep('encrypted.7z')).artifacts[0];
    assert.equal(encrypted.status, 'encrypted');
    assert.equal(encrypted.sha256, null);
  }
  assert.deepEqual(await request({ kind: 'datasetWorkbook', nodeId: dataset }), before, 'Data must stay stable after Deep inspection');
  const report = await request({ kind: 'metadataDeep', ...selection('scene.usdz') });
  const staged = path.join(run, 'deep-report.json');
  await writeFile(staged, JSON.stringify(report));
  const reportRequest = { kind: 'metadataReport', ...selection('scene.usdz'), reportKind: 'deep' };
  await request({ ...reportRequest, staged });
  const saved = await request(reportRequest);
  assert.deepEqual(saved.structure.observations.filter(item => item.evidence.sourceClass === 'host_observation'),
    report.structure.observations.filter(item => item.evidence.sourceClass === 'host_observation'));
  const { workbook } = await request({ kind: 'datasetWorkbook', nodeId: dataset });
  const rows = workbook.sheets.flatMap(sheet => sheet.rows);
  assert(rows.some(({ cells }) => cells[1] === 'Deep' && cells[2] === 'Embedded resources' && Number(cells[3]) > 0),
    'The public Dataset retains the verified count of embedded resources');
  const projected = JSON.stringify(workbook);
  assert(!projected.includes('Meters per unit'), 'Detailed source observations stay in the private report');
  assert(!projected.includes('Inspected file identity'), 'Dataset excludes host filesystem facts');
  assert(!projected.includes(observation(usd, 'Inspected file identity')), 'Dataset excludes the host file identity');
  await writeFile(path.join(project, 'scene.usdz'), Buffer.alloc(fixture['scene.usdz'].length));
  const stale = await core.request({ kind: 'metadataExportArtifact', ...selection('scene.usdz'),
    artifactId: texture.id, destination: path.join(run, 'stale.png') });
  assert.equal(stale.ok, false);
  await writeFile(path.join(run, 'reports.json'), JSON.stringify(reports, null, 2));
  console.log(JSON.stringify({ outcome: 'PASS', run, reported: Object.keys(reports), stableData: true }));
} finally {
  core.close();
}
