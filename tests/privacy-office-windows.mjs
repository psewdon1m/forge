import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { unzipSync, zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { officeRuntimeDigest, renderOfficeInContainer } from '../apps/desktop/privacy-office.mjs';
import { releasedOfficeRuntime } from '../apps/desktop/office-release.mjs';
import { chromeCommand } from './chrome-command.mjs';
import { assertSavedPreviewInPdf, reviewedWordFixture } from './word-preview-fixtures.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-office-'));
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe')
  : process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const python = process.env.FORGE_TEST_PDF_PYTHON ?? 'python';
const core = new CoreClient(executable);
const title = 'Private Office qualification';
const project = path.join(run, title);
const sources = path.join(project, 'sources');
const published = path.join(project, 'released', 'publication');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const pkg = 'http://schemas.openxmlformats.org/package/2006';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const sheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const odtMime = 'application/vnd.oasis.opendocument.text';
const names = ['01-sheets.xlsx', '02-slides.pptx', '03-pages.odt'];
const expectedPages = { xlsx: 3, pptx: 2, odt: 2 };
const savedWorksheetPicture = await readFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png'));
let revision;
let app;

function workbook(cached = true) {
  const document = name => `<worksheet xmlns="${sheet}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${name}</t></is></c></row></sheetData></worksheet>`;
  const entries = {
    '[Content_Types].xml': `<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${[1, 2, 3, 4].map(i => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${r}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${pkg}/relationships">${[1, 2, 3, 4].map(i => `<Relationship Id="rId${i}" Type="${r}/worksheet" Target="worksheets/sheet${i}.xml"/>`).join('')}</Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${sheet}" xmlns:r="${r}"><sheets><sheet name="Public first" sheetId="1" r:id="rId1"/><sheet name="Hidden sheet" sheetId="2" state="hidden" r:id="rId2"/><sheet name="Public second" sheetId="3" r:id="rId3"/><sheet name="Very hidden" sheetId="4" state="veryHidden" r:id="rId4"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">'Public first'!$A$1</definedName></definedNames></workbook>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${sheet}"><cols><col min="1" max="1" width="36" customWidth="1"/><col min="2" max="2" hidden="1"/></cols><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>VISIBLE SHEET ONE</t></is></c><c r="B1" t="inlineStr"><is><t>HIDDEN COLUMN CANARY</t></is></c></row><row r="2"><c r="A2"><f>100+200</f>${cached ? '<v>314159</v>' : ''}</c></row><row r="3"><c r="A3" t="str"><f>&quot;Recalculate me&quot;</f><v>STORED FORMULA TEXT</v></c></row><row r="4" hidden="1"><c r="A4" t="inlineStr"><is><t>HIDDEN ROW CANARY</t></is></c></row><row r="80"><c r="A80" t="inlineStr"><is><t>VISIBLE SHEET ONE CONTINUED</t></is></c></row></sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml': document('HIDDEN WORKSHEET CANARY').replace('</sheetData>',
      '<row r="2"><c r="A2"><f>1+2</f></c></row></sheetData>'),
    'xl/worksheets/sheet3.xml': document('VISIBLE TWO'),
    'xl/worksheets/sheet4.xml': document('VERY HIDDEN SHEET CANARY'),
  };
  return zipSync(Object.fromEntries(Object.entries(entries).map(([name, content]) => [name, Buffer.from(content)])));
}

function odt({ external = false } = {}) {
  const office = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
  const manifest = 'urn:oasis:names:tc:opendocument:xmlns:manifest:1.0';
  const text = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
  const style = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0';
  const fo = 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0';
  const extra = external ? '<text:a xlink:href="https://example.invalid/not-authorized">external</text:a>' : '';
  return zipSync({
    mimetype: [Buffer.from(odtMime), { level: 0 }],
    'META-INF/manifest.xml': Buffer.from(`<manifest:manifest xmlns:manifest="${manifest}" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="${odtMime}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`),
    'content.xml': Buffer.from(`<office:document-content xmlns:office="${office}" xmlns:text="${text}" xmlns:style="${style}" xmlns:fo="${fo}" xmlns:xlink="http://www.w3.org/1999/xlink" office:version="1.2"><office:automatic-styles><style:style style:family="paragraph" style:name="Next"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles><office:body><office:text><text:p>ODT PAGE ONE ${extra}</text:p><text:p text:style-name="Next">ODT PAGE TWO</text:p></office:text></office:body></office:document-content>`),
  });
}

