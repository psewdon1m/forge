import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron } from '@playwright/test';
import electron from 'electron';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const exportsDirectory = process.env.FORGE_TEST_METADATA_EXPORTS;
assert(exportsDirectory, 'Set FORGE_TEST_METADATA_EXPORTS to the seven exported fixture folders');
const extensions = ['pdf', 'pdf', 'docx', 'csv', 'jpg', 'raf', 'md'];
const cases = process.argv.slice(2).map(Number);
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const policy = {
  policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6',
};

async function accept(number) {
  const extension = extensions[number - 1];
  assert(extension, 'Choose an acceptance case from 1 to 7');
  const run = await mkdtemp(path.join(qualification, 'privacy-export-' + number + '-'));
  const title = 'Privacy Export ' + number;
  const project = path.join(run, title);
  const core = new CoreClient(executable);
  const outputKind = ['jpg', 'raf'].includes(extension) ? 'png' : 'pdf';
  const paginated = outputKind === 'pdf';
  const checkNativeChain = ['csv', 'md'].includes(extension);
  const masks = [];
  const summary = { number, extension, run, project, masks };
  let app;
  let revision;
  let x = 0;
  console.log('START', number, run);
  async function request(command) {
    const reply = await core.request(command);
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  }
  async function change(change) {
    revision = (await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } })).revision;
  }
  async function portal(type, label, payload = {}) {
    const id = randomUUID();
    const order = x++;
    await change({ kind: 'add', node: { id, label, position: { x: (order % 5) * 340, y: Math.floor(order / 5) * 340 },
      content: { kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload) } } });
    return id;
  }
  const connect = (source, output, target, input) => change({ kind: 'connect', id: randomUUID(),
    source: { nodeId: source, portId: output }, target: { nodeId: target, portId: input } });
  async function sourceTo(source, output, type, label, config = {}) {
    const target = await portal(type, label, { config });
    await connect(source, output, target, 'files');
    return target;
  }
  async function saveBranch(producer, name, trigger = producer) {
    await mkdir(path.join(project, name));
    const datasetFolder = name + '-report';
    await mkdir(path.join(project, datasetFolder));
    const saver = await sourceTo(producer, 'files', 'saver', 'Verified ' + name, { folder: name, requireVerification: true, ...policy });
    await connect(trigger, 'signal', saver, 'trigger');
    const inspector = await portal('metadata', 'Inspect ' + name, { privateData: true });
    await connect(producer, 'files', inspector, 'files');
    const dataset = await portal('dataset', 'Dataset ' + name, { workbook: { title: name, sheets: [] } });
    const reports = await sourceTo(dataset, 'files', 'saver', 'CSV ' + name, { folder: datasetFolder });
    await connect(inspector, 'metadata', dataset, 'data');
    await connect(trigger, 'signal', dataset, 'trigger');
    await connect(dataset, 'signal', reports, 'trigger');
    return { name, inspector, datasetFolder };
  }
  async function resultFile(branch, format) {
    const directory = path.join(project, branch.name, 'publication');
    assert.deepEqual(await readdir(directory), ['file-0001.' + format], branch.name);
    const file = path.join(directory, 'file-0001.' + format);
    const sheets = await readdir(path.join(project, branch.datasetFolder));
    assert.equal(sheets.length, 1, branch.datasetFolder);
    const report = await readFile(path.join(project, branch.datasetFolder, sheets[0]), 'utf8');
    assert.match(report, /"?Summary"?,"?Files inspected"?,"?1"?,/, branch.datasetFolder);
    assert.match(report, /,"?General"?,/, branch.datasetFolder);
    return { name: branch.name, file, digest: hash(await readFile(file)), csvBytes: Buffer.byteLength(report) };
  }
  try {
    await request({ kind: 'createIn', parent: run, title });
    revision = (await request({ kind: 'view' })).revision;
    const original = path.join(exportsDirectory, String(number), 'original');
    const name = (await readdir(original)).find(name => name.toLowerCase().endsWith('.' + extension) && !name.includes('Inspection details'));
    assert(name, 'Missing original fixture');
    await mkdir(path.join(project, 'source'));
    const fixture = path.join(project, 'source', 'input.' + extension);
    await copyFile(path.join(original, name), fixture);
    const originalDigest = hash(await readFile(fixture));
    const input = await portal('directory', 'Source', { folder: ['source'] });
    const production = await portal('signal-button', 'Render known masks and clean');
    const semanticPulse = await portal('signal-button', 'Verify standalone Semantic');
    const redaction = await sourceTo(input, 'files', 'content-redaction', 'Content Redaction');
    const cleaner = (source, mode, label) => sourceTo(source, 'files', 'metadata-cleaner', label, { cleanerOptionsSchemaVersion: 2, mode });
    const safe = await cleaner(input, 'safe', 'Safe');
    const strict = await cleaner(input, 'uncompromising', 'Uncompromising');
    const chained = await cleaner(redaction, 'uncompromising', 'Cleaner after the masked Redaction');
    const standalone = await sourceTo(input, 'files', 'semantic-deidentification', 'Semantic standalone');
    const chainedSemantic = await sourceTo(chained, 'files', 'semantic-deidentification', 'Semantic after masked output');
    const { policy: disclosure } = await request({ kind: 'semanticReview', targetId: standalone });
    for (const id of [standalone, chainedSemantic]) {
      await change({ kind: 'editWorkflow', id, config: { disclosurePolicy: JSON.stringify({
        ...disclosure, purpose: 'publish-no-event', allowedFacts: [],
      }) } });
    }
    for (const target of [redaction, safe, strict]) await connect(production, 'signal', target, 'trigger');
    await connect(redaction, 'signal', chained, 'trigger');
    await connect(chained, 'signal', chainedSemantic, 'trigger');
    await connect(semanticPulse, 'signal', standalone, 'trigger');
    const branches = [
      await saveBranch(redaction, 'redacted'), await saveBranch(safe, 'safe'),
      await saveBranch(strict, 'strict'), await saveBranch(chained, 'masked-cleaned'),
      await saveBranch(chainedSemantic, 'full'), await saveBranch(standalone, 'semantic'),
    ];
    let nativeCleaner;
    let nativeBranch;
    if (checkNativeChain) {
      nativeCleaner = await cleaner(standalone, 'uncompromising', 'Cleaner after native Semantic');
      await connect(standalone, 'signal', nativeCleaner, 'trigger');
      nativeBranch = await saveBranch(nativeCleaner, 'native-full');
    }
    const originalInspector = await portal('metadata', 'Inspect original', { privateData: true });
    await connect(input, 'files', originalInspector, 'files');
    const originalDataset = await portal('dataset', 'Dataset original', { workbook: { title: 'Original', sheets: [] } });
    await mkdir(path.join(project, 'original-report'));
    const originalReports = await sourceTo(originalDataset, 'files', 'saver', 'CSV original', { folder: 'original-report' });
    await connect(originalInspector, 'metadata', originalDataset, 'data');
    await connect(production, 'signal', originalDataset, 'trigger');
    await connect(originalDataset, 'signal', originalReports, 'trigger');
    core.close();

    app = await _electron.launch({ executablePath: electron, args: [root], env: {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    } });
    const window = await app.firstWindow();
    window.setDefaultTimeout(60_000);
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
    await chromeCommand(window, 'File', 'Projects');
    await window.getByRole('button', { name: 'Open project', exact: true }).click();
    await window.getByRole('button', { name: 'Fit all', exact: true }).click();
    const projectId = await window.evaluate(async () => (await window.forge.project.view()).value.space.projectId);
    const call = (method, input) => window.evaluate(([method, input]) => window.forge.project[method](input), [method, { projectId, ...input }]);
    await window.evaluate(() => {
      window.qualificationWorkflow = {};
      window.forge.project.onWorkflow(({ nodeId, status }) => {
        if (nodeId && status) window.qualificationWorkflow[nodeId] = status;
      });
    });
    const { value: { files: [selection] } } = await call('redactionInputs', { targetId: redaction });
    const pages = number === 2 ? [1, 15, 18] : number === 7 ? [1, 9] : [paginated ? 1 : 0];
    for (const page of pages) {
      const target = { targetId: redaction, sourceVersion: selection.sourceVersion, ...(paginated && { page }) };
      const response = await call('redactionPreview', { ...target, regions: [] });
      assert(response.ok, JSON.stringify(response.error));
      const { width, height, draft } = response.value;
      const box = { x0: Math.floor(width * .16), y0: Math.floor(height * .20),
        x1: Math.floor(width * .84), y1: Math.floor(height * .79) };
      const edited = await call('redactionEditDraft', { ...target, draftMode: true,
        revision: draft.revision, binding: draft.binding, action: { kind: 'replace', regions: [box] } });
      assert(edited.ok, JSON.stringify(edited.error));
      masks.push({ page, ...box });
    }
    console.log('DRAFTS', number, masks.length);
    const result = await call('runWorkflow', { nodeId: production });
    const steps = () => window.evaluate(() => window.qualificationWorkflow);
    summary.production = result.ok ? { pulse: result.value.pulse, failed: result.value.failed } : result.error;
    summary.productionSteps = await steps();
    console.log('PIPELINE', number, JSON.stringify(summary.production), summary.productionSteps[chainedSemantic]?.detail);
    summary.outputs = [];
    for (const branch of branches.slice(0, 4)) summary.outputs.push(await resultFile(branch, outputKind));
    assert(result.ok, JSON.stringify(result.error));
    const originalCsvs = await readdir(path.join(project, 'original-report'));
    assert.equal(originalCsvs.length, 1);
    const originalCsv = await readFile(path.join(project, 'original-report', originalCsvs[0]), 'utf8');
    assert.match(originalCsv, /"?Summary"?,"?Files inspected"?,"?1"?,/);
    summary.originalCsvBytes = Buffer.byteLength(originalCsv);
    if (result.value.failed) {
      summary.fullReview = await call('semanticReview', { targetId: chainedSemantic }).then(reply => ({
        blocked: reply.value?.blocked, issue: reply.value?.sources[0]?.issue, error: reply.error,
        pages: reply.value?.sources[0]?.pages?.length,
      }));
    } else {
      summary.outputs.push(await resultFile(branches[4], 'pdf'));
    }

    const independent = await call('runWorkflow', { nodeId: semanticPulse });
    const review = await call('semanticReview', { targetId: standalone });
    summary.semantic = { failed: independent.value?.failed, detail: (await steps())[standalone]?.detail,
      blocked: review.value?.blocked, issue: review.value?.sources[0]?.issue, pages: review.value?.sources[0]?.pages?.length };
    console.log('SEMANTIC', number, JSON.stringify(summary.semantic));
    assert(independent.ok, JSON.stringify(independent.error));
    assert.equal(independent.value.failed, 0, JSON.stringify(summary.semantic));
    const nativeSummary = await resultFile(branches[5], 'pdf');
    summary.outputs.push(nativeSummary);
    if (nativeBranch) {
      assert.equal(summary.semantic.pages, undefined, 'Native Semantic input must not use OCR');
      assert.equal(review.value?.sources[0]?.format, extension);
      assert.equal(review.value?.sources[0]?.coverage, extension === 'csv'
        ? 'Table cells read directly' : 'Markdown body read directly');
      summary.outputs.push(await resultFile(nativeBranch, 'pdf'));
    }
    assert.equal(hash(await readFile(fixture)), originalDigest);

    const db = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'), { readOnly: true });
    try {
      const statement = db.prepare('SELECT receipt FROM privacy_receipts WHERE target_id = ?');
      const receipt = id => JSON.parse(Buffer.from(statement.get(id).receipt).toString('utf8'));
      const [redacted, , , cleaned, full] = summary.outputs;
      const cleanReceipt = receipt(chained);
      assert.equal(receipt(redaction).outputDigest, redacted.digest);
      assert.equal(cleanReceipt.sourceDigest, redacted.digest);
      assert.equal(cleanReceipt.outputDigest, cleaned.digest);
      assert.equal(cleanReceipt.verification, 'Passed');
      assert.equal(cleaned.digest, redacted.digest, 'Cleaner must preserve the already verified masked artifact');
      if (full) {
        const summaryReceipt = receipt(chainedSemantic);
        assert.equal(summaryReceipt.semanticSources[0].sha256, cleaned.digest);
        assert.equal(summaryReceipt.outputDigest, full.digest);
        assert.equal(summaryReceipt.verification, 'Passed');
      }
      const sourceReceipt = receipt(standalone);
      assert.equal(sourceReceipt.sourceDigest, originalDigest);
      assert.equal(sourceReceipt.semanticSources[0].sha256, originalDigest);
      if (nativeCleaner) {
        const final = receipt(nativeCleaner);
        assert.equal(final.sourceDigest, nativeSummary.digest);
        assert.equal(final.outputDigest, summary.outputs.at(-1).digest);
        assert.equal(final.sourceDigest, final.outputDigest);
      }
    } finally { db.close(); }
    assert.equal(result.value.failed, 0, JSON.stringify(summary.fullReview));
  } catch (error) {
    summary.error = error.message;
    throw error;
  } finally {
    core.close();
    await app?.close();
    await writeFile(path.join(run, 'observations.json'), JSON.stringify(summary, null, 2));
  }
}

for (const number of cases.length ? cases : extensions.map((_, index) => index + 1)) {
  try { await accept(number); }
  catch (error) { console.error('FAIL', number, error); process.exitCode = 1; }
}
