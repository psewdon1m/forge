import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, gzipSync, gunzipSync } from 'node:zlib';
import { zipSync, unzipSync } from 'fflate';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { onePagePdf, oneWorksheetXlsx } from './document-fixtures.mjs';

const root = path.resolve(import.meta.dirname, '..');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'metadata-cleaner-core-'));
const project = path.join(run, 'Metadata cleaner project');
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const privateValue = 'PRIVATE_METADATA_FIXTURE';
const optionalValue = 'FULL_ONLY_METADATA_FIXTURE';
const mode = process.argv.includes('--full') ? 'full' : 'balance';
const png = await readFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const ffmpeg = process.env.FORGE_MEDIA_FFMPEG;
const ffprobe = process.env.FORGE_METADATA_FFPROBE;
const exiftool = process.env.FORGE_METADATA_EXIFTOOL;
let core = new CoreClient(executable);

function pngChunk(type, value) {
  const data = Buffer.from(value);
  const chunk = Buffer.concat([Buffer.alloc(4), Buffer.from(type), data, Buffer.alloc(4)]);
  chunk.writeUInt32BE(data.length);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function incrementalPdf() {
  const before = onePagePdf('Visible PDF text');
  const previous = /startxref\n(\d+)/.exec(before.toString())[1];
  const info = Buffer.from(`6 0 obj\n<< /Author (${privateValue}) /Title (Private title) >>\nendobj\n`);
  const xref = Buffer.from(`xref\n6 1\n${String(before.length).padStart(10, '0')} 00000 n \ntrailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R /Prev ${previous} >>\nstartxref\n${before.length + info.length}\n%%EOF\n`);
  return Buffer.concat([before, info, xref]);
}

function waveChunk(type, value) {
  const length = Buffer.alloc(4);
  length.writeUInt32LE(value.length);
  return Buffer.concat([Buffer.from(type), length, value, Buffer.alloc(value.length % 2)]);
}

function wave(tags = []) {
  const format = Buffer.from('01000100401f0000803e000002001000', 'hex');
  const payload = Buffer.concat([Buffer.from('WAVE'), waveChunk('fmt ', format),
    ...tags, waveChunk('data', Buffer.from('0000870187010000', 'hex'))]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(payload.length);
  return Buffer.concat([Buffer.from('RIFF'), size, payload]);
}

function subprocess(program, args, overrides) {
  return execFileSync(program, args, { windowsHide: true, timeout: 25_000, ...overrides });
}

async function request(command, options) {
  const reply = await core.request(command, options);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}

try {
  await request({ kind: 'createIn', parent: run, title: path.basename(project) });
  const inputs = path.join(project, 'input');
  const output = path.join(run, 'explicit downstream export');
  await Promise.all([mkdir(inputs), mkdir(output)]);
  const taggedPng = Buffer.concat([png.subarray(0, -12), pngChunk('tEXt', 'Author\0' + privateValue),
    png.subarray(-12), Buffer.from(privateValue)]);
  const svgTitle = '<title>' + optionalValue + '</title>';
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">' + svgTitle + '<rect width="10" height="10"/></svg>';
  const taggedSvg = svg.replace('<rect', `<!--${privateValue}--><metadata><x>${privateValue}</x></metadata><rect`);
  const documentBody = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Visible Word content</w:t></w:r></w:p></w:body></w:document>';
  const docx = zipSync({
    '[Content_Types].xml': Buffer.from('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>'),
    '_rels/.rels': Buffer.from('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>'),
    'docProps/core.xml': Buffer.from(`<author>${privateValue}</author>`),
    'word/document.xml': Buffer.from(documentBody),
  });
  const fixtures = {
    'Photo [1].PNG': taggedPng,
    'Artwork.svg': Buffer.from(taggedSvg),
    'Artwork.svgz': gzipSync(taggedSvg),
    'Speech.WAV': wave([waveChunk('LIST', Buffer.concat([Buffer.from('INFO'), waveChunk('IART', Buffer.from(privateValue + '\0'))]))]),
    'Original.PDF': incrementalPdf(),
    'Office.DOCX': docx,
    'Archive.zip': zipSync({ 'Photo.png': taggedPng, 'Plain.txt': Buffer.from('Plain archive content') }),
    'Read me.txt': Buffer.from('Keep the source bytes.\r\n'),
    'Empty.txt': Buffer.alloc(0),
    'Values.CSV': Buffer.from('Key,Value\nAmount,12\n'),
    'Values.TSV': Buffer.from('Key\tValue\nAmount\t12\n'),
    'Values.JSON': Buffer.from('{"amount":12}'),
    'Notes.md': Buffer.from('---\nauthor: ' + privateValue + '\n---\n# Visible Markdown\n<!-- ' + optionalValue + ' -->\n'),
    'broken.png': png.subarray(0, 20),
    'unknown.bin': Buffer.from('A format without a verified cleanup adapter'),
  };
  const orientation = Buffer.from('49492a0008000000010012010300010000000600000000000000', 'hex');
  fixtures['Orientation.PNG'] = Buffer.concat([png.subarray(0, 33), pngChunk('eXIf', orientation),
    pngChunk('pHYs', Buffer.from('000000020000000100', 'hex')), png.subarray(33)]);
  const property = { 'docProps/core.xml': Buffer.from('<properties><creator>' + privateValue + '</creator></properties>') };
  fixtures['Workbook.XLSX'] = zipSync({ ...unzipSync(oneWorksheetXlsx('Visible workbook cell')), ...property });
  fixtures['Slides.PPTX'] = zipSync({
    'ppt/presentation.xml': Buffer.from('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>'), ...property,
  });
  fixtures['Document.ODT'] = zipSync({
    mimetype: Buffer.from('application/vnd.oasis.opendocument.text'),
    'content.xml': Buffer.from('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"><office:body/></office:document-content>'),
    'meta.xml': Buffer.from('<metadata>' + privateValue + '</metadata>'),
  }, { level: 0 });
  if (ffmpeg && ffprobe && exiftool) {
    const jpeg = path.join(run, 'Camera.JPG');
    const mp3 = path.join(run, 'Audio.MP3');
    const mp4 = path.join(run, 'Video.MP4');
    const pngPath = path.join(root, 'tests', 'fixtures', 'forge-test-grid.png');
    subprocess(ffmpeg, ['-v', 'error', '-i', pngPath, '-frames:v', '1', '-threads', '1', jpeg]);
    subprocess(exiftool, ['-overwrite_original', '-EXIF:Artist=' + privateValue, '-EXIF:Orientation#=6',
      '-XMP-dc:Identifier=' + privateValue, '-IPTC:By-line=' + privateValue, jpeg]);
    subprocess(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=600:duration=1', '-threads', '1',
      '-metadata', 'artist=' + privateValue, '-metadata', 'title=' + privateValue, '-c:a', 'libmp3lame', mp3]);
    subprocess(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x48:r=12:d=1', '-threads', '1',
      '-metadata', 'title=' + privateValue, '-c:v', 'libx264', mp4]);
    for (const source of [jpeg, mp3, mp4]) fixtures[path.basename(source)] = await readFile(source);
    fixtures['Photo.JPEG'] = fixtures['Camera.JPG'];
    for (const [extension, codec, container] of [['AAC', 'aac', 'adts'], ['M4A', 'aac', 'ipod'], ['FLAC', 'flac', 'flac']]) {
      const destination = path.join(run, 'Audio.' + extension);
      subprocess(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=600:duration=1', '-threads', '1',
        '-metadata', 'artist=' + privateValue, '-c:a', codec, '-f', container, destination]);
      fixtures[path.basename(destination)] = await readFile(destination);
    }
    for (const [extension, container] of [['WEBM', 'webm'], ['MKV', 'matroska']]) {
      const destination = path.join(run, 'Video.' + extension);
      subprocess(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x48:r=12:d=1', '-threads', '1',
        '-metadata', 'title=' + privateValue, '-c:v', 'libvpx-vp9', '-f', container, destination]);
      fixtures[path.basename(destination)] = await readFile(destination);
    }
    const rotated = path.join(run, 'Video.MOV');
    subprocess(ffmpeg, ['-v', 'error', '-display_rotation:v', '90', '-i', mp4, '-map', '0:v', '-c:v', 'copy',
      '-metadata:s:v:0', 'language=eng', '-f', 'mov', rotated]);
    fixtures['Video.MOV'] = await readFile(rotated);
    const prores = path.join(run, 'Video.PRORES');
    subprocess(ffmpeg, ['-v', 'error', '-i', mp4, '-c:v', 'prores_ks', '-threads', '1', '-profile:v', '0', '-f', 'mov', prores]);
    fixtures['Video.PRORES'] = await readFile(prores);
    for (const [extension, codec] of [['WEBP', 'libwebp'], ['GIF', 'gif']]) {
      const destination = path.join(run, 'Artwork.' + extension);
      subprocess(ffmpeg, ['-v', 'error', '-i', pngPath, '-frames:v', '1', '-threads', '1', '-c:v', codec, destination]);
      if (extension === 'WEBP') {
        subprocess(exiftool, ['-overwrite_original', '-EXIF:Orientation#=6', '-EXIF:Artist=' + privateValue, destination]);
      }
      fixtures[path.basename(destination)] = await readFile(destination);
    }
  }
  await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(inputs, name), bytes)));
  if (process.platform === 'win32') {
    await writeFile(path.join(inputs, 'Photo [1].PNG:Zone.Identifier'), 'ZoneId=3\r\nHostUrl=https://example.test/private');
  }
  let revision = (await request({ kind: 'view' })).revision;
  const apply = async change => {
    ({ revision } = await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } }));
  };
  async function portal(type, label, payload = {}) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, position: { x: 0, y: 0 }, label,
      content: { kind: 'portal', typeId: 'forge.' + type, plainId: randomUUID(), schemaVersion: 1, payload: JSON.stringify(payload) } } });
    return id;
  }
  async function connect(source, from, target, to) {
    const id = randomUUID();
    await apply({ kind: 'connect', id, source: { nodeId: source, portId: from }, target: { nodeId: target, portId: to } });
    return id;
  }
  const directory = await portal('directory', 'Input files', { folder: ['input'] });
  const cleaner = await portal('metadata-cleaner', 'Metadata Cleaner', mode === 'full' ? { config: { mode } } : {});
  const dataset = await portal('dataset', 'Clean report');
  const inspection = await portal('metadata', 'Metadata');
  const trigger = await portal('signal-button', 'Signal Button');
  const indicator = await portal('indicator', 'Indicator');
  await connect(directory, 'files', cleaner, 'files');
  await connect(trigger, 'signal', cleaner, 'trigger');
  await connect(cleaner, 'signal', indicator, 'trigger');
  await connect(cleaner, 'data', dataset, 'data');
  const filesLink = await connect(cleaner, 'files', inspection, 'files');
  const before = await request({ kind: 'view' });
  assert.equal(before.space.nodes.find(node => node.id === inspection).label, 'Metadata Inspection');
  assert(before.space.links.some(link => link.id === filesLink));
  assert.deepEqual(await request({ kind: 'metadataCleanerStatus', targetId: cleaner }), { total: Object.keys(fixtures).length, last: null });
  const published = await core.request({ kind: 'publishWorkflow', baseRevision: revision,
    operationId: randomUUID(), id: cleaner, paths: [path.join(inputs, 'Photo [1].PNG')] });
  assert(!published.ok && published.error.code !== 'INVALID_REQUEST', 'Cleaner must not accept persistent workflow publishing');
  const projectsBefore = await readdir(project, { recursive: true });
  const progress = [];
  const result = await request({ kind: 'runMetadataCleaner', targetId: cleaner, operationId: randomUUID() },
    { onProgress: update => progress.push(update) });
  const table = await request({ kind: 'datasetWorkbook', nodeId: dataset });
  await writeFile(path.join(run, 'report.json'), JSON.stringify({ result, table, progress }, null, 2));
  assert.deepEqual(result, { id: result.id, mode, total: Object.keys(fixtures).length, cleaned: Object.keys(fixtures).length - 3, failed: 3 });
  assert.equal(progress.at(0).bytes, 0);
  assert.deepEqual(progress.at(-1), { bytes: result.total * 100, total: result.total * 100 });
  assert.deepEqual((await readdir(project, { recursive: true })).sort(), projectsBefore.sort(), 'Cleaner must not create project files');
  assert.equal((await request({ kind: 'view' })).revision, revision);
  assert(!JSON.stringify(table).includes(privateValue));
  for (const name of Object.keys(fixtures)) assert(JSON.stringify(table).includes(name), name);
  for (const field of ['PNG text', 'Unsupported', 'Failed', 'Office document properties', 'Metadata in embedded files',
    'No complete visible-page render was available for this PDF.']) {
    assert(JSON.stringify(table).includes(field), field);
  }
  const outcomes = table.workbook.sheets[1].rows.map(row => row.cells).filter(cells => cells[1] === 'Result');
  const resultFields = name => outcomes.filter(cells => cells[2] === name).map(cells => cells[3]);
  assert.deepEqual(resultFields('Independent verification'), Array(result.total).fill('Not run'));
  assert.equal(resultFields('Execution').filter(value => value === 'Failed').length, result.failed);
  assert(resultFields('Coverage').includes('Partial'));
  assert(resultFields('Coverage').includes('Unknown'));
  assert(resultFields('Reason code').includes('CLEAN_PDF_RENDER_FAILED'));
  const assets = await request({ kind: 'linkedAssets', targetId: inspection, linkId: filesLink, offset: 0, limit: 100 });
  assert.equal(assets.total, result.cleaned);
  assert(!assets.items.some(item => item.name === 'Original.PDF'));
  for (const item of assets.items) {
    assert(Object.hasOwn(fixtures, item.name), item.name);
    const destination = path.join(output, item.name);
    await request({ kind: 'exportLinkedWorkflowFile', targetId: inspection, linkId: filesLink,
      sourceRevision: assets.sourceRevision, versionId: item.versionId, destination });
    const bytes = await readFile(destination);
    assert(!bytes.includes(privateValue), item.name);
    assert.equal(hash(await readFile(path.join(inputs, item.name))), hash(fixtures[item.name]));
    if (item.name === 'Photo [1].PNG') assert.deepEqual(bytes, png);
    if (item.name === 'Orientation.PNG') {
      assert.equal(bytes.includes(pngChunk('eXIf', orientation)), mode === 'balance');
      assert.equal(bytes.includes('pHYs'), mode === 'balance');
    }
    const expectedSvg = mode === 'full' ? svg.replace(svgTitle, '') : svg;
    if (item.name.endsWith('.svg')) assert.equal(bytes.toString(), expectedSvg);
    if (item.name.endsWith('.svgz')) assert.equal(gunzipSync(bytes).toString(), expectedSvg);
    if (item.name.endsWith('.WAV')) assert.deepEqual(bytes, wave());
    if (item.name.endsWith('.DOCX')) {
      const unpacked = unzipSync(bytes);
      assert.equal(Buffer.from(unpacked['word/document.xml']).toString(), documentBody);
      assert(!unpacked['docProps/core.xml']);
      assert(!Buffer.from(unpacked['_rels/.rels']).includes('docProps'));
    }
    if (item.name.endsWith('.XLSX')) {
      const parts = unzipSync(bytes);
      assert(Object.keys(parts).some(name => name.startsWith('xl/worksheets/')));
      assert(!parts['docProps/core.xml']);
    }
    if (item.name.endsWith('.PPTX')) {
      const parts = unzipSync(bytes);
      assert(parts['ppt/presentation.xml']);
      assert(!parts['docProps/core.xml']);
    }
    if (item.name.endsWith('.ODT')) {
      const parts = unzipSync(bytes);
      assert(parts['content.xml']);
      assert(!parts['meta.xml']);
    }
    if (item.name.endsWith('.zip')) assert.deepEqual(Buffer.from(unzipSync(bytes)['Photo.png']), png);
    if (item.name.endsWith('.txt')) assert.deepEqual(bytes, fixtures[item.name]);
    if (item.name.endsWith('.md')) {
      assert(bytes.toString().startsWith('# Visible Markdown\n'));
      assert.equal(bytes.includes(optionalValue), mode === 'balance');
    }
    const extension = path.extname(item.name);
    if (['.JPG', '.JPEG', '.WEBP'].includes(extension)) {
      const tags = JSON.parse(subprocess(exiftool, ['-j', '-n', '-Orientation', destination]))[0];
      assert.equal(tags.Orientation, mode === 'full' ? undefined : 6, item.name);
    }
    const expectedCodecs = { '.MP3': 'mp3', '.MP4': 'h264', '.AAC': 'aac', '.M4A': 'aac', '.FLAC': 'flac',
      '.WEBM': 'vp9', '.MKV': 'vp9', '.MOV': 'h264', '.PRORES': 'prores', '.GIF': 'gif', '.WEBP': 'webp' };
    if (extension in expectedCodecs) {
      const media = JSON.parse(subprocess(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', destination]));
      assert.equal(media.streams[0].codec_name, expectedCodecs[extension], item.name);
      assert(!JSON.stringify(media).includes(privateValue));
      if (extension === '.MOV') {
        assert.equal(media.streams[0].side_data_list?.find(side => side.rotation)?.rotation, mode === 'full' ? undefined : 90, item.name);
        assert.equal(media.streams[0].tags?.language === 'eng', mode === 'balance', item.name);
      }
      if (extension === '.FLAC') assert.equal(bytes.subarray(26, 42).every(byte => byte === 0), mode === 'full');
    }
  }
  if (process.platform === 'win32') {
    assert((await readFile(path.join(inputs, 'Photo [1].PNG:Zone.Identifier'), 'utf8')).includes('ZoneId=3'));
    await assert.rejects(readFile(path.join(output, 'Photo [1].PNG:Zone.Identifier')), { code: 'ENOENT' });
  }
  const scanned = await request({ kind: 'runMetadata', request: { targetId: inspection, baseRevision: revision, operationId: randomUUID() } });
  const { files } = await request({ kind: 'metadataFiles', targetId: inspection, resultId: scanned.id, offset: 0, limit: 100 });
  const image = files.find(file => file.asset.name === 'Photo [1].PNG');
  assert(image);
  const preview = await request({ kind: 'metadataPreview', targetId: inspection, resultId: scanned.id, versionId: image.asset.versionId });
  assert.equal(preview.kind, 'image');
  core.close();
  core = new CoreClient(executable);
  await request({ kind: 'open', directory: project });
  const restored = (await request({ kind: 'view' })).space.nodes.find(node => node.id === cleaner);
  assert.equal(JSON.parse(restored.content.payload).config?.mode ?? 'balance', mode);
  assert.equal((await request({ kind: 'metadataCleanerStatus', targetId: cleaner })).last, null);
  assert.equal((await request({ kind: 'linkedAssets', targetId: inspection, linkId: filesLink, offset: 0, limit: 100 })).total, 0);
  const csv = path.join(run, 'Unmodified table.CSV');
  await writeFile(csv, 'Key,Value\nExample,42\n');
  const imported = await request({ kind: 'importAssets', request: { baseRevision: revision, operationId: randomUUID(),
    paths: [csv], position: { x: 0, y: 0 } } });
  revision = (await request({ kind: 'view' })).revision;
  const single = await portal('metadata-cleaner', 'Single file cleaner');
  const pool = await portal('pool', 'Cleaned file pool', null);
  const tables = await portal('dataset', 'Cleaned tables');
  await connect(imported.items[0].nodeId, 'file', single, 'files');
  await connect(single, 'files', pool, 'assets');
  await connect(pool, 'out', tables, 'data');
  assert.equal((await request({ kind: 'metadataCleanerStatus', targetId: single })).total, 1);
  assert.equal((await request({ kind: 'runMetadataCleaner', targetId: single, operationId: randomUUID() })).cleaned, 1);
  assert(JSON.stringify(await request({ kind: 'datasetWorkbook', nodeId: tables })).includes('Example'));
  console.log('Metadata Cleaner ' + mode + ' Windows core PASS (' + Object.keys(fixtures).length + ' inputs). Evidence: ' + run);
} catch (error) {
  console.error('Metadata Cleaner Windows core failed. Evidence: ' + run);
  throw error;
} finally {
  core.close();
}
