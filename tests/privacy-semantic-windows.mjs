import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-semantic-'));
const title = 'Semantic privacy qualification';
const project = path.join(run, title);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const policy = { requireVerification: true, policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' };
const canaries = ['PRIVATE_CONTEXT_19', 'PRIVATE_CONTEXT_4388', 'PRIVATE_COMMENT_SECRET', 'PRIVATE_DELETED_WORD_TEXT'];
const core = new CoreClient(executable);
let revision;
let app;

const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function docx(statement, email) {
  const body = `<w:document xmlns:w="${wordNamespace}"><w:body><w:p><w:r><w:t>${statement}</w:t></w:r></w:p>
    <w:p><w:r><w:t>${email}</w:t></w:r></w:p><w:p><w:del w:id="14"><w:r><w:delText>${canaries[3]} Обработка документа отклонена.</w:delText></w:r></w:del></w:p></w:body></w:document>`;
  const comments = `<w:comments xmlns:w="${wordNamespace}"><w:comment w:id="1"><w:p><w:r><w:t>${canaries[2]} Обработка документа отклонена.</w:t></w:r></w:p></w:comment></w:comments>`;
  return zipSync({ '[Content_Types].xml': Buffer.from('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    'word/document.xml': Buffer.from(body), 'word/comments.xml': Buffer.from(comments) });
}

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } })).revision;
}
async function portal(type, label, x, y, options = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x, y }, content: {
    kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(options),
  } } });
  return id;
}
async function wire(node, port, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: node, portId: port }, target: { nodeId: target, portId: input } });
}
async function semanticSource(folder, label, row, settings = {}) {
  const dir = await portal('directory', `${label} inputs`, 0, row, { folder: [folder] });
  const node = await portal('semantic-deidentification', label, 345, row, settings);
  await wire(dir, 'files', node, 'files');
  return node;
}
async function saver(node, label, folder, row) {
  const id = await portal('saver', label, 690, row, { config: { ...policy, folder } });
  await wire(node, 'files', id, 'files');
  await wire(node, 'signal', id, 'trigger');
  return id;
}
async function pixels(image) {
  const capture = await image.evaluate(img => {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const rgb = new Uint8Array(canvas.width * canvas.height * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      rgb[j] = rgba[i]; rgb[j + 1] = rgba[i + 1]; rgb[j + 2] = rgba[i + 2];
    }
    return { width: canvas.width, height: canvas.height, rgb: rgb.toBase64() };
  });
  return { width: capture.width, height: capture.height, pixelSha256: digest(Buffer.from(capture.rgb, 'base64')) };
}
async function verifyPdf(bytes, approved) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  assert.equal(document.getPageCount(), 1);
  const { width, height } = document.getPage(0).getSize();
  const geometry = { ...approved, widthMpt: Math.round(width * 1000), heightMpt: Math.round(height * 1000) };
  const plan = Buffer.from(JSON.stringify([geometry]));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(plan.length);
  const result = spawnSync(executable, ['--verify-privacy-pdf'], { input: Buffer.concat([length, plan, bytes]),
    encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).sha256, digest(bytes));
  for (const canary of canaries) assert(!bytes.includes(canary));
  assert(!bytes.includes('/ActualText') && !bytes.includes('/Author') && !bytes.includes('/Font') && !bytes.includes('/Metadata'));
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  async function createFolder(folder, files = {}) {
    await mkdir(path.join(project, folder));
    for (const [file, bytes] of Object.entries(files)) await writeFile(path.join(project, folder, file), bytes);
  }
  await createFolder('first', {
    '01-status.txt': `Получатель Иванов подтвердил получение документа.\nЕдинственный сотрудник: ${canaries[0]} person19@example.invalid`,
    '02-known.json': JSON.stringify({ processingStatus: 'complete', privateName: 'Иванов' }),
    '03-body.docx': docx('Обработка документа завершена.', 'person19@example.invalid'),
  });
  await createFolder('second', {
    '01-status.txt': `Получатель Александрова подтвердила получение документа.\n${canaries[1]} private-a private-b private-c private-d\nperson43@example.invalid`,
    '02-known.json': JSON.stringify({ processingStatus: 'complete', privateName: 'Александрова', sourceIds: [0, 1, 2, 3, 4] }),
    '03-body.docx': docx('Обработка документа завершена.', 'person43@example.invalid'),
  });
  await createFolder('unknown', { '01-uncovered.txt': '受領を確認した。' });
  await createFolder('ambiguous', { '01-text.txt': 'Did Alice confirm receipt? If processing is complete, proceed.\n«В примере.\nОбработка документа завершена.\nКонец цитаты».\n```\nProcessing is complete.\n```' });
  await createFolder('contradictory', { '01-text.txt': 'Обработка документа завершена. Обработка документа не завершена.' });
  await createFolder('english', { '01-text.txt': 'The recipient confirmed receipt. Document processing is complete.' });
  await createFolder('public-first');
  await createFolder('public-second');
  await createFolder('public-english');
  await createFolder('stale');
  const first = await semanticSource('first', 'Semantic first', 15);
  const second = await semanticSource('second', 'Semantic second', 325);
  const unknown = await semanticSource('unknown', 'Unknown language', 640);
  const ambiguous = await semanticSource('ambiguous', 'Unconfirmed claims', 910);
  const contradictory = await semanticSource('contradictory', 'Contradictory status', 1180);
  const firstReview = await request({ kind: 'semanticReview', targetId: first });
  const secondReview = await request({ kind: 'semanticReview', targetId: second });
  assert.deepEqual(firstReview.document, secondReview.document);
  assert.deepEqual(firstReview.document, { language: 'ru', processing: 'complete', receiptConfirmed: true, removedSection: false });
  assert.equal(firstReview.linkIndicators, 1);
  assert.equal(firstReview.rareRole, true);
  assert.equal(firstReview.sources[2].evidence.length, 1);
  assert(!JSON.stringify(firstReview).includes(canaries[2]) && !JSON.stringify(firstReview).includes(canaries[3]));
  assert.equal((await request({ kind: 'semanticReview', targetId: unknown })).blocked, 'UNSUPPORTED_LANGUAGE_FOR_VERIFIED_SEMANTIC_RELEASE');
  assert.equal((await request({ kind: 'semanticReview', targetId: ambiguous })).blocked, 'UNSUPPORTED_CLAIM');
  assert.equal((await request({ kind: 'semanticReview', targetId: contradictory })).blocked, 'UNSUPPORTED_CLAIM');
  assert.equal((await core.request({ kind: 'semanticReleaseWork', targetId: first })).error?.code, 'SEMANTIC_REVIEW_REQUIRED');
  const english = await semanticSource('english', 'Semantic English', 1740,
    { config: { disclosurePolicy: JSON.stringify({ ...firstReview.policy, outputLanguage: 'en' }) } });
  assert.deepEqual((await request({ kind: 'semanticReview', targetId: english })).document,
    { language: 'en', processing: 'complete', receiptConfirmed: true, removedSection: false });
  const forbiddenPolicy = { ...firstReview.policy, recipientKnowledgeModel: 'known-background-facts', knownBackgroundFacts: ['unique-receipt'] };
  const known = await semanticSource('first', 'Known unique receipt', 1450,
    { config: { disclosurePolicy: JSON.stringify(forbiddenPolicy) } });
  assert.equal((await request({ kind: 'semanticReview', targetId: known })).blocked, 'SEMANTIC_LINKABILITY');
  const noEvent = { ...firstReview.policy, purpose: 'publish-no-event', allowedFacts: [] };
  const configureKnown = policy => apply({ kind: 'editWorkflow', id: known, config: { disclosurePolicy: JSON.stringify(policy) } });
  await configureKnown(noEvent);
  assert.deepEqual((await request({ kind: 'semanticReview', targetId: known })).document,
    { language: 'ru', processing: null, receiptConfirmed: false, removedSection: false });
  await configureKnown({ ...noEvent, placeholder: { ...noEvent.placeholder, scope: 'section-if-needed' } });
  assert.deepEqual((await request({ kind: 'semanticReview', targetId: known })).document,
    { language: 'ru', processing: null, receiptConfirmed: false, removedSection: true });
  const unsupportedPolicy = { ...firstReview.policy, requireHumanApproval: false };
  const changed = await core.request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision,
    change: { kind: 'editWorkflow', id: first, config: { disclosurePolicy: JSON.stringify(unsupportedPolicy) } } } });
  assert.equal(changed.error?.code, 'POLICY_UNSUPPORTED');
  const firstSaver = await saver(first, 'First release', 'public-first', 15);
  await saver(second, 'Second release', 'public-second', 325);
  await saver(english, 'English release', 'public-english', 1740);
  const signal = await portal('signal-button', 'Try unapproved release', 0, -200);
  await wire(signal, 'signal', first, 'trigger');
  console.log('Policy, private source inventory, contradictory assertions and known recipient risk checks passed.');
  core.close();

  app = await _electron.launch({ executablePath: electron, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
  } });
  const page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(win => { win.show(); win.webContents.setBackgroundThrottling(false); });
  await window.dispose();
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await page.getByRole('article', { name: 'Try unapproved release', exact: true }).getByRole('button', { name: 'Send signal' }).click();
  await expect(page.getByRole('article', { name: 'Semantic first', exact: true })).toContainText(/approve the new document/i);
  await assert.rejects(readdir(path.join(project, 'public-first', 'publication')), { code: 'ENOENT' });

  const published = [];
  for (const [index, [label, folder]] of [['Semantic first', 'public-first'], ['Semantic second', 'public-second'], ['Semantic English', 'public-english']].entries()) {
    await page.getByRole('article', { name: label, exact: true }).dblclick();
    const editor = page.getByRole('region', { name: 'Semantic De-identification review' });
    const preview = editor.getByRole('img', { name: 'Final public summary' });
    const go = editor.getByRole('button', { name: 'Run verified de-identification' });
    await expect(preview).toBeVisible();
    await expect(go).toBeDisabled();
    if (index === 0) {
      await expect(editor.getByText('Possible links across sources were found.', { exact: false })).toBeVisible();
      await expect(editor.getByText('The source describes a unique role.', { exact: false })).toBeVisible();
    }
    const approved = await pixels(preview);
    const previewBytes = await preview.getAttribute('src');
    await writeFile(path.join(run, `${folder}-preview.png`), Buffer.from(previewBytes.split(',')[1], 'base64'));
    await editor.getByLabel('I reviewed the allowed facts and residual inference risk.').check();
    await editor.getByRole('button', { name: 'Approve public summary' }).click();
    await expect(go).toBeEnabled();
    await go.click();
    const destination = path.join(project, folder, 'publication');
    await expect.poll(() => readdir(destination).catch(() => []), { timeout: 45_000 }).toEqual(['file-0001.pdf']);
    const bytes = await readFile(path.join(destination, 'file-0001.pdf'));
    await verifyPdf(bytes, approved);
    published.push(bytes);
    await page.locator('.plain-header').getByRole('button', { name: 'Back', exact: true }).click();
  }
  assert.deepEqual(published[0], published[1]);
  assert.notDeepEqual(published[0], published[2]);
  const db = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'), { readOnly: true });
  let receipt;
  try {
    const row = db.prepare('SELECT receipt FROM privacy_receipts WHERE target_id = ?').get(first);
    receipt = JSON.parse(Buffer.from(row.receipt));
    assert.equal(receipt.semanticSources.length, 3);
    assert.equal(receipt.semanticSources[0].sha256, receipt.sourceDigest);
  } finally { db.close(); }
  const firstSources = path.join(project, 'first');
  for (const name of ['01-status.txt', '02-known.json']) {
    const filename = path.join(firstSources, name);
    const original = await readFile(filename);
    if (digest(original) === receipt.sourceDigest) continue;
    await writeFile(filename, Buffer.concat([original, Buffer.from(' ')]));
    break;
  }
  const stale = await page.evaluate(async ({ id, options }) => {
    const api = window.forge.project;
    const view = (await api.view()).value;
    const input = { projectId: view.space.projectId, nodeId: id };
    const changed = await api.apply({ projectId: input.projectId, baseRevision: view.revision, operationId: crypto.randomUUID(),
      change: { kind: 'editWorkflow', id, config: { ...options, folder: 'stale' } } });
    if (!changed.ok) return changed;
    return api.runWorkflow(input);
  }, { id: firstSaver, options: policy });
  assert(stale.ok && stale.value.failed === 1, JSON.stringify(stale));
  await assert.rejects(readdir(path.join(project, 'stale', 'publication')), { code: 'ENOENT' });
  const changedPolicy = await page.evaluate(async ({ id, policy }) => {
    const api = window.forge.project;
    for (const config of [{ disclosurePolicy: JSON.stringify({ ...policy, outputLanguage: 'en' }) }, {}]) {
      const view = (await api.view()).value;
      const result = await api.apply({ projectId: view.space.projectId, baseRevision: view.revision, operationId: crypto.randomUUID(),
        change: { kind: 'editWorkflow', id, config } });
      if (!result.ok) return result;
    }
    const view = (await api.view()).value;
    return api.runWorkflow({ projectId: view.space.projectId, nodeId: id });
  }, { id: second, policy: secondReview.policy });
  assert(changedPolicy.ok && changedPolicy.value.failed === 1, JSON.stringify(changedPolicy));
  console.log(JSON.stringify({ outcome: 'PASS', run, reports: 3, reportLanguages: ['ru', 'en'], counterfactualByteEquality: true, unsupportedAndContradictoryClaimsBlocked: true,
    knownLinkabilityBlocked: true, privateLinkIndicators: true, hiddenWordPartsExcluded: true, requiredApproval: true, exactApprovedPixels: true,
    markerPolicyTested: true, nonPrimarySourceMutationBlocked: true, policyRoundTripRequiresNewApproval: true }));
} finally {
  core.close();
  await app?.close();
}
