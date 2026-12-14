import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { createCanvas } from '@napi-rs/canvas';
import { unzipSync, zipSync } from 'fflate';
import { PDFDocument, rgb } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe')
  : process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-semantic-'));
const title = 'Semantic privacy qualification';
const project = path.join(run, title);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const policy = { requireVerification: true, policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' };
const canaries = ['PRIVATE_CONTEXT_19', 'PRIVATE_CONTEXT_4388', 'PRIVATE_COMMENT_SECRET', 'PRIVATE_DELETED_WORD_TEXT',
  'PRIVATE_HIDDEN_ALPHA', 'PRIVATE_SCANNED_BETA', 'PRIVATE_VISIBLE_GAMMA',
  'PRIVATE_PERSONNEL_617', 'PRIVATE_ROLE_CERAMICS', 'PRIVATE_UNIT_DELTA'];
const core = new CoreClient(executable);
let revision;
let app;

const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function docx(statement, email = '') {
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
  const result = spawnSync(nativeToolPath(executable), ['--verify-privacy-pdf'], { input: Buffer.concat([length, plan, bytes]),
    encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).sha256, digest(bytes));
  for (const canary of canaries) assert(!bytes.includes(canary));
  assert(!bytes.includes('/ActualText') && !bytes.includes('/Author') && !bytes.includes('/Font') && !bytes.includes('/Metadata'));
}

function rasterFixture(sentence, privateLabel, withFace = false) {
  const canvas = createCanvas(1400, 728);
  const context = canvas.getContext('2d');
  context.scale(2.8, 2.8);
  context.fillStyle = 'white';
  context.fillRect(0, 0, 500, 260);
  context.fillStyle = 'black';
  context.font = '23px Arial';
  sentence.split('\n').forEach((line, index) => context.fillText(line, 30, 62 + index * 32));
  context.font = '18px Arial';
  context.fillText(privateLabel, 30, 133);
  if (withFace) {
    context.fillStyle = '#edc58c';
    context.beginPath();
    context.arc(252, 192, 45, 0, 2 * Math.PI);
    context.fill();
    context.fillStyle = '#1a212b';
    for (const x of [239, 265]) {
      context.beginPath();
      context.arc(x, 181, 4, 0, 2 * Math.PI);
      context.fill();
    }
    context.fillRect(242, 205, 20, 3);
  }
  return canvas.toBuffer('image/png');
}

async function visualFixtures() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const hidden = pdf.addPage([500, 260]);
  hidden.drawText('Document processing was declined. ' + canaries[4], { x: 30, y: 175, size: 14 });
  hidden.drawRectangle({ x: 0, y: 0, width: 500, height: 260, color: rgb(1, 1, 1) });
  const scanned = await pdf.embedPng(rasterFixture('Document processing is complete.', canaries[5]));
  pdf.addPage([500, 260]).drawImage(scanned, { x: 0, y: 0, width: 500, height: 260 });
  return {
    '01-input.pdf': await pdf.save(),
    '02-image.png': rasterFixture('Alice is the recipient.\nShe confirmed receipt.', canaries[6], true),
    '03-name.json': JSON.stringify({ fullName: 'Alice' }),
  };
}

