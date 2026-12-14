import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources/bin/forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
assert(executable, 'Select the exact installed or dev Core');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'inspector-pdf-exposure-'));
const title = 'PDF covering fills';
const project = path.join(run, title);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const stream = (content, dict = '') => '<< /Length ' + Buffer.byteLength(content, 'latin1') + ' ' + dict
  + ' >>\nstream\n' + content + '\nendstream';

function pdf(pages, crop = '', pageExtras = '') {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', ''];
  const font = objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const image = objects.push(stream('\xff\x00\x00', '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8'));
  const form = objects.push(stream('0 0 5 5 re f', '/Type /XObject /Subtype /Form /BBox [0 0 5 5]'));
  const kids = [];
  for (const page of pages) {
    const content = page.map(body => objects.push(stream(body)) + ' 0 R');
    const contents = content.length === 1 ? content[0] : '[' + content.join(' ') + ']';
    kids.push(objects.push('<< /Type /Page /Parent 2 0 R /Contents ' + contents + ' ' + pageExtras + ' >>') + ' 0 R');
  }
  objects[1] = '<< /Type /Pages /Count ' + pages.length + ' /Kids [' + kids.join(' ') + '] /MediaBox [0 0 420 285] '
    + crop + ' /Resources << /Font << /F1 ' + font + ' 0 R >> /XObject << /Img ' + image + ' 0 R /Form '
    + form + ' 0 R >> /ExtGState << /Half << /ca 0.5 >> >> >> >>';
  let value = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f \n'];
  for (const [index, object] of objects.entries()) {
    offsets.push(String(value.length).padStart(10, '0') + ' 00000 n \n');
    value += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  return Buffer.from(value + 'xref\n0 ' + offsets.length + '\n' + offsets.join('') + 'trailer\n<< /Size '
    + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + value.length + '\n%%EOF\n', 'latin1');
}

const secret = 'PRIVATE_PDF_COLORING_CONTROL';
const text = 'BT /F1 14 Tf 1 0 0 1 62 123 Tm (' + secret + ') Tj ET';
const rectangle = 'q 0 0 0 rg 42 104 332 50 re f Q';
const combine = (...parts) => parts.join('\n');
const adjustedText = 'BT /F1 14 Tf 50 Tz 1 0 0 1 62 123 Tm [-600 () -400 (' + secret + ')] TJ ET';
const fixtures = {
  '01-cover-after-text.pdf': pdf([[combine(text, rectangle)]]),
  '02-fill-before-text.pdf': pdf([[combine(rectangle, text)]]),
  '03-transparent-fill.pdf': pdf([[combine(text, rectangle.replace('rg ', 'rg /Half gs '))]]),
  '04-outline-only.pdf': pdf([[combine(text, rectangle.replace(' f Q', ' S Q'))]]),
  '05-fill-outside-text.pdf': pdf([[combine(text, rectangle.replace('42 104', '42 15'))]]),
  '06-image-under-fill.pdf': pdf([[combine('q 24 0 0 16 63 120 cm /Img Do Q', rectangle)]]),
  '07-disjoint-rectangle-clip.pdf': pdf([[combine(text, 'q 0 0 30 30 re W n', rectangle, 'Q')]]),
  '08-multiple-content-streams.pdf': pdf([[text, rectangle]]),
  '09-unexpanded-form.pdf': pdf([['q /Form Do Q']]),
  '10-many-pages.pdf': pdf(Array.from({ length: 38 }, (_, page) => [page === 37 ? combine(text, rectangle) : 'q Q'])),
  '11-transformed-rectangle.pdf': pdf([[combine('q 0 1 -1 0 180 0 cm', text, '45 110 100 25 re f Q')]]),
  '12-outside-page-crop.pdf': pdf([[combine(text, rectangle)]], '/CropBox [0 0 420 100]'),
  '13-nonpainting-text.pdf': pdf([[combine(text.replace('Tf ', 'Tf 3 Tr '), rectangle)]]),
  '14-shifted-horizontal-text.pdf': pdf([[combine(adjustedText, '67 110 8 30 re f')]]),
  '15-fill-on-unadjusted-origin.pdf': pdf([[combine(adjustedText, '59 110 6 30 re f')]]),
  '16-clipped-cover.pdf': pdf([[combine(text, 'q 60 114 8 20 re W* n', rectangle, 'Q')]]),
  '17-complex-clipping.pdf': pdf([[combine(text, 'q 20 20 m 80 130 l 20 160 l h W n', rectangle, 'Q')]]),
  '18-partly-covered-image.pdf': pdf([[combine('q 24 0 0 16 63 120 cm /Img Do Q', '65 121 5 5 re f')]]),
  '19-restored-clipping.pdf': pdf([[combine(text, 'q 0 0 30 30 re W n', rectangle, 'Q', rectangle)]]),
  '20-annotations-outside-page-stream.pdf': pdf([[text]], '', '/Annots [<< /Type /Annot /Subtype /Square /Rect [40 100 370 150] >>]'),
  '21-adjustment-only-before-text.pdf': pdf([[combine(adjustedText.replace('[-600 () -400 (' + secret + ')] TJ',
    '[-600 () -400] TJ (' + secret + ') Tj'), '67 110 8 30 re f')]]),
  '22-unresolved-text-font.pdf': pdf([[combine(text.replace('/F1', '/Other'), rectangle)]]),
  '23-page-budget.pdf': pdf(Array.from({ length: 129 }, () => ['q Q'])),
};
const rectangles = {
  '11-transformed-rectangle.pdf': [45, 45, 70, 145],
  '16-clipped-cover.pdf': [60, 114, 68, 134],
};

const referenceRoot = process.env.FORGE_TEST_PDF_EXPOSURE_REFERENCE;
const reference = referenceRoot ? JSON.parse(await readFile(path.join(referenceRoot, 'expected.json'), 'utf8')) : [];
for (const row of reference) {
  fixtures[row.name] = await readFile(path.join(referenceRoot, row.name));
  assert.equal(sha(fixtures[row.name]), row.sha256, row.name);
}

process.env.FORGE_METADATA_EXIFTOOL = path.join(run, 'disabled-exiftool.exe');
const core = new CoreClient(executable);
try {
  const request = async (kind, rest = {}) => {
    const result = await core.request({ kind, ...rest });
    assert(result.ok, JSON.stringify(result.error));
    return result.value;
  };
  await request('createIn', { parent: run, title });
  await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(project, name), bytes)));
  let { revision } = await request('view');
  const apply = async change => {
    revision = (await request('apply', { request: { change, baseRevision: revision, operationId: randomUUID() } })).revision;
  };
  const portal = async kind => {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: kind, position: { x: 0, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + kind, plainId: randomUUID(), schemaVersion: 1, payload: '{}',
    } } });
    return id;
  };
  const directory = await portal('directory'), targetId = await portal('metadata');
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' },
    target: { nodeId: targetId, portId: 'files' } });
  const { id: resultId } = await request('runMetadata', { request: { baseRevision: revision, operationId: randomUUID(), targetId } });
  const { files } = await request('metadataFiles', { targetId, resultId, offset: 0, limit: 100 });
  const select = name => {
    const file = files.find(row => row.asset.name === name);
    assert(file, name);
    return { targetId, resultId, versionId: file.asset.versionId };
  };

  const expected = {
    '01-cover-after-text.pdf': ['complete', [1, 0]], '02-fill-before-text.pdf': ['complete', null],
    '03-transparent-fill.pdf': ['complete', null], '04-outline-only.pdf': ['complete', null],
    '05-fill-outside-text.pdf': ['complete', null], '06-image-under-fill.pdf': ['complete', [0, 1]],
    '07-disjoint-rectangle-clip.pdf': ['complete', null], '08-multiple-content-streams.pdf': ['complete', [1, 0]],
    '09-unexpanded-form.pdf': ['partial', null], '10-many-pages.pdf': ['complete', [1, 0], 38],
    '11-transformed-rectangle.pdf': ['complete', [1, 0]], '12-outside-page-crop.pdf': ['complete', null],
    '13-nonpainting-text.pdf': ['complete', null],
    '14-shifted-horizontal-text.pdf': ['complete', [1, 0]], '15-fill-on-unadjusted-origin.pdf': ['complete', null],
    '16-clipped-cover.pdf': ['complete', [1, 0]], '17-complex-clipping.pdf': ['partial', null],
    '18-partly-covered-image.pdf': ['complete', [0, 1]], '19-restored-clipping.pdf': ['complete', [1, 0]],
    '20-annotations-outside-page-stream.pdf': ['partial', null], '21-adjustment-only-before-text.pdf': ['complete', [1, 0]],
    '22-unresolved-text-font.pdf': ['partial', null], '23-page-budget.pdf': ['limit', null],
  };
  const results = {};
  for (const [name, bytes] of Object.entries(fixtures)) {
    const report = results[name] = await request('metadataForensic', select(name));
    assert.equal(report.algorithm, 'forge.metadata.forensic.v9');
    assert.equal(report.fileSha256, sha(bytes), name);
    assert.deepEqual(await readFile(path.join(project, name)), bytes, name);
    const [coverage, counts, page = 1] = expected[name] ?? ['complete', name === 'overlay-after-text.pdf' ? [1, 0] : null];
    const status = report.checks.find(item => item.name === 'PDF covering fills');
    assert.equal(status?.status, coverage, JSON.stringify({ name, status, checks: report.checks }));
    const found = report.findings.filter(item => item.code === 'possiblePdfCoveringFill');
    if (counts) {
      assert.equal(found.length, 1, name);
      assert.equal(found[0].confidence, 'hypothesis');
      assert.equal(found[0].evidence.page, page);
      assert.deepEqual([found[0].evidence.earlierTextOperations, found[0].evidence.earlierImageOperations], counts, name);
      if (rectangles[name]) {
        assert.deepEqual(found[0].evidence.rectangleUserSpace, rectangles[name]);
      }
    } else {
      assert.deepEqual(found, [], name);
    }
    assert(!JSON.stringify(report).includes(secret), name);
  }

  const stored = { ...select('01-cover-after-text.pdf'), reportKind: 'forensic' };
  const staged = path.join(run, 'inspection.json');
  await writeFile(staged, JSON.stringify(results['01-cover-after-text.pdf']));
  await request('metadataReport', { ...stored, staged });
  const publicReport = await request('metadataPublicReport', stored);
  const data = JSON.stringify(publicReport);
  for (const value of [secret, 'rectangleUserSpace', 'paintOperation', '01-cover-after-text.pdf']) assert(!data.includes(value), value);
  await writeFile(path.join(run, 'observations.json'), JSON.stringify({ results, publicReport }, null, 2));
  console.log(JSON.stringify({ outcome: 'PASS', installed: Boolean(slot), run, coreSha256: sha(await readFile(executable)),
    synthetic: Object.keys(expected).length, reference: reference.length, boundedDrawingOrderVerified: true,
    publicEvidenceExcluded: true, sourcePreserved: true }));
} finally {
  await core.close();
}
