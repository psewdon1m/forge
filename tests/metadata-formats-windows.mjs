import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { CoreClient } from '../apps/desktop/core-client.mjs';

if (process.platform !== 'win32') throw new Error('This fixture uses the Windows Project Directory.');
const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'metadata-formats-'));
const title = 'Technical sample';
const project = path.join(run, title);
const exe = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const core = new CoreClient(exe);
const checksum = bytes => createHash('sha256').update(bytes).digest('hex');

function pdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R /Annots [7 0 R 8 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length 0 >>\nstream\n\nendstream',
    '<< /Title (Example technical report) /Author (Fixture Author) /Creator (Figma) /Producer (Skia/PDF) /Subject (/home/qa-user/HOST-TEST-123) >>',
    '<< /Type /Annot /Subtype /Text /Rect [0 0 20 20] /Contents (Fixture comment) >>',
    '<< /Type /Annot /Subtype /FileAttachment /Rect [0 0 20 20] /FS 9 0 R >>',
    '<< /Type /Filespec /F (fixture.txt) /EF << /F 10 0 R >> >>',
    '<< /Type /EmbeddedFile /Length 5 >>\nstream\nhello\nendstream',
  ];
  const offsets = [];
  let body = '%PDF-1.4\n';
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  });
  const start = Buffer.byteLength(body);
  return body + 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' +
    offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Root 1 0 R /Info 6 0 R /Size ' + (objects.length + 1) + ' >>\nstartxref\n' + start + '\n%%EOF\n';
}

function wave() {
  const length = 1600;
  const bytes = Buffer.alloc(44 + length);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(length, 40);
  return bytes;
}

async function request(command) {
  const result = await core.request(command);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  return result.value;
}