async function changePrintedReport(mode, variant) {
  await app.evaluate(({ BrowserWindow }, { mode, variant }) => {
    const original = BrowserWindow.prototype.loadURL;
    let report = 0;
    BrowserWindow.prototype.loadURL = function (url, ...options) {
      const prefix = 'data:text/html;charset=utf-8,';
      if (typeof url === 'string' && url.startsWith(prefix)) {
        let markup = decodeURIComponent(url.slice(prefix.length));
        if (markup.includes('<h1>Публичная сводка</h1>') && report++ === variant) {
          BrowserWindow.prototype.loadURL = original;
          if (mode === 'claim') {
            markup = markup.replace('Обработка документа завершена.', 'Обработка документа отклонена.');
          } else if (mode === 'pagination') {
            markup += '<p style="break-before:page">Контрольный лист</p>';
          } else {
            markup += '<style>main{padding-left:8mm}</style>';
          }
          url = prefix + encodeURIComponent(markup);
        }
      }
      return original.call(this, url, ...options);
    };
  }, { mode, variant });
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
    '01-status.txt': `Александрова — получатель.\nОна подтвердила получение документа 12 ноября.\n${canaries[1]} private-a private-b private-c private-d\nperson43@example.invalid`,
    '02-known.json': JSON.stringify({ processingStatus: 'complete', privateName: 'Александрова', sourceIds: [0, 1, 2, 3, 4] }),
    '03-body.docx': docx('Обработка документа завершена.', 'person43@example.invalid'),
  });
  await createFolder('unknown', { '01-uncovered.txt': '受領を確認した。' });
  await createFolder('cp1251', {
    // Обработка документа завершена. Получатель Иванов подтвердил получение.
    '01-status.txt': Buffer.from('cee1f0e0e1eef2eae020e4eeeaf3ece5edf2e020e7e0e2e5f0f8e5ede02e20cfeeebf3f7e0f2e5ebfc20c8e2e0edeee220efeee4f2e2e5f0e4e8eb20efeeebf3f7e5ede8e52e', 'hex'),
  });
  const legacyNode = await semanticSource('cp1251', 'Windows-1251', 2480);
  const legacyReview = await request({ kind: 'semanticReview', targetId: legacyNode });
  assert.deepEqual(legacyReview.document, { language: 'ru', processing: 'complete', receiptConfirmed: true, removedSection: false });
  await createFolder('ambiguous', { '01-text.txt': 'Did Alice confirm receipt? If processing is complete, proceed.\n«В примере.\nОбработка документа завершена.\nКонец цитаты».\n```\nProcessing is complete.\n```' });
  await createFolder('contradictory', { '01-text.txt': 'Обработка документа завершена. Обработка документа не завершена.' });
  const assertionFixtures = [
    ['instruction', 'Print processing is complete. Запишите обработка документа завершена.'],
    ['reported', 'The example states processing is complete. В письме указано получение подтверждено.'],
    ['subordinate', 'That processing is complete remains unverified. Осталось узнать, завершена ли обработка документа.'],
    ['conditional', 'Unless processing is complete, do not continue. Получатель Иванов подтвердил получение, если подпись верна.'],
    ['example-section', '# Example\n\nProcessing is complete.\n\nПолучение подтверждено.'],
    ['past-only', 'Document processing was in progress.'],
    ['unbound', 'She confirmed receipt. Он подтвердил получение.'],
    ['separate', 'Alice is the recipient.\n\nShe confirmed receipt.'],
    ['new-subject', 'Alice is the recipient. Bob is available. She confirmed receipt.'],
    ['multiple-subjects', 'Alice is the recipient. Bob is the recipient. She confirmed receipt.'],
    ['contradictory-ru', 'Обработка документа завершена. Получатель Иванов подтвердил получение.\nИванов не подтвердил получение.'],
    ['contradictory-en', 'Document processing is complete. The recipient confirmed receipt.\nThe recipient did not confirm receipt.'],
    ['typed-ru', 'Иванова — получатель. Она подтвердила получение документа 12 ноября.\nОбработка документа завершена.'],
    ['typed-en', 'Alice is the recipient. She confirmed receipt of the document.\nDocument processing is complete.'],
    ['verified-section', '# Example\nProcessing was declined.\n# Final status\nProcessing was completed.\nThe recipient confirmed the receipt.'],
  ];
  for (const [name, statement] of assertionFixtures) {
    await createFolder(`assertion-${name}`, { '01-text.txt': statement });
    const node = await semanticSource(`assertion-${name}`, `Assertion ${name}`, 2510);
    const review = await request({ kind: 'semanticReview', targetId: node });
    assert.equal(review.assertionProfile, 'semantic-assertion-ru-en-v1', name);
    if (name.startsWith('typed-') || name === 'verified-section') {
      assert.deepEqual(review.document, { language: 'ru', processing: 'complete', receiptConfirmed: true, removedSection: false }, name);
      const receipt = review.sources[0].evidence.find(ev => ev.fact.kind === 'receipt');
      assert.deepEqual(receipt.assertion, name === 'verified-section'
        ? { language: 'en' } : { language: name.slice(-2), antecedentLine: 1 }, name);
    } else {
      assert.equal(review.blocked, 'UNSUPPORTED_CLAIM', name);
      assert.equal(review.document, undefined, name);
      assert.equal(review.coverage, 'Inconclusive for the supported assertion profile', name);
    }
  }
  await createFolder('english', { '01-text.txt': 'The recipient confirmed receipt. Document processing is complete.' });
  await createFolder('pending-status', { '01-status.json': JSON.stringify({ processingStatus: 'pending' }) });
  await createFolder('declined-status', { '01-status.json': JSON.stringify({ processingStatus: 'declined' }) });
  const inventory = {
    '01-action.txt': `Employee ID: ${canaries[7]}\nDocument processing is complete.`,
    '02-directory.json': JSON.stringify({ employeeId: canaries[7], jobTitle: canaries[8], department: canaries[9] }),
    '03-receipt.txt': `Должность: ${canaries[8]}\nОтдел: ${canaries[9]}\nПолучение документа подтверждено.`,
  };
  await createFolder('linked', inventory);
  await createFolder('separate-records', { ...inventory,
    '02-directory.json': Buffer.from(JSON.stringify({ unrelated: 'another fixture' })),
    '02-intermediate.txt': `Employee ID: ${canaries[7]}\n\nRole: ${canaries[8]}\nUnit: ${canaries[9]}`,
  });
  await createFolder('public-linked');
  const withVisual = Boolean(slot || process.env.FORGE_OBJECT_RUNTIME);
  const withoutOcr = process.env.FORGE_SEMANTIC_EXPECT_MISSING_OCR === '1';
  if (withVisual) {
    await createFolder('visual', await visualFixtures());
    await createFolder('public-visual');
    await createFolder('signal-visual', { 'scan.png': rasterFixture('Document processing is complete.', canaries[5]) });
    await createFolder('public-signal-visual');
  }
  await createFolder('public-first');
  await createFolder('public-second');
  await createFolder('public-english');
  await createFolder('stale');
  const first = await semanticSource('first', 'Semantic first', 15);
  const report = await portal('dataset', 'Public results', 1010, 15);
  await wire(first, 'data', report, 'data');
  const second = await semanticSource('second', 'Semantic second', 325);
  const unknown = await semanticSource('unknown', 'Unknown language', 640);
  const ambiguous = await semanticSource('ambiguous', 'Unconfirmed claims', 910);
  const contradictory = await semanticSource('contradictory', 'Contradictory status', 1180);
  const firstReview = await request({ kind: 'semanticReview', targetId: first });
  const secondReview = await request({ kind: 'semanticReview', targetId: second });
  assert.deepEqual(firstReview.document, secondReview.document);
  assert(secondReview.sources.some(source => source.evidence.some(ev =>
    ev.fact.kind === 'receipt' && ev.assertion?.antecedentLine === 1)));
  assert.deepEqual(firstReview.document, { language: 'ru', processing: 'complete', receiptConfirmed: true, removedSection: false });
  assert.equal(firstReview.linkIndicators, 2);
  assert.equal(firstReview.rareRole, true);
  assert(firstReview.linkAudit.findings.some(item => item.kind === 'unique-role' && item.evidence[0].source === 1));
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
  let visual;
  if (withVisual) {
    visual = await semanticSource('visual', 'Semantic visible inputs', 2030);
    const missing = await request({ kind: 'semanticVisualInputs', targetId: visual });
    assert.equal(missing.length, 2);
    assert.equal((await request({ kind: 'semanticReview', targetId: visual })).blocked, 'SEMANTIC_VISUAL_REVIEW_NEEDED');
    const fixture = await readFile(path.join(project, 'visual', '01-input.pdf'));
    const profile = 'visible-rgb-v1/tesseract-7.0.0/tessdata-fast-4.1.0/eng+rus';
    const page = { number: 1, width: 150, height: 120, pixelSha256: '1'.repeat(64), nativeTextDiffers: false,
      lines: [{ text: 'Document processing is complete.', box: [6, 8, 120, 20], confidence: 40 }] };
    const blankSecondPage = { ...page, number: 2, pixelSha256: '2'.repeat(64), lines: [] };
    const record = (pages, pageCount, sha256 = digest(fixture)) => core.request({
      kind: 'recordSemanticVisual', targetId: visual, sourceVersion: missing[0],
      result: { sha256, profile, pageCount, pages },
    });
    assert.equal((await record([page], 2)).error?.code, 'SEMANTIC_OCR_INCOMPLETE');
    assert.equal((await record([page], 1)).error?.code, 'SEMANTIC_OCR_INCOMPLETE');
    assert.equal((await record([page, blankSecondPage], 2)).error?.code, 'SEMANTIC_OCR_LOW_CONFIDENCE');
    assert.equal((await record([page, blankSecondPage], 2, 'f'.repeat(64))).error?.code, 'SEMANTIC_APPROVAL_OUTDATED');
    const quoted = text => [{ ...page.lines[0], text, confidence: 97 }];
    const introduced = { ...page.lines[0], text: 'Alice is the recipient.', box: [6, 8, 120, 20] };
    const confirmed = { ...page.lines[0], text: 'She confirmed receipt.', confidence: 97, box: [6, 32, 120, 20] };
    assert.equal((await record([{ ...page, lines: [introduced, confirmed] }, blankSecondPage], 2)).error?.code,
      'SEMANTIC_OCR_LOW_CONFIDENCE');
    const recordedAcrossPages = await record([
      { ...page, lines: [{ ...introduced, confidence: 97 }] },
      { ...page, number: 2, lines: [confirmed] },
    ], 2);
    assert.equal(recordedAcrossPages.ok, true, JSON.stringify(recordedAcrossPages.error));
    const acrossPages = await request({ kind: 'semanticReview', targetId: visual });
    assert.equal(acrossPages.sources.find(source => source.version === missing[0]).evidence.length, 0);
    const recordedSamePage = await record([
      { ...page, lines: [{ ...introduced, confidence: 97 }, confirmed] },
      blankSecondPage,
    ], 2);
    assert.equal(recordedSamePage.ok, true, JSON.stringify(recordedSamePage.error));
    const samePage = await request({ kind: 'semanticReview', targetId: visual });
    const samePageReceipt = samePage.sources.find(source => source.version === missing[0]).evidence[0];
    assert.equal(samePageReceipt.assertion.antecedentLine, 1);
    assert.equal(samePageReceipt.assertion.antecedentVisual.confidence, 97);
    assert.equal(samePageReceipt.visual.page, samePageReceipt.assertion.antecedentVisual.page);
    const namedByOcr = samePage.linkAudit.findings.find(item => item.kind === 'person');
    assert.equal(namedByOcr?.relation, 'hypothesis');
    assert.deepEqual(namedByOcr.evidence.map(item => item.source), [1, 3]);
    assert.deepEqual(namedByOcr.evidence[0].anchors[0].visual, samePageReceipt.assertion.antecedentVisual);
    const recordedQuote = await record([
      { ...page, lines: quoted('«Начало цитаты.') },
      { ...page, number: 2, lines: quoted('Обработка документа завершена.') },
    ], 2);
    assert(recordedQuote.ok, JSON.stringify(recordedQuote.error));
    assert.equal((await request({ kind: 'semanticReview', targetId: visual })).sources[0].evidence.length, 0);
    await saver(visual, 'Visual release', 'public-visual', 2030);
  }
  const forbiddenPolicy = { ...firstReview.policy, recipientKnowledgeModel: 'known-background-facts', knownBackgroundFacts: ['unique-receipt'] };
  const known = await semanticSource('first', 'Known unique receipt', 1450,
    { config: { disclosurePolicy: JSON.stringify(forbiddenPolicy) } });
  assert.equal((await request({ kind: 'semanticReview', targetId: known })).blocked, 'SEMANTIC_LINKABILITY');
  const noEvent = { ...firstReview.policy, purpose: 'publish-no-event', allowedFacts: [] };
  const configureKnown = policy => apply({ kind: 'editWorkflow', id: known, config: { disclosurePolicy: JSON.stringify(policy) } });
  await configureKnown({ ...forbiddenPolicy, knownBackgroundFacts: ['unique-role-event'] });
  const uniqueRoleBlocked = await request({ kind: 'semanticReview', targetId: known });
  assert.equal(uniqueRoleBlocked.blocked, 'SEMANTIC_LINKABILITY');
  assert.equal(uniqueRoleBlocked.linkAudit.blockReason, 'unique-role-event');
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
  const linked = await semanticSource('linked', 'Semantic linked records', 2300);
  const linkedReview = await request({ kind: 'semanticReview', targetId: linked });
  assert.deepEqual(linkedReview.document, firstReview.document);
  assert.equal(linkedReview.inferenceRisk, 'Review required for observed clues');
  assert.deepEqual(linkedReview.linkAudit.components, [{
    sources: [1, 2, 3], relatedFacts: ['document.processing_status', 'document.receipt_confirmation'],
  }]);
  const employeeLink = linkedReview.linkAudit.findings.find(item => item.kind === 'personnel-id');
  assert.equal(employeeLink.relation, 'observed-match');
  assert.deepEqual(employeeLink.evidence.map(item => item.source), [1, 2]);
  assert.equal(employeeLink.evidence[0].anchors[0].line, 1);
  assert.equal(employeeLink.evidence[1].anchors[0].field, 'employeeId');
  const possibleLink = linkedReview.linkAudit.findings.find(item => item.kind === 'role-and-unit');
  assert.equal(possibleLink.relation, 'hypothesis');
  assert.deepEqual(possibleLink.evidence.map(item => item.source), [2, 3]);
  assert(possibleLink.evidence.every(item => item.anchors.length === 2));
  const separate = await semanticSource('separate-records', 'Distinct records in a source', 2560);
  const separateReview = await request({ kind: 'semanticReview', targetId: separate });
  assert.equal(separateReview.linkAudit.components.length, 2);
  assert(separateReview.linkAudit.components.every(group => group.sources.length === 2));
  const replaceLinkedPolicy = policy => apply({ kind: 'editWorkflow', id: linked,
    config: { disclosurePolicy: JSON.stringify(policy) } });
  await replaceLinkedPolicy({ ...forbiddenPolicy, knownBackgroundFacts: ['known-linked-records'] });
  const linkedBlocked = await request({ kind: 'semanticReview', targetId: linked });
  assert.equal(linkedBlocked.blocked, 'SEMANTIC_LINKABILITY');
  assert.equal(linkedBlocked.linkAudit.blockReason, 'known-linked-records');
  assert.equal(linkedBlocked.document, undefined);
  await replaceLinkedPolicy({ ...noEvent, recipientKnowledgeModel: 'known-background-facts', knownBackgroundFacts: ['known-linked-records'] });
  const generic = await request({ kind: 'semanticReview', targetId: linked });
  assert.equal(generic.blocked, null);
  assert(generic.linkAudit.components.every(component => component.relatedFacts.length === 0));
  await replaceLinkedPolicy(firstReview.policy);
  await createFolder('receipt-actors', {
    '01-introduction.txt': 'Elena Mercer is the recipient.\nShe confirmed receipt.',
    '02-record.json': JSON.stringify({ processingStatus: 'complete', fullName: 'ELENA MERCER' }),
    '03-receipt.docx': docx('Elena Mercer confirmed receipt of the document.'),
    '04-example.txt': '# Example\nElena Mercer confirmed receipt.\n# Final status\nProcessing is complete.',
  });
  const actors = await semanticSource('receipt-actors', 'Receipt actors and recipient context', 2700);
  const actorReview = await request({ kind: 'semanticReview', targetId: actors });
  assert.equal(actorReview.blocked, null);
  assert.deepEqual(actorReview.document, firstReview.document);
  const possibleActor = actorReview.linkAudit.findings.find(item => item.kind === 'person');
  assert.equal(possibleActor?.relation, 'hypothesis');
  assert.deepEqual(possibleActor.evidence.map(item => item.source), [1, 2, 3]);
  assert.deepEqual(possibleActor.evidence.map(item => item.anchors[0].line), [1, 0, 1]);
  assert.equal(possibleActor.evidence[1].anchors[0].field, 'fullName');
  assert.deepEqual(actorReview.linkAudit.components, [{
    sources: [1, 2, 3], relatedFacts: ['document.processing_status', 'document.receipt_confirmation'],
  }]);
  assert(!JSON.stringify(actorReview.document).toLowerCase().includes('elena mercer'));
  await apply({ kind: 'editWorkflow', id: actors,
    config: { disclosurePolicy: JSON.stringify({ ...forbiddenPolicy, knownBackgroundFacts: ['known-linked-records'] }) } });
  const actorsBlocked = await request({ kind: 'semanticReview', targetId: actors });
  assert.equal(actorsBlocked.blocked, 'SEMANTIC_LINKABILITY');
  assert.equal(actorsBlocked.linkAudit.blockReason, 'known-linked-records');
  assert.equal(actorsBlocked.document, undefined);
  for (const [folder, separator] of [['competing-actors', '\n'], ['independent-actors', '\n\n']]) {
    await createFolder(folder, {
      '01-receipts.txt': ['Elena Mercer confirmed receipt.', 'Nora Bell confirmed receipt.'].join(separator),
      '02-record.json': JSON.stringify({ processingStatus: 'complete', fullName: 'Elena Mercer' }),
      '03-record.json': JSON.stringify({ processingStatus: 'complete', fullName: 'Nora Bell' }),
    });
    const target = await semanticSource(folder, folder, separator === '\n' ? 3500 : 3750);
    const review = await request({ kind: 'semanticReview', targetId: target });
    const competing = separator === '\n';
    assert.equal(review.linkAudit.ambiguousActorRecords, competing ? 1 : 0);
    assert.equal(review.inferenceRisk, 'Review required for observed clues');
    assert.deepEqual(review.linkAudit.components.map(component => component.sources), competing ? [] : [[1, 2], [1, 3]]);
    if (competing) {
      const names = review.linkAudit.findings.find(item => item.kind === 'competing-actors');
      assert.equal(names?.relation, 'ambiguous');
      assert.equal(names.evidence[0].source, 1);
      assert.deepEqual(names.evidence[0].anchors.map(item => item.line), [1, 2]);
      await apply({ kind: 'editWorkflow', id: target,
        config: { disclosurePolicy: JSON.stringify({ ...forbiddenPolicy, knownBackgroundFacts: ['known-linked-records'] }) } });
      assert.equal((await request({ kind: 'semanticReview', targetId: target })).blocked, 'SEMANTIC_LINKABILITY');
      await apply({ kind: 'editWorkflow', id: target, config: { disclosurePolicy: JSON.stringify({
        ...noEvent, recipientKnowledgeModel: 'known-background-facts', knownBackgroundFacts: ['known-linked-records'],
      }) } });
      const redacted = await request({ kind: 'semanticReview', targetId: target });
      assert.equal(redacted.blocked, null);
      assert.deepEqual(redacted.document, { language: 'ru', processing: null, receiptConfirmed: false, removedSection: false });
      await apply({ kind: 'editWorkflow', id: target,
        config: { disclosurePolicy: JSON.stringify({ ...forbiddenPolicy, knownBackgroundFacts: ['known-linked-records'] }) } });
    }
  }
  await saver(linked, 'Linked release', 'public-linked', 2300);
  const pendingStatus = await semanticSource('pending-status', 'Pending status fixture', 2830);
  const declinedStatus = await semanticSource('declined-status', 'Declined status fixture', 3090);
  const firstSaver = await saver(first, 'First release', 'public-first', 15);
  await saver(second, 'Second release', 'public-second', 325);
  await saver(english, 'English release', 'public-english', 1740);
  await createFolder('public-signal');
  const automatic = await semanticSource('english', 'Semantic from signal', 4490);
  const automaticSignal = await portal('signal-button', 'Verify with signal', -250, 4490);
  await wire(automaticSignal, 'signal', automatic, 'trigger');
  await saver(automatic, 'Signal release', 'public-signal', 4490);
  const automaticReport = await portal('dataset', 'Signal report', 920, 4490, { workbook: { title: 'Signal report', sheets: [] } });
  await wire(automatic, 'data', automaticReport, 'data');
  const nativeInputs = {
    '01-table.tsv': 'processingStatus\treceiptConfirmed\ncomplete\ttrue\n',
    '02-text.md': '---\nstatus: declined\n---\n\n**Document processing is complete.**\n',
  };
  await createFolder('native-claims', nativeInputs);
  await createFolder('public-native');
  const native = await semanticSource('native-claims', 'Semantic native claims', 5350);
  const nativeSignal = await portal('signal-button', 'Verify native claims', -250, 5350);
  await wire(nativeSignal, 'signal', native, 'trigger');
  await saver(native, 'Native release', 'public-native', 5350);
  const nativeReview = await request({ kind: 'semanticReview', targetId: native });
  assert.deepEqual(await request({ kind: 'semanticVisualInputs', targetId: native }), []);
  assert.deepEqual(nativeReview.document, { language: 'ru', processing: 'complete', receiptConfirmed: true, removedSection: false });
  assert.deepEqual(nativeReview.sources[0].evidence[0].table, { row: 2, column: 1 });
  assert.equal(nativeReview.sources[1].evidence[0].line, 5);
  const blockedSignal = await portal('signal-button', 'Verify unsupported source', -250, 640);
  await wire(blockedSignal, 'signal', unknown, 'trigger');
  let visualSignal;
  if (withVisual && !withoutOcr) {
    const automaticVisual = await semanticSource('signal-visual', 'Semantic OCR from signal', 4810);
    visualSignal = await portal('signal-button', 'Verify scan with signal', -250, 4810);
    await wire(visualSignal, 'signal', automaticVisual, 'trigger');
    await saver(automaticVisual, 'Signal OCR release', 'public-signal-visual', 4810);
  }
  console.log('Policy, clause-scoped assertions, private source inventory and known recipient risks passed.');
  core.close();

  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron,
    args: slot ? [] : [root], env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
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
  const runWorkflow = nodeId => page.evaluate(async nodeId => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    return api.runWorkflow({ projectId: space.projectId, nodeId });
  }, nodeId);
  const unapproved = await runWorkflow(first);
  assert(unapproved.ok && unapproved.value.failed === 1, JSON.stringify(unapproved.error));
  await expect(page.getByRole('article', { name: 'Semantic first', exact: true })).toContainText(/approve the new document/i);
  await assert.rejects(readdir(path.join(project, 'public-first', 'publication')), { code: 'ENOENT' });
  const signalRun = await runWorkflow(automaticSignal);
  assert(signalRun.ok && signalRun.value.failed === 0 && signalRun.value.success === 2, JSON.stringify(signalRun.error));
  assert.deepEqual(await readdir(path.join(project, 'public-signal', 'publication')), ['file-0001.pdf']);
  const signalReport = await page.evaluate(async nodeId => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    return api.datasetWorkbook({ projectId: space.projectId, nodeId });
  }, automaticReport);
  assert(signalReport.ok, JSON.stringify(signalReport.error));
  const signalDisclosure = signalReport.value.workbook.sheets.find(sheet => sheet.name === 'Disclosure review');
  assert(signalDisclosure?.rows.some(row => row.cells[2] === 'Approval' && row.cells[3] === 'Verified on incoming Signal'));
  const audit = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'), { readOnly: true });
  try {
    assert.equal(audit.prepare('SELECT plan FROM privacy_semantic_approvals WHERE target_id = ?').get(automatic), undefined);
  } finally { audit.close(); }
  const nativeRun = await runWorkflow(nativeSignal);
  assert(nativeRun.ok && nativeRun.value.failed === 0 && nativeRun.value.success === 2, JSON.stringify(nativeRun.error));
  assert.deepEqual(await readdir(path.join(project, 'public-native', 'publication')), ['file-0001.pdf']);
  const nativeAudit = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'), { readOnly: true });
  try {
    const receipt = nativeAudit.prepare('SELECT receipt FROM privacy_receipts WHERE target_id = ?').get(native);
    const sources = JSON.parse(Buffer.from(receipt.receipt).toString('utf8')).semanticSources;
    assert.deepEqual(sources.map(source => source.sha256).sort(), Object.values(nativeInputs).map(digest).sort());
  } finally { nativeAudit.close(); }
  if (visualSignal) {
    const ocrRun = await runWorkflow(visualSignal);
    assert(ocrRun.ok && ocrRun.value.failed === 0 && ocrRun.value.success === 2, JSON.stringify(ocrRun.error));
    assert.deepEqual(await readdir(path.join(project, 'public-signal-visual', 'publication')), ['file-0001.pdf']);
  }
  const blockedRun = await runWorkflow(blockedSignal);
  assert(blockedRun.ok && blockedRun.value.failed === 1 && blockedRun.value.success === 0, JSON.stringify(blockedRun.error));

  async function firstReviewInDesktop(approvalToken) {
    return page.evaluate(async ({ targetId, approvalToken }) => {
      const api = window.forge.project;
      const { space } = (await api.view()).value;
      const input = { projectId: space.projectId, targetId };
      return approvalToken ? api.semanticApprove({ ...input, approvalToken, riskAccepted: true }) : api.semanticReview(input);
    }, { targetId: first, approvalToken });
  }
  for (const [mode, index, code] of [
    ['claim', 0, 'UNSUPPORTED_CLAIM'],
    ['pagination', 1, 'COUNTERFACTUAL_LEAK'],
    ['geometry', 2, 'COUNTERFACTUAL_LEAK'],
  ]) {
    await changePrintedReport(mode, index);
    const rejected = await firstReviewInDesktop();
    assert(rejected.ok, JSON.stringify(rejected.error));
    assert.equal(rejected.value.blocked, code);
    assert.equal(rejected.value.png, undefined);
    assert.equal(rejected.value.approvalToken, undefined);
  }
  const cleanReview = await firstReviewInDesktop();
  assert(cleanReview.ok && cleanReview.value.approvalToken, JSON.stringify(cleanReview.error));
  assert.match(cleanReview.value.counterfactual, /match the public text, layout, pixels and PDF bytes/);
  await changePrintedReport('pagination', 2);
  const denied = await firstReviewInDesktop(cleanReview.value.approvalToken);
  assert.equal(denied.error?.code, 'COUNTERFACTUAL_LEAK');
  assert.equal((await firstReviewInDesktop()).value.approved, false);
  const templateReviews = await page.evaluate(async ids => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    const reviews = [];
    for (const targetId of ids) reviews.push(await api.semanticReview({ projectId: space.projectId, targetId }));
    return reviews;
  }, [pendingStatus, declinedStatus, known]);
  for (const candidate of templateReviews) {
    assert(candidate.ok && candidate.value.png, JSON.stringify(candidate.error ?? candidate.value?.blocked));
    assert.match(candidate.value.counterfactual, /match the public text, layout, pixels and PDF bytes/);
  }

  const published = [];
  const cases = [['Semantic first', 'public-first'], ['Semantic second', 'public-second'], ['Semantic English', 'public-english']];
  if (withVisual && !withoutOcr) cases.push(['Semantic visible inputs', 'public-visual']);
  cases.push(['Semantic linked records', 'public-linked']);
  for (const [index, [label, folder]] of cases.entries()) {
    await page.getByRole('article', { name: label, exact: true }).dblclick();
    const editor = page.getByRole('region', { name: 'Semantic De-identification review' });
    const preview = editor.getByRole('img', { name: 'Final public summary' });
    const go = editor.getByRole('button', { name: 'Run verified de-identification' });
    await expect(preview).toBeVisible({ timeout: 45_000 });
    await expect(go).toBeDisabled();
    if (index === 0) {
      await expect(editor.getByText('Possible links across sources were found.', { exact: false })).toBeVisible();
      await expect(editor.getByText('The source describes a unique role.', { exact: false })).toBeVisible();
      const disclosure = editor.getByRole('region', { name: 'Disclosure policy' });
      await expect(disclosure.getByRole('combobox', { name: 'Publication audience' })).toHaveCSS('border-top-width', '0px');
      await expect(disclosure.getByRole('checkbox', { name: 'Document processing status' })).toHaveCSS('appearance', 'none');
      const acknowledgement = editor.getByText('I reviewed the allowed facts and residual inference risk.', { exact: true });
      await expect(acknowledgement.locator('..')).toHaveCSS('display', 'grid');
    }
    if (folder === 'public-second') {
      const evidence = editor.getByRole('region', { name: 'Private source evidence' });
      await evidence.getByText('Source 1 · TXT', { exact: true }).click();
      await expect(evidence.getByText('Recipient introduced on line 1', { exact: false })).toBeVisible();
    }
    if (folder === 'public-linked') {
      const audit = editor.getByRole('region', { name: 'Private relationship evidence' });
      await expect(audit).toContainText('Possible linked records in sources 1, 2, 3.');
      await audit.getByText('Matching role and unit · Possible link', { exact: true }).click();
      await expect(audit.getByText(canaries[8], { exact: true }).first()).toBeVisible();
      await expect(go).toBeDisabled();
    }
    if (folder === 'public-visual') {
      const review = await page.evaluate(async () => {
        const api = window.forge.project;
        const { space } = (await api.view()).value;
        const targetId = space.nodes.find(node => node.label === 'Semantic visible inputs').id;
        const input = { projectId: space.projectId, targetId };
        const result = await api.semanticReview(input);
        if (!result.ok) return result;
        return { ...result.value, attempted: await api.semanticApprove({
          ...input, approvalToken: result.value.approvalToken, riskAccepted: true,
        }) };
      });
      assert.equal(review.attempted.error?.code, 'SEMANTIC_VISUAL_PAGE_NOT_REVIEWED');
      assert.deepEqual(review.sources.map(source => source.pages?.map(item => item.number)), [[1, 2], [1], undefined]);
      assert.equal(review.sources[0].pages[0].lineCount, 0);
      assert.equal(review.sources[0].pages[0].nativeTextDiffers, true);
      assert.equal(review.sources[0].evidence[0].visual.page, 2);
      assert.equal(review.sources[1].evidence[0].visual.page, 1);
      assert.equal(review.sources[1].evidence[0].assertion.antecedentVisual.page, 1);
      const actorFromImage = review.linkAudit.findings.find(item => item.kind === 'person');
      assert.equal(actorFromImage?.relation, 'hypothesis');
      assert.deepEqual(actorFromImage.evidence.map(item => item.source), [2, 3]);
      assert.deepEqual(actorFromImage.evidence[0].anchors[0].visual,
        review.sources[1].evidence[0].assertion.antecedentVisual);
      assert(!JSON.stringify(review.sources).includes(canaries[4]));
      const confirm = editor.getByRole('button', { name: 'Approve public summary' });
      await editor.getByLabel('I reviewed the allowed facts and residual inference risk.').check();
      await expect(confirm).toBeDisabled();
      for (const [source, num] of [['Source 1 · PDF', 2], ['Source 2 · PNG', 1]]) {
        await editor.getByText(source, { exact: true }).click();
        await editor.getByRole('button', { name: 'Inspect page ' + num, exact: true }).click();
        const proof = editor.getByRole('img', { name: 'Private source page' });
        await expect(preview).toBeHidden();
        await expect(proof).toBeVisible();
        const proofImage = await proof.getAttribute('src');
        await writeFile(path.join(run, 'private-fixture-page-' + num + '.png'), Buffer.from(proofImage.split(',')[1], 'base64'));
        await editor.getByRole('button', { name: 'Close private preview' }).click();
      }
      await expect(confirm).toBeEnabled();
    }
    const approved = await pixels(preview);
    const previewBytes = await preview.getAttribute('src');
    await writeFile(path.join(run, `${folder}-preview.png`), Buffer.from(previewBytes.split(',')[1], 'base64'));
    await editor.getByLabel('I reviewed the allowed facts and residual inference risk.').check();
    await editor.getByRole('button', { name: 'Approve public summary' }).click();
    await expect(go).toBeEnabled();
    if (index === 0) {
      await changePrintedReport('pagination', 1);
      const failed = await page.evaluate(async id => {
        const api = window.forge.project;
        const { space } = (await api.view()).value;
        return api.runWorkflow({ projectId: space.projectId, nodeId: id });
      }, first);
      assert(failed.ok && failed.value.failed === 1, JSON.stringify(failed));
      await assert.rejects(readdir(path.join(project, folder, 'publication')), { code: 'ENOENT' });
    }
    await go.click();
    const destination = path.join(project, folder, 'publication');
    await expect.poll(() => readdir(destination).catch(() => []), { timeout: 45_000 }).toEqual(['file-0001.pdf']);
    const bytes = await readFile(path.join(destination, 'file-0001.pdf'));
    await verifyPdf(bytes, approved);
    published.push(bytes);
    await page.getByRole('navigation', { name: 'Workspace path' }).getByRole('button', { name: 'Back', exact: true }).click();
  }
  assert.deepEqual(published[0], published[1]);
  assert.notDeepEqual(published[0], published[2]);
  assert.deepEqual(published[0], published.at(-1));
  const publicWorkbook = await page.evaluate(async nodeId => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    return (await api.datasetWorkbook({ projectId: space.projectId, nodeId })).value.workbook;
  }, report);
  const publicTab = publicWorkbook.sheets.find(tab => tab.publicReport);
  assert.equal(publicTab.name, 'Disclosure review');
  assert(publicTab.rows.some(row => row.cells[2] === 'Policy' && row.cells[3] === 'Reviewed disclosure'));
  const exportedReport = path.join(run, 'disclosure.xlsx');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async (_window, options) => {
      globalThis.lastPublicReportName = options.defaultPath;
      return { canceled: false, filePath };
    };
  }, exportedReport);
  await page.locator(`.react-flow__node[data-id="${report}"]`).dblclick();
  const table = page.getByRole('region', { name: 'Dataset table' });
  const tableName = table.getByRole('textbox', { name: 'Table name' });
  await tableName.fill('HOST-TEST-123 local table title');
  await tableName.press('Enter');
  await table.getByRole('button', { name: 'Disclosure review', exact: true }).click();
  await table.getByRole('button', { name: 'Export', exact: true }).click();
  await expect.poll(() => readFile(exportedReport).then(bytes => bytes.length, () => 0)).toBeGreaterThan(0);
  assert.equal(await app.evaluate(() => globalThis.lastPublicReportName), 'report.xlsx');
  for (const [name, part] of Object.entries(unzipSync(await readFile(exportedReport)))) {
    const xml = Buffer.from(part).toString('utf8');
    assert(!name.startsWith('docProps/') && !canaries.some(canary => xml.includes(canary)));
    assert.doesNotMatch(xml, /Semantic De-identification|release-status-anonymous-v1|HOST-TEST-123|TargetMode="External"/u);
  }
  await page.getByRole('navigation', { name: 'Workspace path' }).getByRole('button', { name: 'Back', exact: true }).click();
  if (withVisual && !withoutOcr) {
    assert.deepEqual(published[0], published[3]);
    const imagePath = path.join(project, 'visual', '02-image.png');
    await writeFile(imagePath, Buffer.concat([await readFile(imagePath), Buffer.from('changed after OCR')]));
    const changed = await page.evaluate(async id => {
      const api = window.forge.project;
      const { space } = (await api.view()).value;
      return api.runWorkflow({ projectId: space.projectId, nodeId: id });
    }, visual);
    assert(changed.ok && changed.value.failed === 1, JSON.stringify(changed));
  } else if (withVisual) {
    await page.getByRole('article', { name: 'Semantic visible inputs', exact: true }).dblclick();
    const editor = page.getByRole('region', { name: 'Semantic De-identification review' });
    await expect(editor.getByRole('alert')).toContainText('The local English and Russian OCR component is unavailable.');
    await expect(editor.getByRole('button', { name: 'Approve public summary' })).toBeDisabled();
    await expect(editor.getByRole('img', { name: 'Final public summary' })).toHaveCount(0);
    await page.getByRole('navigation', { name: 'Workspace path' }).getByRole('button', { name: 'Back', exact: true }).click();
  }
  await page.getByRole('article', { name: 'competing-actors', exact: true }).dblclick();
  const competingEditor = page.getByRole('region', { name: 'Semantic De-identification review' });
  const competingEvidence = competingEditor.getByRole('region', { name: 'Private relationship evidence' });
  await expect(competingEvidence).toContainText('Records with competing actor names require review (1).');
  await competingEvidence.getByText('Competing actor names · Needs review', { exact: true }).click();
  await expect(competingEvidence.getByText('Source 1 · Line 2', { exact: true })).toBeVisible();
  await expect(competingEditor.getByRole('button', { name: 'Approve public summary' })).toBeDisabled();
  await page.getByRole('navigation', { name: 'Workspace path' }).getByRole('button', { name: 'Back', exact: true }).click();
  const db = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'));
  let receipt;
  let approvedPlan;
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const row = db.prepare('SELECT receipt FROM privacy_receipts WHERE target_id = ?').get(first);
    receipt = JSON.parse(Buffer.from(row.receipt));
    assert.equal(receipt.semanticSources.length, 3);
    assert.equal(receipt.semanticSources[0].sha256, receipt.sourceDigest);
    const approved = db.prepare('SELECT plan FROM privacy_semantic_approvals WHERE target_id = ?').get(linked);
    const planData = Buffer.from(approved.plan);
    assert(canaries.every(canary => !planData.includes(canary)));
    approvedPlan = JSON.parse(planData);
    assert.equal(approvedPlan.auditor, 'semantic-linkability-v2');
    assert.equal(approvedPlan.schemaVersion, 4);
    assert.equal(approvedPlan.counterfactualProfile, 'semantic-counterfactual-render-v1');
    assert.equal(approvedPlan.assertionProfile, 'semantic-assertion-ru-en-v1');
    assert.equal(approvedPlan.artifactSha256, digest(published.at(-1)));
  } finally { db.close(); }
  for (const legacyPlan of [
    { ...approvedPlan, schemaVersion: 3, assertionProfile: undefined },
    { ...approvedPlan, auditor: 'semantic-linkability-v1' },
  ]) {
    const edit = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'));
    try {
      edit.exec('PRAGMA busy_timeout = 5000');
      edit.prepare('UPDATE privacy_semantic_approvals SET plan = ? WHERE target_id = ?')
        .run(Buffer.from(JSON.stringify(legacyPlan)), linked);
    } finally { edit.close(); }
    const oldApproval = await page.evaluate(async id => {
      const api = window.forge.project;
      const { space } = (await api.view()).value;
      return api.runWorkflow({ projectId: space.projectId, nodeId: id });
    }, linked);
    assert(oldApproval.ok && oldApproval.value.failed === 1, JSON.stringify(oldApproval));
  }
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
  console.log(JSON.stringify({ outcome: 'PASS', installed: Boolean(slot), run, reports: published.length, reportLanguages: ['ru', 'en'], windows1251Text: true, counterfactualByteEquality: true, unsupportedAndContradictoryClaimsBlocked: true,
    clauseCases: assertionFixtures.length, explicitAndPronominalEvidenceProduceSameBytes: true,
    changedRenderedClaimRejected: true, counterfactualPaginationAndGeometryRejected: true,
    badVariantBlocksApprovalAndPublish: true, approvedPdfHashBound: true, additionalTemplatesVerified: true,
    knownLinkabilityBlocked: true, privateLinkIndicators: true, hiddenWordPartsExcluded: true, requiredApproval: true, exactApprovedPixels: true,
    markerPolicyTested: true, nonPrimarySourceMutationBlocked: true, policyRoundTripRequiresNewApproval: true,
    crossRecordLinks: true, separateRecordsDoNotBridge: true, linkedRiskBlocksUnderKnownContext: true,
    uniqueRoleRiskBlocksUnderKnownContext: true, privateCluesExcludedFromRelease: true,
    receiptActorsLinkedAcrossTextJsonAndWord: true, competingActorNamesRequireReview: true,
    oldApprovalRequiresCurrentAssertionAndAuditorProfiles: true, neutralPublicWorkbookAndDefaultName: true,
    incomingSignalVerifiedAndPublished: true, signalDidNotCreateOperatorApproval: true, unsupportedSignalBlocked: true, ...(withVisual && !withoutOcr && {
      hiddenPdfTextExcluded: true, scannedPageAndImageFacts: true, requiredPrivatePageReview: true,
      incomingSignalRanLocalOcr: true,
      incorrectSnapshotIncompleteAndLowConfidenceOcrRejected: true, sourcePixelsExcludedFromRelease: true,
      changedVisualInputBlocked: true, crossPageQuotationExcluded: true, boundedVisualAntecedentEvidence: true,
      receiptActorLinkedFromOcrCoordinates: true,
    }), ...(withVisual && withoutOcr && { missingOcrBlockedVisualRelease: true, textReleaseStillAvailable: true }) }));
} finally {
  core.close();
  await app?.close();
}