function wordFixture(options = {}) {
  return reviewedWordFixture({ ...options, embeddedWorkbook: options.reviewed ? workbook() : undefined, savedWorksheetPicture });
}

function externalWorkbook() {
  const parts = unzipSync(workbook());
  const amend = (part, before, after) => {
    parts[part] = Buffer.from(Buffer.from(parts[part]).toString('utf8').replace(before, after));
  };
  amend('[Content_Types].xml', '</Types>',
    '<Override PartName="/xl/externalLinks/externalLink1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.externalLink+xml"/></Types>');
  amend('xl/workbook.xml', '</workbook>', '<externalReferences><externalReference r:id="rId5"/></externalReferences></workbook>');
  amend('xl/_rels/workbook.xml.rels', '</Relationships>',
    `<Relationship Id="rId5" Type="${r}/externalLink" Target="externalLinks/externalLink1.xml"/></Relationships>`);
  parts['xl/externalLinks/externalLink1.xml'] = Buffer.from(`<externalLink xmlns="${sheet}" xmlns:r="${r}"><externalBook r:id="rId1"/></externalLink>`);
  parts['xl/externalLinks/_rels/externalLink1.xml.rels'] = Buffer.from(
    `<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${r}/externalLinkPath" Target="https://example.invalid/private.xlsx" TargetMode="External"/></Relationships>`);
  amend('xl/worksheets/sheet1.xml', '100+200', '[1]Private!A1');
  return zipSync(parts);
}

function semanticOfficeFixtures(originals) {
  const complete = 'Document processing is complete.';
  const received = 'The recipient confirmed receipt.';
  const hidden = 'Document processing was declined.';
  const [xlsx, pptx, odf] = originals.map(bytes => unzipSync(bytes));
  const edit = (parts, name, replace) => { parts[name] = Buffer.from(replace(Buffer.from(parts[name]).toString('utf8'))); };
  edit(xlsx, 'xl/worksheets/sheet1.xml', text => text.replace('width="36"', 'width="46"').replace('VISIBLE SHEET ONE</t>', `${complete}</t>`));
  edit(xlsx, 'xl/worksheets/sheet2.xml', text => text.replace('HIDDEN WORKSHEET CANARY', hidden));
  edit(xlsx, 'xl/worksheets/sheet3.xml', text => text.replace('<sheetData>', '<cols><col min="1" max="1" width="46" customWidth="1"/></cols><sheetData>')
    .replace('VISIBLE TWO', received));
  edit(pptx, 'ppt/slides/slide1.xml', text => text.replace('VISIBLE SLIDE ONE', complete));
  edit(pptx, 'ppt/slides/slide2.xml', text => text.replace('HIDDEN SLIDE CANARY', hidden));
  edit(pptx, 'ppt/slides/slide3.xml', text => text.replace('VISIBLE SLIDE TWO', received));
  edit(odf, 'content.xml', text => text.replace('ODT PAGE ONE ', complete).replace('ODT PAGE TWO', received));
  return { '01-facts.xlsx': zipSync(xlsx), '02-facts.pptx': zipSync(pptx),
    '03-facts.odt': zipSync({ ...odf, mimetype: [odf.mimetype, { level: 0 }] }) };
}