try {
  await request({ kind: 'createIn', parent: run, title });
  const files = {
    'sound.wav': wave(),
    'notes.pdf': Buffer.from(pdf()),
    'rows.csv': Buffer.from('name;value\r\n"A; B";"multiline\nvalue"\r\nC;3\r\n'),
    'payload.data': Buffer.from('{"format":"identified by contents","frames":[1,2]}\n'),
    'vector.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 45"><image href="remote.png"/><rect width="30"/></svg>'),
  };
  const font = path.join(root, 'node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff');
  if (await stat(font).then(value => value.isFile(), () => false)) {
    files['font.woff'] = await readFile(font);
    files['font.woff2'] = await readFile(font + '2');
  }
  await Promise.all(Object.entries(files).map(([name, bytes]) => writeFile(path.join(project, name), bytes)));
  const contents = path.join(run, 'source package');
  await mkdir(path.join(contents, 'word'), { recursive: true });
  await mkdir(path.join(contents, 'docProps'));
  await writeFile(path.join(contents, 'word', 'document.xml'), '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Example Word paragraph</w:t></w:r></w:p><w:tbl/><w:sectPr/></w:body></w:document>');
  await writeFile(path.join(contents, 'docProps', 'core.xml'), '<cp:coreProperties xmlns:cp="cp" xmlns:dc="dc"><dc:creator>Writer Example</dc:creator></cp:coreProperties>');
  execFileSync('tar.exe', ['--format=zip', '-cf', path.join(project, 'report.docx'), '-C', contents, 'word/document.xml', 'docProps/core.xml'], { windowsHide: true });
  await writeFile(path.join(contents, 'mimetype'), 'application/vnd.oasis.opendocument.text');
  await writeFile(path.join(contents, 'content.xml'),
    '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>OpenDocument &amp; example</text:p></office:text></office:body></office:document-content>');
  execFileSync('tar.exe', ['--format=zip', '-cf', path.join(project, 'report.odt'), '-C', contents, 'mimetype', 'content.xml'], { windowsHide: true });
  await writeFile(path.join(contents, 'example.txt'), 'Archive fixture');
  execFileSync('tar.exe', ['--format=zip', '-cf', path.join(project, 'packed.zip'), '-C', contents, 'example.txt'], { windowsHide: true });
  if (process.env.FORGE_METADATA_7Z) {
    execFileSync(process.env.FORGE_METADATA_7Z, ['a', '-t7z', path.join(project, 'packed.7z'), path.join(contents, 'example.txt')], { windowsHide: true });
  }
  const probe = process.env.FORGE_METADATA_FFPROBE;
  if (probe) {
    const ffmpeg = path.join(path.dirname(probe), 'ffmpeg.exe');
    if (await stat(ffmpeg).then(info => info.isFile(), () => false)) {
      const clip = path.join(project, 'clip.mp4');
      execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=size=160x90:rate=24',
        '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '1', '-c:v', 'mpeg4', '-c:a', 'aac', clip], { windowsHide: true });
      files['clip.mp4'] = await readFile(clip);
      const prores = path.join(project, 'ten-bit.mov');
      execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=size=160x90:rate=24',
        '-frames:v', '5', '-c:v', 'prores_ks', '-pix_fmt', 'yuv422p10le', '-colorspace', 'bt2020nc',
        '-movflags', '+write_colr', prores], { windowsHide: true });
      files['ten-bit.mov'] = await readFile(prores);
      const cover = path.join(run, 'cover.jpg');
      const track = path.join(project, 'cover.mp3');
      execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:size=40x40',
        '-frames:v', '1', '-threads', '1', cover], { windowsHide: true });
      execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440', '-i', cover,
        '-t', '1', '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-c:v', 'copy',
        '-disposition:v:0', 'attached_pic', track], { windowsHide: true });
      files['cover.mp3'] = await readFile(track);
    }
  }
  const directory = randomUUID();
  const target = randomUUID();
  const dataset = randomUUID();
  async function apply(change) {
    const view = await request({ kind: 'view' });
    await request({ kind: 'apply', request: { baseRevision: view.revision, operationId: randomUUID(), change } });
  }
  for (const [id, kind, label] of [[directory, 'directory', 'Directory'], [target, 'metadata', 'QA_NODE_HOST_TEST'], [dataset, 'dataset', 'Dataset']]) {
    await apply({ kind: 'add', node: { id, label, position: { x: 0, y: 0 },
      content: { kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: '{}' } } });
  }
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' }, target: { nodeId: target, portId: 'files' } });
  const datasetLink = randomUUID();
  await apply({ kind: 'connect', id: datasetLink, source: { nodeId: target, portId: 'metadata' }, target: { nodeId: dataset, portId: 'data' } });
  const datasetWorkbook = () => request({ kind: 'datasetWorkbook', nodeId: dataset });
  assert.equal((await datasetWorkbook()).workbook.sheets[1].rows.length, 0);
  const inspect = async () => request({ kind: 'runMetadata', request: {
    targetId: target, baseRevision: (await request({ kind: 'view' })).revision, operationId: randomUUID(),
  } });
  const result = await inspect();
  const page = await request({ kind: 'metadataFiles', targetId: target, resultId: result.id, offset: 0, limit: 100 });
  const row = name => page.files.find(file => file.asset.name === name);
  const field = (name, label) => row(name).inspection.fields.find(value => value.label === label);
  const value = (name, label) => field(name, label)?.value;
  function expectColor(file, sourceFields) {
    const colors = new Map(file.inspection.fields.filter(field => field.group === 'Color').map(field => [field.label, field]));
    for (const [name, expected] of Object.entries(sourceFields)) {
      const { value, origin } = colors.get('1 · ' + name) ?? {};
      assert.deepEqual([value, origin], expected, file.asset.name + ' · ' + name);
    }
    assert.equal(colors.has('Bit depth'), false, 'Container pixel depth must not substitute for video component depth');
  }
  assert.equal(row('payload.data').inspection.mime, 'application/json');
  const jsonSource = row('payload.data');
  assert.deepEqual(jsonSource.inspection.coverage.sourceBytes, {
    status: 'complete', totalKnown: jsonSource.asset.bytes, visited: jsonSource.asset.bytes, verified: jsonSource.asset.bytes,
  });
  assert.equal(value('payload.data', 'Cleaner route for the input type'), 'No registered adapter');
  assert.equal(value('payload.data', 'JSON syntax'), 'Valid');
  assert.equal(value('rows.csv', 'Delimiter'), ';');
  assert.equal(value('rows.csv', 'Rows'), '3');
  assert.equal(value('rows.csv', 'Columns (maximum)'), '2');
  assert.equal(value('vector.svg', 'ViewBox'), '0 0 30 45');
  assert.equal(value('vector.svg', 'External references'), '1');
  assert.equal(value('notes.pdf', 'Author'), 'Fixture Author');
  assert.equal(value('notes.pdf', 'Created with'), 'Figma');
  assert.equal(value('notes.pdf', 'Application field'), 'PDF Creator');
  assert.equal(value('notes.pdf', 'Comments'), '1');
  assert.equal(value('notes.pdf', 'Embedded files'), 'fixture.txt');
  assert.equal(value('notes.pdf', 'Page count'), '1');
  assert.equal(value('notes.pdf', 'Page sizes (first 64 pages)'), '612.0 × 792.0 pt');
  assert.equal(value('notes.pdf', 'Fonts (first 64 pages)'), 'Helvetica');
  assert.equal(value('report.docx', 'Author'), 'Writer Example');
  assert.equal(value('report.docx', 'Tables'), '1');
  assert.equal(value('packed.zip', 'Archive entries'), '1');
  assert.deepEqual(row('packed.zip').inspection.archiveEntries.map(entry => entry.name), ['example.txt']);
  if (process.env.FORGE_METADATA_7Z) assert.equal(value('packed.7z', 'Archive entries'), '1');
  assert.equal(value('sound.wav', 'Sample rate'), '8000 Hz');
  assert.equal(field('sound.wav', 'Filesystem modified').origin, 'filesystem');
  assert.equal(field('sound.wav', 'Sample rate').origin, 'embedded');
  assert.equal(field('sound.wav', 'Duration').origin, 'derived');
  assert.match(value('sound.wav', 'File access (current user)'), /Read/);
  assert.match(value('payload.data', 'Key structure (sample)'), /\["frames"\]\[\] · number/);
  if (files['font.woff']) {
    assert.equal(value('font.woff', 'Font family'), 'IBM Plex Mono');
    assert.ok(Number(value('font.woff', 'Supported Unicode characters')) > 50);
    assert.equal(value('font.woff2', 'Supported Unicode characters'), value('font.woff', 'Supported Unicode characters'));
  }
  if (files['clip.mp4']) {
    assert.deepEqual(row('clip.mp4').inspection.dimensions, [160, 90]);
    assert.equal(value('clip.mp4', '1 · Average FPS'), '24/1');
    assert.equal(value('clip.mp4', '2 · Codec'), 'aac');
    assert.equal(value('clip.mp4', '2 · Encoding'), 'Lossy');
    assert.equal(row('cover.mp3').inspection.embeddedImage, 'Audio cover');
    assert.equal(value('cover.mp3', 'Attached pictures'), '1');
    assert.equal(value('cover.mp3', 'Video streams'), undefined);
    assert.equal(row('cover.mp3').inspection.fields.some(field => field.group === 'Video'), false);
    if (process.env.FORGE_MEDIA_FFMPEG) {
      const cover = await request({ kind: 'metadataPreview', targetId: target, resultId: result.id,
        versionId: row('cover.mp3').asset.versionId, embedded: true });
      assert.equal(cover?.kind, 'image');
    }
    expectColor(row('clip.mp4'), {
      'Pixel format': ['yuv420p', 'embedded'],
      'Chroma subsampling': ['4:2:0', 'derived'],
      'Decoded bits per pixel': ['12', 'derived'],
    });
    expectColor(row('ten-bit.mov'), {
      'Pixel format': ['yuv422p10le', 'embedded'],
      'Bit depth': ['10', 'embedded'],
      'Chroma subsampling': ['4:2:2', 'derived'],
      'Matrix coefficients': ['bt2020nc', 'embedded'],
    });
  }
  const preview = name => request({ kind: 'metadataPreview', targetId: target,
    resultId: result.id, versionId: row(name).asset.versionId });
  assert.deepEqual(Buffer.from((await preview('notes.pdf')).base64, 'base64'), files['notes.pdf']);
  assert.deepEqual(await preview('rows.csv'), { kind: 'table', rows: [['name', 'value'], ['A; B', 'multiline\nvalue'], ['C', '3']] });
  assert.deepEqual(await preview('payload.data'), { kind: 'text', text: files['payload.data'].toString().trim() });
  assert.deepEqual(await preview('report.docx'), { kind: 'text', text: 'Example Word paragraph' });
  assert.deepEqual(await preview('report.odt'), { kind: 'text', text: 'OpenDocument & example' });
  assert.deepEqual(await preview('packed.zip'), { kind: 'text', text: 'example.txt' });
  assert.deepEqual(Buffer.from((await preview('vector.svg')).base64, 'base64'), files['vector.svg']);
  if (process.env.FORGE_METADATA_7Z) assert.deepEqual(await preview('packed.7z'), { kind: 'text', text: 'example.txt' });
  if (process.env.FORGE_MEDIA_FFMPEG) {
    for (const name of ['sound.wav', ...(files['clip.mp4'] ? ['clip.mp4'] : [])]) {
      const thumbnail = await preview(name);
      assert.equal(thumbnail.kind, 'image', name);
      assert.deepEqual(thumbnail.png.slice(0, 8), [137, 80, 78, 71, 13, 10, 26, 10]);
    }
  }
  for (const [name, bytes] of Object.entries(files)) {
    assert.equal(row(name).asset.sha256, checksum(bytes));
    assert.equal(checksum(await readFile(path.join(project, name))), checksum(bytes));
  }
  assert.equal(result.collection.formats.JSON, 1);
  const current = await inspect();
  assert.equal(current.resultDigest, result.resultDigest);
  const canaries = [
    'Fixture Author', 'qa-user', 'HOST-TEST-123', '192.0.2.5', 'proxy.test.invalid', 'QA_NODE_HOST_TEST',
    '=1+1_PRIVATE_CANARY', 'QA_PRIVATE_TAG_NAME', 'PRIVATE_SOURCE_SHA', 'notes.pdf', 'payload.data',
  ];
  const readers = await request({ kind: 'metadataReaderProfiles' });
  const inspectedSha = checksum(await readFile(path.join(project, 'notes.pdf')));
  for (const kind of ['deep', 'forensic', 'intelligence']) {
    const versionId = row('notes.pdf').asset.versionId;
    const privateReport = {
      fileSha256: inspectedSha, sourceVersionId: versionId, resultId: current.id, trace: canaries,
      extractors: [{ status: 'complete', tags: { 'XMP:QA_PRIVATE_TAG_NAME': 'C:\\Users\\qa-user\\note' } }],
      checks: [{ name: 'QA_PRIVATE_TAG_NAME', status: 'complete', detail: canaries.join(' ') }],
      findings: [{ title: 'QA_PRIVATE_TAG_NAME', evidence: canaries }],
      units: [{ text: canaries.join(' ') }],
      origin: [{ url: 'http://proxy.test.invalid', machine: 'HOST-TEST-123' }],
    };
    const staged = path.join(run, kind + '-private.json');
    await writeFile(staged, JSON.stringify(privateReport));
    const selection = { targetId: target, resultId: current.id, versionId, reportKind: kind };
    assert.match(readers[kind], /^[0-9a-f]{64}$/);
    await request({ kind: 'metadataReport', ...selection, staged, expectedReaders: readers[kind] });
    const stale = await core.request({ kind: 'metadataReport', ...selection, staged, expectedReaders: '0'.repeat(64) });
    assert.equal(stale.error?.code, 'METADATA_READERS_CHANGED');
    assert.deepEqual(await request({ kind: 'metadataReport', ...selection }), privateReport);
    const safeReport = await request({ kind: 'metadataPublicReport', ...selection });
    assert.equal(safeReport.kind, kind);
    assert(safeReport.readersComplete >= 1);
    assert(!canaries.some(value => JSON.stringify(safeReport).includes(value)));
    assert(!JSON.stringify(safeReport).includes(readers[kind]));
    assert(!JSON.stringify(safeReport).includes(inspectedSha));
  }
  const book = await datasetWorkbook();
  assert.deepEqual(book.workbook.sheets.map(sheet => sheet.name), ['Sheet 1', 'Inspection results']);
  const sheet = book.workbook.sheets[1];
  assert.deepEqual(sheet.columns.map(column => column.name), ['File #', 'Group', 'Field', 'Value', 'Origin']);
  const cells = sheet.rows.map(record => record.cells);
  assert.deepEqual(cells.filter(record => record[2] === 'Source').map(record => record[3]), page.files.map((_, index) => `Source ${index + 1}`));
  const publicText = JSON.stringify(book.workbook);
  assert(!canaries.some(value => publicText.includes(value)));
  assert(!publicText.includes(jsonSource.asset.sha256));
  assert.ok(cells.some(record => record[1] === 'Deep' && record[2] === 'Embedded path' && record[3] === 'Present'));
  assert.ok(cells.some(record => record[1] === 'Document' && record[2] === 'Page count' && record[3] === '1'));
  assert.ok(cells.some(record => record[1] === 'Formats' && record[2] === 'JSON' && record[3] === '1'));
  assert.ok(cells.some(record => record[1] === 'Formats' && record[2] === 'DOCX' && record[3] === '1'));
  assert.ok(cells.some(record => record[1] === 'Formats' && record[2] === 'OpenDocument Text' && record[3] === '1'));
  assert.equal((await datasetWorkbook()).sourceRevision, book.sourceRevision);
  for (const suffix of ['csv', 'tsv', 'xlsx']) {
    const destination = path.join(run, 'metadata.' + suffix);
    await request({ kind: 'exportWorkbook', nodeId: dataset, sourceRevision: book.sourceRevision, sheet: 1, destination });
    const bytes = await readFile(destination);
    if (suffix === 'csv') assert.match(bytes.toString(), /"Document","Page count","1","Derived"/);
    else if (suffix === 'tsv') assert.match(bytes.toString(), /"Document"\t"Page count"\t"1"\t"Derived"/);
    else {
      const workbookText = execFileSync('tar.exe', ['-xOf', destination, 'xl/workbook.xml'], { windowsHide: true, encoding: 'utf8' });
      assert.match(workbookText, /name="Inspection results"/);
      const strings = execFileSync('tar.exe', ['-xOf', destination, 'xl/sharedStrings.xml'], { windowsHide: true, encoding: 'utf8' });
      assert.match(strings, /Page count/);
      assert(!canaries.some(value => strings.includes(value)));
      const entries = unzipSync(bytes);
      assert(!Object.keys(entries).some(entry => entry.startsWith('docProps/')));
      for (const [name, content] of Object.entries(entries)) {
        const xml = Buffer.from(content).toString('utf8');
        assert.doesNotMatch(xml, /docProps\/|<f(?:\s|>)/u, name);
        assert(!canaries.some(value => xml.includes(value)), name);
      }
      const reopened = await request({ kind: 'datasetRead', path: destination });
      assert(reopened.workbook.sheets.some(current => current.name === 'Inspection results'));
    }
    if (suffix !== 'xlsx') assert(!canaries.some(value => bytes.includes(value)));
  }
  await writeFile(path.join(project, 'payload.data'), '{"updated":"live"}\n');
  assert.equal((await datasetWorkbook()).workbook.sheets[1].rows.length, 0);
  await inspect();
  const refreshed = await datasetWorkbook();
  assert.notEqual(refreshed.sourceRevision, book.sourceRevision);
  assert.ok(refreshed.workbook.sheets[1].rows.some(record => record.cells[2] === 'Format' && record.cells[3] === 'JSON'));
  await apply({ kind: 'disconnect', id: datasetLink });
  assert.deepEqual((await datasetWorkbook()).workbook.sheets.map(sheet => sheet.name), ['Sheet 1']);
  if (files['clip.mp4'] && process.env.FORGE_MEDIA_FFMPEG) {
    const clip = files['clip.mp4'];
    const large = path.join(run, 'large-video.mp4');
    const length = 400 * 1024 * 1024;
    const padding = Buffer.alloc(8);
    padding.writeUInt32BE(length - clip.length);
    padding.write('free', 4);
    const fixture = await open(large, 'wx');
    try {
      await fixture.writeFile(clip);
      await fixture.write(padding);
      await fixture.truncate(length);
    } finally {
      await fixture.close();
    }
    const imported = await request({ kind: 'importAssets', request: {
      baseRevision: (await request({ kind: 'view' })).revision, operationId: randomUUID(),
      paths: [large], position: { x: 100, y: 100 },
    } });
    const managed = imported.items[0];
    assert.equal(managed.asset?.bytes, length, JSON.stringify(managed));
    await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: managed.nodeId, portId: 'files' },
      target: { nodeId: target, portId: 'files' } });
    const largeResult = await inspect();
    const { files: [inspected] } = await request({ kind: 'metadataFiles', targetId: target, resultId: largeResult.id, offset: 0, limit: 1 });
    assert.deepEqual(inspected.inspection.dimensions, [160, 90]);
    assert.equal(inspected.issue, undefined);
    assert.equal(inspected.asset.sha256, managed.asset.sha256);
    assert.deepEqual(inspected.inspection.coverage.sourceBytes, {
      status: 'complete', totalKnown: length, visited: length, verified: length,
    });
    const fields = Object.fromEntries(inspected.inspection.fields.map(field => [field.label, field.value]));
    assert.equal(fields['1 · Average FPS'], '24/1');
    assert.equal(fields['2 · Codec'], 'aac');
    expectColor(inspected, {
      'Pixel format': ['yuv420p', 'embedded'],
      'Chroma subsampling': ['4:2:0', 'derived'],
      'Decoded bits per pixel': ['12', 'derived'],
    });
    const previewRequest = { kind: 'metadataPreview', targetId: target, resultId: largeResult.id,
      versionId: managed.asset.versionId };
    const deep = await request({ ...previewRequest, kind: 'metadataDeep' });
    assert.equal(deep.fileSha256, managed.asset.sha256);
    assert(deep.extractors.some(item => item.tool === 'FFprobe' && item.status === 'complete' &&
      item.tags.streams.some(stream => stream.codec_name === 'aac')));
    assert(deep.structure.diagnostics.some(item => item.analyzer === 'Binary structure' && item.status === 'limit'));
    const videoSource = path.join(run, 'large-content-source.bin');
    const prepared = await request({ ...previewRequest, kind: 'metadataSemantic', destination: videoSource });
    assert.equal(prepared.status, 'complete');
    assert.equal(prepared.kind, 'video');
    assert.equal(prepared.sha256, managed.asset.sha256);
    assert.equal((await stat(videoSource)).size, length);
    const thumbnail = await request(previewRequest);
    assert.equal(thumbnail.kind, 'image');
    assert.deepEqual(thumbnail.png.slice(0, 8), [137, 80, 78, 71, 13, 10, 26, 10]);

    const blob = await open(path.join(project, 'assets', 'asset-' + managed.asset.versionId + '.mp4'), 'r+');
    try {
      await blob.write(Buffer.from([1]), 0, 1, length - 1);
    } finally {
      await blob.close();
    }
    assert.equal((await core.request(previewRequest)).error?.code, 'ASSET_INTEGRITY');
  }
  if (process.env.FORGE_TEST_RAW_PREVIEW) {
    const imported = await request({ kind: 'importAssets', request: {
      baseRevision: (await request({ kind: 'view' })).revision, operationId: randomUUID(),
      paths: [process.env.FORGE_TEST_RAW_PREVIEW], position: { x: 120, y: 100 },
    } });
    const raw = imported.items[0];
    await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: raw.nodeId, portId: 'files' },
      target: { nodeId: target, portId: 'files' } });
    const scanned = await inspect();
    const destination = path.join(run, 'raw-intelligence.png');
    const prepared = await request({ kind: 'metadataSemantic', targetId: target, resultId: scanned.id,
      versionId: raw.asset.versionId, destination });
    assert.equal(prepared.status, 'complete');
    assert.equal(prepared.kind, 'image');
    assert.equal(prepared.sha256, raw.asset.sha256);
    const image = await readFile(destination);
    assert.deepEqual(prepared.embeddedPreview, [checksum(image), image.length]);
    assert.deepEqual([...image.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  }
  console.log(JSON.stringify({ outcome: 'PASS', run, formats: result.collection.formats, ffprobe: !!files['clip.mp4'] }, null, 2));
} finally {
  core.close();
}
