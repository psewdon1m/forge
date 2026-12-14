import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from '@playwright/test';
import electron from 'electron';
import { unzipSync, zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-word-metadata-'));
const title = 'Word Metadata Qualification';
const project = path.join(run, title);
const source = path.join(project, 'inputs', 'source.docx');
const external = process.env.FORGE_TEST_METADATA_DOCX;
const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe'));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const metadata = 'PRIVATE_WORD_PACKAGE_METADATA_MARKER';
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const modes = ['redaction', 'safe', 'uncompromising', 'semantic'];
let revision;
let app;

function fixture(bound = false) {
  const documentBody = '<w:p><w:r><w:t>Document processing is complete.</w:t></w:r></w:p>';
  const body = bound
    ? `<w:sdt><w:sdtPr><w:dataBinding w:xpath="/metadata"/></w:sdtPr><w:sdtContent>${documentBody}</w:sdtContent></w:sdt>`
    : documentBody;
  const xml = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Default Extension="jpeg" ContentType="image/jpeg"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
      + '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/></Types>',
    '_rels/.rels': `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="word/document.xml"/>`
      + `<Relationship Id="rId2" Type="${relationships}/metadata/thumbnail" Target="docProps/thumbnail.jpeg"/></Relationships>`,
    'word/document.xml': `<w:document xmlns:w="${word}"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>`
      + '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>',
    'word/stylesWithEffects.xml': `<w:styles xmlns:w="${word}"/>`,
    'word/_rels/document.xml.rels': `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}/customXml" Target="../customXml/item1.xml"/></Relationships>`,
    'customXml/item1.xml': `<metadata>${metadata}</metadata>`,
    'customXml/itemProps1.xml': '<datastore/>',
    'customXml/_rels/item1.xml.rels': `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}/customXmlProps" Target="itemProps1.xml"/></Relationships>`,
    'docProps/thumbnail.jpeg': metadata,
  };
  return zipSync(Object.fromEntries(Object.entries(xml).map(([name, value]) => [name, Buffer.from(value)])));
}

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}

async function change(change) {
  const result = await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } });
  revision = result.revision;
}