async function cleanerGraph(input, mode, folder, row) {
  await mkdir(path.join(project, folder));
  const cleaner = await portal('metadata-cleaner', `Cleaner ${folder}`, 350, row,
    { config: { cleanerOptionsSchemaVersion: 2, mode } });
  const saver = await portal('saver', `Saver ${folder}`, 700, row, { config: { folder, requireVerification: true,
    policyId: 'privacy.strict-raster.v1', policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' } });
  await connect(input, 'files', cleaner, 'files');
  await connect(cleaner, 'files', saver, 'files');
  await connect(cleaner, 'signal', saver, 'trigger');
  return cleaner;
}

async function request(command) {
  const response = await core.request(command);
  assert(response.ok, JSON.stringify(response.error));
  return response.value;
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
async function connect(node, output, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: node, portId: output }, target: { nodeId: target, portId: input } });
}
function tool(binary, args, options = {}) {
  const result = spawnSync(binary, args, { windowsHide: true, timeout: 30_000, ...options });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}
function text(filename) {
  return tool(python, ['-c', 'import pdfplumber,sys\nwith pdfplumber.open(sys.argv[1]) as doc:\n print("\\n".join(page.extract_text() or "" for page in doc.pages))', filename], { encoding: 'utf8' });
}
async function approvedPixels(image) {
  const { width, height, rgb } = await image.evaluate(img => {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(img, 0, 0);
    const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const pixels = new Uint8Array(canvas.width * canvas.height * 3);
    for (let offset = 0, result = 0; offset < rgba.length; offset += 4, result += 3) {
      pixels[result] = rgba[offset]; pixels[result + 1] = rgba[offset + 1]; pixels[result + 2] = rgba[offset + 2];
    }
    return { width: canvas.width, height: canvas.height, rgb: pixels.toBase64() };
  });
  return { width, height, pixelSha256: digest(Buffer.from(rgb, 'base64')) };
}

try {
  const released = slot && releasedOfficeRuntime(path.join(slot, 'resources'));
  if (slot) assert(released, 'The authenticated Office runtime is installed');
  const runtime = released ? released.sha256 : officeRuntimeDigest();
  const docker = path.join(process.env.ProgramFiles, 'Docker', 'Docker', 'resources', 'bin', 'docker.exe');
  const imagePresent = id => spawnSync(docker, ['--host', 'npipe:////./pipe/dockerDesktopLinuxEngine', 'image', 'inspect', `sha256:${id}`],
    { windowsHide: true, stdio: 'ignore', timeout: 5_000 }).status === 0;
  const cold = released && process.env.FORGE_TEST_OFFICE_COLD === '1';
  if (cold) assert(!released.imageIds.some(imagePresent), 'The signed image must be absent before its first installed use');
  if (!slot) {
    const image = process.env.FORGE_PRIVACY_OFFICE_IMAGE_ID;
    delete process.env.FORGE_PRIVACY_OFFICE_IMAGE_ID;
    try { assert.throws(officeRuntimeDigest, { code: 'REDACTION_OFFICE_RUNTIME_UNAVAILABLE' }); }
    finally { process.env.FORGE_PRIVACY_OFFICE_IMAGE_ID = image; }
  }
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const folder of [sources, path.join(project, 'unsafe'), path.join(project, 'released')]) await mkdir(folder);
  await writeFile(path.join(sources, names[0]), workbook());
  tool(python, ['-c', `from pptx import Presentation
from pptx.util import Inches,Pt
import sys
doc=Presentation()
for i,label in enumerate(['VISIBLE SLIDE ONE','HIDDEN SLIDE CANARY','VISIBLE SLIDE TWO']):
 slide=doc.slides.add_slide(doc.slide_layouts[6])
 text=slide.shapes.add_textbox(Inches(0.8),Inches(0.8),Inches(6),Inches(1)).text_frame.paragraphs[0].add_run()
 text.text=label
 text.font.name='Liberation Sans'
 text.font.size=Pt(24)
 if i==1: slide._element.set('show','0')
 slide.notes_slide.notes_text_frame.text='SPEAKER NOTES CANARY'
doc.save(sys.argv[1])`, path.join(sources, names[1])]);
  await writeFile(path.join(sources, names[2]), odt());
  await writeFile(path.join(project, 'unsafe', 'missing-cache.xlsx'), workbook(false));
  await writeFile(path.join(project, 'unsafe', 'external-reference.odt'), odt({ external: true }));
  const originals = await Promise.all(names.map(name => readFile(path.join(sources, name))));
  const input = await portal('directory', 'Office files', 0, 30, { folder: ['sources'] });
  const rejected = await portal('directory', 'Unreviewable Office files', 0, 340, { folder: ['unsafe'] });
  const node = await portal('content-redaction', 'Content Redaction', 350, 30);
  const negative = await portal('content-redaction', 'Blocked Office input', 350, 340);
  const saver = await portal('saver', 'Verified Saver', 700, 30, { config: { folder: 'released', requireVerification: true,
    policyId: 'privacy.strict-raster.v1', policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' } });
  await connect(input, 'files', node, 'files');
  await connect(rejected, 'files', negative, 'files');
  await connect(node, 'files', saver, 'files');
  await connect(node, 'signal', saver, 'trigger');
  const { files: blocked } = await request({ kind: 'redactionInputs', targetId: negative });
  for (const file of blocked) {
    const reply = await core.request({ kind: 'stageRedactionDocument', targetId: negative, sourceVersion: file.sourceVersion,
      destination: path.join(run, 'must-not-stage') });
    assert.equal(reply.error?.code,
      file.format === 'xlsx' ? 'REDACTION_FORMULA_REVIEW_REQUIRED' : 'REDACTION_OFFICE_UNSUPPORTED', JSON.stringify(reply));
  }
  assert(!(await readdir(run)).includes('must-not-stage'));
  const { files: inputs } = await request({ kind: 'redactionInputs', targetId: node });
  assert.deepEqual(inputs.map(input => input.format), ['xlsx', 'pptx', 'odt']);
  for (const input of inputs) {
    const temporary = path.join(run, `staged.${input.format}`);
    const staged = await request({ kind: 'stageRedactionDocument', targetId: node, sourceVersion: input.sourceVersion, destination: temporary });
    const bytes = await readFile(temporary);
    assert.equal(digest(bytes), staged.stagedSha256 ?? staged.sha256);
    if (input.format === 'xlsx') {
      assert.deepEqual(staged.expectedSheets, ['Public first', 'Public second']);
      const parts = unzipSync(bytes);
      assert(!parts['xl/worksheets/sheet2.xml'] && !parts['xl/worksheets/sheet4.xml']);
      const cells = Buffer.from(parts['xl/worksheets/sheet1.xml']).toString('utf8');
      assert(!cells.includes('<f>') && cells.includes('314159') && cells.includes('STORED FORMULA TEXT'));
    }
    if (input.format === 'pptx') {
      assert(!Object.keys(unzipSync(bytes)).some(name => /printerSettings|docProps\/thumbnail/.test(name)));
    }
    if (slot) continue;
    const preview = path.join(run, `renderer-${input.format}.pdf`);
    await renderOfficeInContainer(input.format, bytes, preview, runtime);
    const pages = (await PDFDocument.load(await readFile(preview), { updateMetadata: false })).getPageCount();
    assert.equal(pages, expectedPages[input.format], input.format);
    const visible = text(preview);
    if (input.format === 'xlsx') {
      for (const marker of ['VISIBLE SHEET ONE', 'VISIBLE SHEET ONE CONTINUED', 'VISIBLE TWO', '314159', 'STORED FORMULA TEXT']) assert(visible.includes(marker), visible);
      assert(!visible.includes('HIDDEN') && !visible.includes('Recalculate me'));
    }
    if (input.format === 'pptx') {
      assert(visible.includes('VISIBLE SLIDE ONE') && visible.includes('VISIBLE SLIDE TWO'), visible);
      assert(!visible.includes('HIDDEN') && !visible.includes('SPEAKER NOTES'));
    }
    if (input.format === 'odt') assert(visible.includes('ODT PAGE ONE') && visible.includes('ODT PAGE TWO'), visible);
  }
  if (!slot) console.log('Native previews satisfy the sheet, slide and Writer page inventories.');

  const fixtures = {
    '01-reviewed.docx': wordFixture({ reviewed: true }),
    '02-final.docx': wordFixture(),
    '03-workbook.xlsx': originals[0],
    '04-slides.pptx': originals[1],
    '05-pages.odt': originals[2],
    '06-text.txt': Buffer.from('Hello from a UTF-16 document.\r\nLiteral text.\t123', 'utf16le'),
    '07-markdown.md': Buffer.from('# literal Markdown\n<img src="https://example.invalid/never">'),
    '08-values.csv': Buffer.from('name,value\nx,=SUM(1;2)'),
    '09-values.tsv': Buffer.from('name\tvalue\nx\t@FORMULA(1)'),
    '10-values.json': Buffer.from('{"unsafe":"<script>literal marker</script>"}'),
    '11-embedded-preview.docx': wordFixture({ reviewed: true, picture: 'saved' }),
    '12-reference-picture.docx': wordFixture({ picture: 'drawing' }),
  };
  fixtures['06-text.txt'] = Buffer.concat([Buffer.from([0xff, 0xfe]), fixtures['06-text.txt']]);
  const blockedFixtures = {
    '01-visible.txt': Buffer.from('one successful file'),
    '02-active-object.docx': wordFixture({ reviewed: true, visibleObject: true }),
    '03-unknown-cache.xlsx': workbook(false),
    '04-external-formula.xlsx': externalWorkbook(),
    '05-cropped-preview.docx': wordFixture({ reviewed: true, picture: 'cropped' }),
    '06-wrong-preview-type.docx': wordFixture({ reviewed: true, picture: 'wrong-type' }),
  };
  for (const [folder, files] of [['cleaner-input', fixtures], ['cleaner-limited', blockedFixtures]]) {
    await mkdir(path.join(project, folder));
    for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(project, folder, name), bytes);
  }
  const goodInput = await portal('directory', 'Cleaner documents', 0, 650, { folder: ['cleaner-input'] });
  const badInput = await portal('directory', 'Some documents need review', 0, 970, { folder: ['cleaner-limited'] });
  const safe = await cleanerGraph(goodInput, 'safe', 'cleaner-safe', 650);
  const strict = await cleanerGraph(goodInput, 'uncompromising', 'cleaner-strict', 810);
  const limited = await cleanerGraph(badInput, 'uncompromising', 'cleaner-partial', 970);
  const documentInput = async (node, name) => {
    const graph = (await request({ kind: 'view' })).space;
    const linkId = graph.links.find(link => link.target.nodeId === node && link.target.portId === 'files').id;
    const assets = await request({ kind: 'linkedAssets', targetId: node, linkId, offset: 0, limit: 100 });
    const file = assets.items.find(item => item.name === name || item.relativePath?.at(-1) === name);
    assert(file, `File ${name} was not listed: ${JSON.stringify(assets.items)}`);
    return file.versionId;
  };
  const stagedWord = path.join(run, 'cleaner-staged.docx');
  const snapshot = await request({ kind: 'stageCleanerDocument', targetId: safe,
    sourceVersion: await documentInput(safe, '01-reviewed.docx'), destination: stagedWord });
  const stagedWordBytes = await readFile(stagedWord);
  assert.equal(snapshot.sha256, digest(fixtures['01-reviewed.docx']));
  assert.equal(snapshot.stagedSha256, digest(stagedWordBytes));
  const wordParts = unzipSync(stagedWordBytes);
  assert(!wordParts['word/comments.xml'] && !wordParts['word/embeddings/sheet.xlsx']);
  const wordText = Buffer.from(wordParts['word/document.xml']).toString();
  assert(wordText.includes('VISIBLE WORD FINAL') && !/PRIVATE|w:ins\b|w:del\b|w:comment\w+/u.test(wordText));
  const embeddedPath = path.join(run, 'cleaner-staged-embedded.docx');
  const embedded = await request({ kind: 'stageCleanerDocument', targetId: safe,
    sourceVersion: await documentInput(safe, '11-embedded-preview.docx'), destination: embeddedPath });
  const embeddedBytes = await readFile(embeddedPath);
  assert.equal(embedded.sha256, digest(fixtures['11-embedded-preview.docx']));
  assert.equal(embedded.stagedSha256, digest(embeddedBytes));
  const embeddedParts = unzipSync(embeddedBytes);
  assert.deepEqual(Buffer.from(embeddedParts['word/media/saved-worksheet.png']), savedWorksheetPicture);
  assert(!Object.keys(embeddedParts).some(name => /comments|embeddings/u.test(name)));
  const stagedXml = Buffer.from(embeddedParts['word/document.xml']).toString();
  assert.match(stagedXml, /<wp:extent cx="1524000" cy="889000"\/>/u);
  assert(!/w:object|OLEObject|PRIVATE/u.test(stagedXml));
  assert(!Buffer.from(embeddedParts['word/_rels/document.xml.rels']).includes('rId7'));
  for (const [name, reason] of [['02-active-object.docx', 'REDACTION_OFFICE_UNSUPPORTED'],
    ['03-unknown-cache.xlsx', 'REDACTION_FORMULA_REVIEW_REQUIRED'], ['04-external-formula.xlsx', 'REDACTION_OFFICE_UNSUPPORTED'],
    ['05-cropped-preview.docx', 'REDACTION_OFFICE_UNSUPPORTED'], ['06-wrong-preview-type.docx', 'REDACTION_OFFICE_UNSUPPORTED']]) {
    const reply = await core.request({ kind: 'stageCleanerDocument', targetId: limited,
      sourceVersion: await documentInput(limited, name), destination: path.join(run, 'cleaner-must-not-stage') });
    assert.equal(reply.error?.code, reason, JSON.stringify(reply));
  }
  let semantic;
  let semanticFixtures;
  if (process.env.FORGE_TEST_OFFICE_SEMANTIC === '1') {
    await mkdir(path.join(project, 'semantic-files'));
    await mkdir(path.join(project, 'semantic-release'));
    semanticFixtures = semanticOfficeFixtures(originals);
    for (const [name, bytes] of Object.entries(semanticFixtures)) await writeFile(path.join(project, 'semantic-files', name), bytes);
    const semanticInput = await portal('directory', 'Office facts', 0, 1210, { folder: ['semantic-files'] });
    semantic = await portal('semantic-deidentification', 'Semantic Office files', 350, 1210);
    const semanticSaver = await portal('saver', 'Semantic Office Saver', 700, 1210, { config: {
      folder: 'semantic-release', requireVerification: true, policyId: 'privacy.strict-raster.v1',
      policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6',
    } });
    await connect(semanticInput, 'files', semantic, 'files');
    await connect(semantic, 'files', semanticSaver, 'files');
    await connect(semantic, 'signal', semanticSaver, 'trigger');
    const missing = await request({ kind: 'semanticVisualInputs', targetId: semantic });
    assert.equal(missing.length, 3);
    const staged = await request({ kind: 'stageSemanticVisual', targetId: semantic, sourceVersion: missing[1],
      destination: path.join(run, 'semantic-slides.snapshot') });
    assert.equal(staged.expectedPages, 2);
    const forged = await core.request({ kind: 'recordSemanticVisual', targetId: semantic, sourceVersion: missing[1], result: {
      profile: 'visible-rgb-v1/tesseract-7.0.0/tessdata-fast-4.1.0/eng+rus', sha256: staged.sha256, pageCount: 1,
      pages: [{ number: 1, width: 10, height: 10, pixelSha256: '2'.repeat(64), nativeTextDiffers: false, lines: [] }],
      office: { stagedSha256: staged.stagedSha256 ?? staged.sha256, runtimeSha256: runtime },
    } });
    assert.equal(forged.error?.code, 'SEMANTIC_OCR_INCOMPLETE');
  }
  core.close();

  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation, FORGE_PRIVACY_OFFICE_IMAGE_ID: 'sha256:' + '0'.repeat(64) } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    } });
  const page = await app.firstWindow();
  const win = await app.browserWindow(page);
  await win.evaluate(window => { window.show(); window.webContents.setBackgroundThrottling(false); });
  await win.dispose();
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await page.getByRole('article', { name: 'Content Redaction', exact: true }).dblclick();
  const editor = page.getByRole('region', { name: 'Content Redaction review' });
  const canvas = editor.getByTestId('redaction-canvas');
  const preview = editor.getByRole('button', { name: 'Preview final' });
  const approve = editor.getByRole('button', { name: 'Approve final preview' });
  const go = editor.getByRole('button', { name: 'Run verified redaction' });
  const approved = [];
  for (const { format } of inputs) {
    await editor.getByRole('button', { name: new RegExp(`\\b${format.toUpperCase()}\\b`) }).click();
    const pages = [];
    for (let number = 1; number <= expectedPages[format]; number++) {
      const button = editor.getByRole('button', { name: `Page ${number} Needs review` });
      await expect(button).toBeVisible({ timeout: 30_000 });
      if (number !== 1) await button.click();
      await expect(preview).toBeEnabled({ timeout: 30_000 });
      if (number === 1 && format === 'pptx') {
        const box = await canvas.boundingBox();
        assert(box);
        await page.mouse.move(box.x + box.width * 0.04, box.y + box.height * 0.05);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.66, box.y + box.height * 0.24, { steps: 6 });
        await page.mouse.up();
        await expect(editor.getByRole('heading', { name: '1 mask' })).toBeVisible();
      }
      await preview.click();
      await expect(approve).toBeEnabled({ timeout: 30_000 });
      pages.push(await approvedPixels(canvas.getByRole('img', { name: 'Final redaction preview' })));
      await approve.click();
      await expect(editor.getByRole('button', { name: `Page ${number} Approved` })).toBeVisible({ timeout: 30_000 });
    }
    approved.push(pages);
  }
  await expect(go).toBeEnabled();
  await go.click();
  const outputs = ['file-0001.pdf', 'file-0002.pdf', 'file-0003.pdf'];
  await expect.poll(() => readdir(published).catch(() => []), { timeout: 60_000 }).toEqual(outputs);
  for (const [index, name] of outputs.entries()) {
    const output = path.join(published, name);
    const bytes = await readFile(output);
    assert.equal(text(output).trim(), '');
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    assert.equal(doc.getPageCount(), expectedPages[inputs[index].format]);
    assert(!bytes.includes('/Outlines') && !bytes.includes('Public first'));
    const expected = doc.getPages().map((page, number) => ({ ...approved[index][number],
      widthMpt: Math.round(page.getWidth() * 1000), heightMpt: Math.round(page.getHeight() * 1000) }));
    const plan = Buffer.from(JSON.stringify(expected));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(plan.length);
    const verified = JSON.parse(tool(executable, ['--verify-privacy-pdf'], { encoding: 'utf8', input: Buffer.concat([length, plan, bytes]) }));
    assert.equal(verified.sha256, digest(bytes));
    assert.deepEqual(verified.pages, expected);
    assert.deepEqual(await readFile(path.join(sources, names[index])), originals[index]);
    tool(process.env.FORGE_TEST_PDFTOPPM ?? 'pdftoppm', ['-r', '96', '-png', output, path.join(run, `published-${inputs[index].format}`)]);
  }
  await page.locator('.plain-header').getByRole('button', { name: 'Back', exact: true }).click();
  const executeCleaner = async nodeId => {
    const result = await page.evaluate(async id => {
      const api = window.forge.project;
      const { space } = (await api.view()).value;
      return api.runWorkflow({ projectId: space.projectId, nodeId: id });
    }, nodeId);
    assert(result.ok, JSON.stringify(result));
    return result.value;
  };
  const wanted = Array.from({ length: Object.keys(fixtures).length }, (_, i) => `file-${String(i + 1).padStart(4, '0')}.pdf`);
  const layouts = [1, 1, 3, 2, 2, 1, 1, 1, 1, 1, 1, 1];
  const release = (folder, name) => path.join(project, folder, 'publication', name);
  for (const [node, folder] of [[safe, 'cleaner-safe'], [strict, 'cleaner-strict']]) {
    const result = await executeCleaner(node);
    assert.equal(result.failed, 0, JSON.stringify(result));
    await expect.poll(() => readdir(release(folder, '')).catch(() => []), { timeout: 60_000 }).toEqual(wanted);
    for (const [index, name] of wanted.entries()) {
      const out = release(folder, name);
      const bytes = await readFile(out);
      const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
      assert.equal(pdf.getPageCount(), layouts[index], name);
      assert.equal(text(out).trim(), '', name);
      for (const tag of ['/Outlines', '/EmbeddedFiles', '/Metadata', '/Annots', '/Font']) assert(!bytes.includes(tag), tag);
      if (folder === 'cleaner-strict') assert.deepEqual(bytes, await readFile(release('cleaner-safe', name)), name);
    }
    assert.deepEqual(await readFile(release(folder, wanted[0])), await readFile(release(folder, wanted[1])));
    await assertSavedPreviewInPdf(await readFile(release(folder, wanted[10])), await readFile(release(folder, wanted[11])));
  }
  const refused = await executeCleaner(limited);
  assert.equal(refused.failed, 1, JSON.stringify(refused));
  const limitedNode = page.locator(`.react-flow__node[data-id="${limited}"]`);
  await expect(limitedNode.getByRole('alert')).toContainText('1 of 6 files cleaned');
  const summary = await page.evaluate(async targetId => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    return api.metadataCleanerStatus({ projectId: space.projectId, targetId });
  }, limited);
  assert(summary.ok, JSON.stringify(summary));
  assert.deepEqual([summary.value.last.cleaned, summary.value.last.failed], [1, 5]);
  await assert.rejects(readdir(release('cleaner-partial', '')), { code: 'ENOENT' });
  for (const [name, bytes] of Object.entries(fixtures)) {
    assert.equal(digest(await readFile(path.join(project, 'cleaner-input', name))), digest(bytes), name);
  }
  if (semantic) {
    const result = await page.evaluate(async targetId => {
      const api = window.forge.project;
      const { space } = (await api.view()).value;
      const selection = { projectId: space.projectId, targetId };
      const review = await api.semanticReview(selection);
      if (!review.ok || review.value.blocked) return { review };
      const approval = { ...selection, riskAccepted: true, approvalToken: review.value.approvalToken };
      const unreviewed = await api.semanticApprove(approval);
      const visible = [];
      for (const source of review.value.sources) {
        for (const page of new Set(source.evidence.map(evidence => evidence.visual?.page).filter(Boolean))) {
          const proof = await api.semanticSourcePage({ ...selection, sourceVersion: source.version, page });
          visible.push({ format: source.format, page, ok: proof.ok, error: proof.error?.code });
        }
      }
      const approved = await api.semanticApprove(approval);
      const released = approved.ok && await api.runWorkflow({ projectId: space.projectId, nodeId: targetId });
      return { review, unreviewed, visible, approved, released };
    }, semantic);
    assert(result.review.ok && !result.review.value.blocked, JSON.stringify(result.review));
    assert.deepEqual(result.review.value.sources.map(source => source.pages.length), [3, 2, 2]);
    for (const source of result.review.value.sources) {
      assert.deepEqual(source.evidence.map(evidence => evidence.fact), [
        { kind: 'processing', value: 'complete' }, { kind: 'receipt', value: true },
      ]);
    }
    assert.equal(result.unreviewed.error?.code, 'SEMANTIC_VISUAL_PAGE_NOT_REVIEWED');
    assert.deepEqual([...new Set(result.visible.map(proof => proof.format))], ['xlsx', 'pptx', 'odt']);
    assert(result.visible.every(proof => proof.ok), JSON.stringify(result.visible));
    assert(result.approved.ok && result.released.ok && !result.released.value.failed, JSON.stringify(result.released ?? result.approved));
    const semanticOutput = release('semantic-release', 'file-0001.pdf');
    await expect.poll(() => readdir(path.dirname(semanticOutput)).catch(() => []), { timeout: 60_000 }).toEqual(['file-0001.pdf']);
    assert.equal(text(semanticOutput).trim(), '');
    for (const [name, bytes] of Object.entries(semanticFixtures)) {
      assert.equal(digest(await readFile(path.join(project, 'semantic-files', name))), digest(bytes));
    }
    console.log('Office Semantic approved only re-rendered facts and published an image-only summary from all three formats.');
  }
  if (released) assert(released.imageIds.some(imagePresent), 'The image used by the installed app is covered by the descriptor');
  console.log(JSON.stringify({ outcome: 'PASS', run, officeRuntime: runtime, formats: inputs.map(item => item.format),
    ...(released ? { packagedRuntime: true, ...(cold ? { coldOfflineImport: true } : {}) } : {}),
    pages: inputs.map(item => expectedPages[item.format]), hiddenSheetsAndCells: 'excluded', cachedCellsOutsidePrintRange: 'preserved', hiddenSlidesAndNotes: 'excluded',
    missingCacheAndExternalLinks: 'refused', originalFiles: 'untouched', exactApprovedPixels: true,
    cleanerModes: ['safe', 'uncompromising'], publishedCleanerPdfs: wanted.length * 2,
    cleanerRemovedReviewAndUnreferencedSpreadsheet: true, samePixelsAsFinalWord: true, cleanerPartialBlockedSignal: true,
    savedWorkbookPreviewMatchesStandaloneImage: true, embeddedWorkbookPayloadExcluded: true }));
} catch (error) {
  if (app) {
    const page = await app.firstWindow().catch(() => undefined);
    if (page) await writeFile(path.join(run, 'workflow-failure.txt'), await page.locator('body').ariaSnapshot()).catch(() => {});
  }
  console.error('Private Office qualification evidence:', run);
  throw error;
} finally {
  core.close();
  await app?.close();
}