async function portal(kind, label, x, y, payload = {}) {
  const id = randomUUID();
  await change({ kind: 'add', node: { id, label, position: { x, y }, content: {
    kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}

async function connect(source, output, target, input) {
  const id = randomUUID();
  await change({ kind: 'connect', id, source: { nodeId: source, portId: output }, target: { nodeId: target, portId: input } });
  return id;
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  await Promise.all(['inputs', 'bound', ...modes].map(folder => mkdir(path.join(project, folder))));
  const bytes = external ? await readFile(external) : fixture();
  await writeFile(source, bytes);
  await writeFile(path.join(project, 'bound', 'bound.docx'), fixture(true));
  const folder = await portal('directory', 'Word source', 0, 0, { folder: ['inputs'] });
  const boundFolder = await portal('directory', 'Bound Word source', 0, 500, { folder: ['bound'] });
  const blocked = await portal('content-redaction', 'Bound Word Redaction', 250, 500);
  const blockedSemantic = await portal('semantic-deidentification', 'Bound Word Semantic', 470, 500);
  await connect(boundFolder, 'files', blocked, 'files');
  await connect(boundFolder, 'files', blockedSemantic, 'files');
  const trigger = await portal('signal-button', 'Run Word workflow', 0, 250);
  const specs = [
    ['content-redaction', {}],
    ['metadata-cleaner', { cleanerOptionsSchemaVersion: 2, mode: 'safe' }],
    ['metadata-cleaner', { cleanerOptionsSchemaVersion: 2, mode: 'uncompromising' }],
    ['semantic-deidentification', {}],
  ];
  let semantic;
  for (const [index, [kind, config]] of specs.entries()) {
    const mode = modes[index];
    const target = await portal(kind, mode, 250, index * 240, { config });
    const linkId = await connect(folder, 'files', target, 'files');
    await connect(trigger, 'signal', target, 'trigger');
    const saver = await portal('saver', 'Publish ' + mode, 500, index * 240, { config: {
      folder: mode, requireVerification: true, policyId: 'privacy.strict-raster.v1',
      policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6',
    } });
    await connect(target, 'files', saver, 'files');
    await connect(target, 'signal', saver, 'trigger');
    if (mode === 'semantic') {
      semantic = await request({ kind: 'semanticReview', targetId: target });
      assert.equal(semantic.sources[0].format, 'docx');
      assert.notEqual(semantic.sources[0].issue, 'DOCX_UNREADABLE');
      if (!external) {
        assert.equal(semantic.sources[0].coverage, 'Final body text');
        assert.equal(semantic.document?.processing, 'complete');
      }
      continue;
    }
    const { items: [input] } = await request({ kind: 'linkedAssets', targetId: target, linkId, offset: 0, limit: 10 });
    const destination = path.join(run, mode + '.docx');
    try {
      const stage = await request({ kind: mode === 'redaction' ? 'stageRedactionDocument' : 'stageCleanerDocument',
        targetId: target, sourceVersion: input.versionId, destination });
      const staged = await readFile(destination);
      assert.equal(stage.sha256, digest(bytes));
      assert.equal(stage.stagedSha256, digest(staged));
      const parts = unzipSync(staged);
      assert(!Object.keys(parts).some(name => name.startsWith('customXml/') || name.startsWith('docProps/thumbnail')));
      assert.deepEqual(Buffer.from(parts['word/document.xml']),
        Buffer.from(unzipSync(bytes)['word/document.xml']), 'Visible document XML must survive');
    } finally { await unlink(destination).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  }
  const { files: [boundSource] } = await request({ kind: 'redactionInputs', targetId: blocked });
  const refusal = await core.request({ kind: 'stageRedactionDocument', targetId: blocked, sourceVersion: boundSource.sourceVersion,
    destination: path.join(run, 'blocked.docx') });
  assert.equal(refusal.error?.code, 'REDACTION_OFFICE_UNSUPPORTED');
  assert.equal((await request({ kind: 'semanticReview', targetId: blockedSemantic })).blocked, 'DOCX_UNREADABLE');
  let chainCleaner;
  if (!external && process.env.FORGE_OBJECT_RUNTIME) {
    await mkdir(path.join(project, 'chained'));
    const cleaner = await portal('metadata-cleaner', 'Chain Cleaner', 250, 1020, { config: {
      cleanerOptionsSchemaVersion: 2, mode: 'uncompromising',
    } });
    const semantic = await portal('semantic-deidentification', 'Chain Semantic', 510, 1020);
    const saver = await portal('saver', 'Chain Saver', 760, 1020, { config: {
      folder: 'chained', requireVerification: true, policyId: 'privacy.strict-raster.v1',
      policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6',
    } });
    await connect(folder, 'files', cleaner, 'files');
    const reverse = await connect(semantic, 'files', cleaner, 'files');
    await connect(semantic, 'files', saver, 'files');
    await connect(semantic, 'signal', saver, 'trigger');
    const cyclic = await core.request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(),
      change: { kind: 'connect', id: randomUUID(), source: { nodeId: cleaner, portId: 'signal' },
        target: { nodeId: semantic, portId: 'trigger' } } } });
    assert.equal(cyclic.error?.code, 'LINK_CYCLE');
    assert.equal((await request({ kind: 'view' })).revision, revision);
    await change({ kind: 'disconnect', id: reverse });
    await connect(cleaner, 'signal', semantic, 'trigger');
    await connect(cleaner, 'files', semantic, 'files');
    chainCleaner = cleaner;
  }
  core.close();

  app = await _electron.launch({ executablePath: electron, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
  } });
  const page = await app.firstWindow();
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const started = Date.now();
  const execute = node => page.evaluate(async nodeId => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    return api.runWorkflow({ projectId: space.projectId, nodeId });
  }, node);
  let result = await execute(trigger);
  for (let attempt = 0; result.error?.code === 'PROJECT_BUSY' && attempt < 20; attempt++) {
    await delay(100);
    result = await execute(trigger);
  }
  assert(result.ok, JSON.stringify(result.error));
  const expected = semantic.blocked ? modes.slice(0, -1) : modes;
  const publications = {};
  for (const mode of expected) {
    const directory = path.join(project, mode, 'publication');
    assert.deepEqual(await readdir(directory), ['file-0001.pdf'], mode);
    const output = await readFile(path.join(directory, 'file-0001.pdf'));
    assert(!output.includes(metadata));
    publications[mode] = { pages: (await PDFDocument.load(output)).getPageCount(), bytes: output.length };
  }
  if (semantic.blocked) await assert.rejects(readdir(path.join(project, 'semantic', 'publication')), { code: 'ENOENT' });
  assert.equal(result.value.success, expected.length * 2);
  assert.equal(result.value.failed, semantic.blocked ? 1 : 0);
  assert.equal(digest(await readFile(source)), digest(bytes));
  if (chainCleaner) {
    const chained = await execute(chainCleaner);
    assert(chained.ok, JSON.stringify(chained.error));
    assert.deepEqual([chained.value.success, chained.value.failed], [3, 0]);
    assert.deepEqual(await readdir(path.join(project, 'chained', 'publication')), ['file-0001.pdf']);
  }
  const observed = { outcome: 'PASS', run, external: Boolean(external), publications,
    semantic: semantic.blocked ?? 'Verified and published', boundMetadataRejected: true,
    cleanerSignalVerified: Boolean(chainCleaner), elapsedMs: Date.now() - started };
  await writeFile(path.join(run, 'observed.json'), JSON.stringify(observed, null, 2));
  console.log(JSON.stringify(observed));
} finally {
  core.close();
  await app?.close();
  if (external) {
    await unlink(source).catch(error => { if (error.code !== 'ENOENT') throw error; });
    for (const mode of modes) await unlink(path.join(project, mode, 'publication', 'file-0001.pdf'))
      .catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}
