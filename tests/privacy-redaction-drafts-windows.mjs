import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-mask-drafts-'));
const title = 'Private mask draft review';
const project = path.join(run, title);
const sources = path.join(project, 'sources');
const sourceFile = path.join(sources, 'source.pdf');
const destination = path.join(project, 'released');
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe')
  : process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const core = new CoreClient(executable);
const sha = value => createHash('sha256').update(value).digest('hex');
const draftRows = () => {
  const db = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'), { readOnly: true });
  try { return db.prepare('SELECT count(*) AS count FROM privacy_redaction_drafts').get().count; }
  finally { db.close(); }
};
let app, page, editor, revision, projectId, targetId;

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } })).revision;
}
async function portal(type, label, x, payload = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x, y: 0 }, content: {
    kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
const connect = (source, portId, target, input) => apply({ kind: 'connect', id: randomUUID(),
  source: { nodeId: source, portId }, target: { nodeId: target, portId: input } });
async function fixture(width = 180) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  for (const [w, h] of [[width, 124], [150, 140], [65, 110], [178, 136]]) {
    const sheet = pdf.addPage([w, h]);
    sheet.drawRectangle({ x: 8, y: 9, width: w - 16, height: h - 18, color: rgb(0.15, 0.5, 0.75) });
  }
  return Buffer.from(await pdf.save());
}
const invoke = (method, input) => page.evaluate(([name, args]) => window.forge.project[name](args), [method, input]);
async function value(method, input) {
  const result = await invoke(method, input);
  assert(result.ok, JSON.stringify(result.error));
  return result.value;
}
async function open() {
  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    } });
  page = await app.firstWindow();
  const main = await app.browserWindow(page);
  await main.evaluate(window => { window.show(); window.webContents.setBackgroundThrottling(false); });
  await main.dispose();
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await page.getByRole('article', { name: 'Content Redaction', exact: true }).dblclick();
  editor = page.getByRole('region', { name: 'Content Redaction review' });
  await expect(editor.getByRole('img', { name: 'Canonical source preview' })).toBeVisible({ timeout: 30_000 });
}
async function close() {
  await app.close();
  app = undefined;
}
const keep = () => editor.getByRole('checkbox', { name: 'Keep mask drafts in this project' });
const runButton = () => editor.getByRole('button', { name: 'Run verified redaction' });
const masks = count => expect(editor.getByRole('heading', { name: `${count} ${count === 1 ? 'mask' : 'masks'}`, exact: true })).toBeVisible();
async function pick(number) {
  await editor.getByRole('button', { name: new RegExp(`^Page ${number} `) }).click();
  await expect(editor.getByRole('img', { name: 'Canonical source preview' })).toBeVisible();
}
async function selection(number = 1) {
  const { files } = await value('redactionInputs', { projectId, targetId });
  return { projectId, targetId, sourceVersion: files[0].sourceVersion, page: number };
}
const preview = input => value('redactionPreview', { ...input, regions: [] });
const runCopy = () => editor.getByRole('button', { name: 'Apply mask', exact: true });
async function chooseCopyPages(numbers) {
  await editor.getByRole('button', { name: 'Copy mask 1', exact: true }).click();
  await expect(runCopy()).toBeDisabled();
  const scope = editor.getByRole('group', { name: 'Copy mask 1', exact: true });
  for (const number of numbers) await scope.getByRole('checkbox', { name: `Page ${number}`, exact: true }).check();
  return scope;
}
async function draw() {
  const canvas = editor.getByTestId('redaction-canvas');
  await expect(canvas).toHaveClass(/editable/);
  const box = await canvas.boundingBox();
  assert(box);
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.40, box.y + box.height * 0.43, { steps: 3 });
  await page.mouse.up();
  await masks(1);
}
async function approve(widthMpt, heightMpt) {
  await editor.getByRole('button', { name: 'Preview final' }).click();
  const proof = await editor.getByRole('img', { name: 'Final redaction preview' }).evaluate(img => {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const pixels = new Uint8Array(canvas.width * canvas.height * 3);
    for (let i = 0; i < pixels.length / 3; i++) pixels.set(data.subarray(4 * i, 4 * i + 3), 3 * i);
    return { width: canvas.width, height: canvas.height, pixels: pixels.toBase64() };
  });
  const button = editor.getByRole('button', { name: 'Approve final preview' });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(editor.getByRole('button', { name: 'Reopen approval' })).toBeVisible();
  return { width: proof.width, height: proof.height, widthMpt, heightMpt, pixelSha256: sha(Buffer.from(proof.pixels, 'base64')) };
}

try {
  await request({ kind: 'createIn', parent: run, title });
  const view = await request({ kind: 'view' });
  projectId = view.space.projectId;
  revision = view.revision;
  await Promise.all([mkdir(sources), mkdir(destination)]);
  const original = await fixture();
  await writeFile(sourceFile, original);
  const directory = await portal('directory', 'Sources', 0, { folder: ['sources'] });
  targetId = await portal('content-redaction', 'Content Redaction', 330);
  const saver = await portal('saver', 'Verified Saver', 660, { config: { folder: 'released', requireVerification: true,
    policyId: 'privacy.strict-raster.v1', policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' } });
  const dataset = await portal('dataset', 'Publication report', 980);
  await connect(directory, 'files', targetId, 'files');
  await connect(targetId, 'files', saver, 'files');
  await connect(targetId, 'signal', saver, 'trigger');
  await connect(targetId, 'data', dataset, 'data');
  core.close();

  await open();
  await expect(keep()).not.toBeChecked();
  const navigation = editor.getByRole('navigation', { name: 'Document pages' });
  await expect(navigation.getByTestId('redaction-page-thumbnail')).toHaveCount(1);
  await expect(editor.getByRole('status').filter({ hasText: '1 of 4 thumbnails ready' })).toBeVisible();
  const initialPage = await selection();
  const { thumbnail } = await preview(initialPage);
  assert(thumbnail?.png);
  const thumbnailJob = { projectId, targetId, sourceVersion: initialPage.sourceVersion, source: thumbnail.source, pages: [2, 3, 4] };
  const wrongThumbnailSource = await invoke('redactionThumbnails', { ...thumbnailJob, source: '0'.repeat(64), operationId: randomUUID() });
  assert.equal(wrongThumbnailSource.error?.code, 'SOURCE_CHANGED');
  const cancelledThumbnails = await page.evaluate(async input => {
    const job = { ...input, operationId: crypto.randomUUID() };
    const pending = window.forge.project.redactionThumbnails(job);
    const canceled = await window.forge.project.redactionCancelThumbnails(job);
    return { canceled, reply: await pending };
  }, thumbnailJob);
  assert.deepEqual(cancelledThumbnails.canceled, { ok: true, value: true });
  assert.equal(cancelledThumbnails.reply.error?.code, 'CANCELLED');
  await app.evaluate(({ app }) => {
    const probe = { created: 0, waiting: false };
    const observe = () => { probe.created++; };
    globalThis.privacyQueueProbe = { probe, stop: () => app.off('browser-window-created', observe) };
    app.on('browser-window-created', observe);
    app.once('browser-window-created', (_event, renderer) => {
      const contents = renderer.webContents;
      const execute = contents.executeJavaScript.bind(contents);
      contents.executeJavaScript = (script, ...args) => {
        if (script.startsWith('window.workflowPdf.raster(...[2,"rgb"]')) {
          probe.waiting = true;
          return new Promise(() => {});
        }
        return execute(script, ...args);
      };
    });
  });
  const runningId = randomUUID();
  const running = invoke('redactionThumbnails', { ...thumbnailJob, operationId: runningId });
  await expect.poll(() => app.evaluate(() => globalThis.privacyQueueProbe.probe.waiting)).toBe(true);
  const queuedId = randomUUID();
  const queued = invoke('redactionPreview', { ...initialPage, page: 3, operationId: queuedId, regions: [] });
  assert.equal((await value('redactionInputs', { projectId, targetId })).files.length, 1);
  assert.equal(await app.evaluate(() => globalThis.privacyQueueProbe.probe.created), 1);
  assert.equal(await value('redactionCancelPreview', { projectId, targetId, operationId: queuedId }), true);
  assert.equal((await queued).error?.code, 'CANCELLED');
  assert.equal(await value('redactionCancelThumbnails', { projectId, targetId, operationId: runningId }), true);
  assert.equal((await running).error?.code, 'CANCELLED');
  await app.evaluate(() => {
    globalThis.privacyQueueProbe.stop();
    delete globalThis.privacyQueueProbe;
  });
  await app.evaluate(({ app }) => {
    app.once('browser-window-created', (_event, renderer) => {
      const contents = renderer.webContents;
      const execute = contents.executeJavaScript.bind(contents);
      contents.executeJavaScript = (script, ...args) => {
        if (script.startsWith('window.workflowPdf.raster(...[3,"rgb"]')) {
          return Promise.reject(new Error('Simulated page preview failure'));
        }
        return execute(script, ...args);
      };
    });
  });
  await editor.getByRole('button', { name: 'Load thumbnails', exact: true }).click();
  await expect(editor.getByRole('status').filter({ hasText: '2 of 4 thumbnails ready' })).toBeVisible({ timeout: 25_000 });
  await expect(editor.getByRole('alert').filter({ hasText: 'A page or frame could not be rendered.' })).toBeVisible();
  await expect(runButton()).toBeDisabled();
  await editor.getByRole('button', { name: 'Load thumbnails', exact: true }).click();
  await expect(editor.getByRole('status').filter({ hasText: '4 of 4 thumbnails ready' })).toBeVisible({ timeout: 25_000 });
  await expect(navigation.getByTestId('redaction-page-thumbnail')).toHaveCount(4);
  await expect(editor.getByRole('button', { name: 'Page 2 Needs review', exact: true })).toBeVisible();
  await expect(runButton()).toBeDisabled();
  await draw();
  await page.keyboard.press('Control+z');
  await masks(0);
  await editor.getByRole('button', { name: 'Redo mask change' }).click();
  await masks(1);
  await pick(2);
  await masks(0);
  await pick(1);
  await masks(1);
  await close();
  assert.equal(draftRows(), 0);

  await open();
  await masks(0);
  await draw();
  const first = await selection();
  const before = await value('redactionPreview', { ...first, regions: [] });
  await keep().click();
  await expect(keep()).toBeChecked();
  await expect(keep()).toBeEnabled();
  await editor.getByRole('button', { name: 'Duplicate mask 1' }).click();
  await masks(2);
  const duplicated = await value('redactionPreview', { ...first, regions: [] });
  const stale = await invoke('redactionEditDraft', { ...first, binding: before.draft.binding, revision: before.draft.revision,
    action: { kind: 'replace', regions: [] } });
  assert.equal(stale.error?.code, 'REDACTION_DRAFT_CHANGED');
  const finalBeforeEdit = await value('redactionPreview', { ...first, regions: duplicated.draft.regions });
  await editor.getByLabel('Expansion (px)').fill('9');
  const expand = editor.getByRole('button', { name: 'Expand mask 2' });
  await expand.click();
  await expect(expand).toBeEnabled();
  const updated = await value('redactionPreview', { ...first, regions: [] });
  assert.notEqual(updated.draft.revision, duplicated.draft.revision);
  assert.equal(updated.draft.regions[1].x0, duplicated.draft.regions[1].x0 - 9);
  const staleApproval = await invoke('redactionApprove', { ...first, regions: duplicated.draft.regions,
    approvalToken: finalBeforeEdit.approvalToken });
  assert.equal(staleApproval.error?.code, 'REDACTION_DRAFT_CHANGED');
  await expect(runButton()).toBeDisabled();
  await editor.getByRole('button', { name: 'Undo mask change' }).click();
  await expect(editor.getByRole('button', { name: 'Redo mask change' })).toBeEnabled();
  await close();
  assert.equal(draftRows(), 1);

  await open();
  await expect(keep()).toBeChecked();
  await masks(2);
  const restored = await value('redactionPreview', { ...first, regions: [] });
  assert.deepEqual(restored.draft.regions, duplicated.draft.regions);
  assert.equal(restored.draft.canRedo, true);
  await editor.getByRole('button', { name: 'Redo mask change' }).click();
  await expect(editor.getByRole('button', { name: 'Redo mask change' })).toBeDisabled();
  assert.deepEqual((await value('redactionPreview', { ...first, regions: [] })).draft.regions, updated.draft.regions);
  const proofs = [await approve(180000, 124000)];
  await expect(runButton()).toBeDisabled();
  await pick(2);
  await masks(0);
  await draw();
  const second = await selection(2);
  const fourth = await selection(4);
  const secondMasks = (await preview(second)).draft.regions;
  const secondOriginalProof = await approve(150000, 140000);
  await pick(1);
  const origin = (await preview(first)).draft;
  const { binding, revision: draftRevision } = origin;
  const copiedMask = origin.regions[0];
  assert(!secondMasks.some(mask => JSON.stringify(mask) === JSON.stringify(copiedMask)));
  const copy = { projectId, targetId, sourceVersion: first.sourceVersion, request: {
    page: 1, binding, revision: draftRevision, index: 0, destination: { kind: 'selected', pages: [2, 4] },
  } };
  const cancellation = await page.evaluate(async details => {
    const operation = { ...details, operationId: crypto.randomUUID() };
    const pending = window.forge.project.redactionCopyMask(operation);
    const canceled = await window.forge.project.redactionCancelCopy(operation);
    return { canceled, pending: await pending };
  }, copy);
  assert.deepEqual(cancellation.canceled, { ok: true, value: true });
  assert.equal(cancellation.pending.error?.code, 'CANCELLED');
  const staleCopy = await invoke('redactionCopyMask', { ...copy, operationId: randomUUID(),
    request: { ...copy.request, revision: randomUUID() } });
  assert.equal(staleCopy.error?.code, 'REDACTION_DRAFT_CHANGED');

  const scope = await chooseCopyPages([2, 3, 4]);
  await runCopy().click();
  await expect(editor.getByRole('alert')).toHaveText('The mask does not fit on page or frame 3');
  await expect(editor.getByRole('button', { name: 'Page 2 Approved', exact: true })).toBeVisible();
  assert.deepEqual((await preview(second)).draft.regions, secondMasks);
  assert.deepEqual((await preview(fourth)).draft.regions, []);
  await scope.getByRole('button', { name: 'Cancel', exact: true }).click();

  await chooseCopyPages([2, 4]);
  await runCopy().click();
  await expect(editor.getByRole('status').filter({ hasText: 'Mask applied to 2 of 2 destinations' })).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Page 1 Approved', exact: true })).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Page 2 Needs review', exact: true })).toBeVisible();
  await expect(runButton()).toBeDisabled();
  assert.deepEqual((await preview(second)).draft.regions, [...secondMasks, copiedMask]);
  assert.deepEqual((await preview(fourth)).draft.regions, [copiedMask]);
  assert.deepEqual((await preview(await selection(3))).draft.regions, []);
  await close();
  assert.equal(draftRows(), 3);

  await open();
  await pick(2);
  await masks(2);
  await editor.getByRole('button', { name: 'Undo mask change' }).click();
  await masks(1);
  assert.deepEqual((await preview(second)).draft.regions, secondMasks);
  await expect(editor.getByRole('button', { name: 'Page 2 Needs review', exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'Redo mask change' }).click();
  await masks(2);
  assert.deepEqual((await preview(second)).draft.regions, [...secondMasks, copiedMask]);
  proofs.push(await approve(150000, 140000));
  assert.notEqual(proofs[1].pixelSha256, secondOriginalProof.pixelSha256);
  await pick(3);
  await masks(0);
  proofs.push(await approve(65000, 110000));
  await pick(4);
  await masks(1);
  proofs.push(await approve(178000, 136000));
  assert.deepEqual(await value('redactionCopyMask', { ...copy, operationId: randomUUID() }),
    { changedPages: [], unchangedPages: [2, 4] });
  const { files: reviewed } = await value('redactionInputs', { projectId, targetId });
  assert.deepEqual(reviewed[0].reviewedPages, [1, 2, 3, 4]);
  await expect(runButton()).toBeEnabled();
  await runButton().click();
  const publication = path.join(destination, 'publication');
  await expect.poll(() => readdir(publication).catch(() => []), { timeout: 45_000 }).toEqual(['file-0001.pdf']);
  const bytes = await readFile(path.join(publication, 'file-0001.pdf'));
  const plan = Buffer.from(JSON.stringify(proofs));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(plan.length);
  const verdict = spawnSync(nativeToolPath(executable), ['--verify-privacy-pdf'], {
    input: Buffer.concat([header, plan, bytes]), encoding: 'utf8', windowsHide: true, timeout: 15_000,
  });
  assert.ifError(verdict.error);
  assert.equal(verdict.status, 0, verdict.stderr);
  assert.deepEqual(JSON.parse(verdict.stdout).pages, proofs);
  assert.deepEqual(await readFile(sourceFile), original);
  const report = JSON.stringify((await value('datasetWorkbook', { projectId, nodeId: dataset })).workbook);
  assert.match(report, /Independent verification/u);
  for (const item of ['"binding"', '"x0"', '"canUndo"', '"history"', '"thumbnail"']) assert(!report.includes(item), item);

  // Hold the second page of the publication render after rasterization of the original snapshot.
  await app.evaluate(({ app }) => {
    const { promise, resolve } = Promise.withResolvers();
    const gate = { reached: false, release: () => {
      app.off('browser-window-created', watch);
      resolve();
    } };
    function watch(_event, renderer) {
      const contents = renderer.webContents;
      const execute = contents.executeJavaScript.bind(contents);
      contents.executeJavaScript = async (script, ...args) => {
        const result = await execute(script, ...args);
        if (script.startsWith('window.workflowPdf.raster(...[2,"rgb",') && result?.value) {
          gate.reached = true;
          await promise;
        }
        return result;
      };
    }
    globalThis.redactionRenderGate = gate;
    app.on('browser-window-created', watch);
  });
  const interruptedRun = page.evaluate(async input => {
    const api = window.forge.project;
    const events = [];
    const stop = api.onWorkflow(event => events.push(event));
    try {
      const result = await api.runWorkflow(input);
      return { result, events };
    } finally { stop(); }
  }, { projectId, nodeId: targetId });
  const changedSource = await fixture(184);
  try {
    await expect.poll(() => app.evaluate(() => globalThis.redactionRenderGate.reached), { timeout: 10_000 }).toBe(true);
    await writeFile(sourceFile, changedSource);
  } finally {
    await app.evaluate(() => globalThis.redactionRenderGate.release());
  }
  const { result: blocked, events } = await interruptedRun;
  assert(blocked.ok, JSON.stringify(blocked.error));
  assert.equal(blocked.value.success, 0);
  assert.equal(blocked.value.failed, 1);
  assert.match(events.find(event => event.nodeId === targetId && event.status?.pulse === blocked.value.pulse
    && event.status.state === 'error')?.status.detail ?? '', /approve the final preview|source or final preview changed/iu);
  assert(!events.some(event => event.signalDelivery?.pulse === blocked.value.pulse));
  assert(!events.some(event => event.nodeId === saver && event.status?.pulse === blocked.value.pulse));
  assert.deepEqual(await readdir(publication), ['file-0001.pdf']);
  assert.deepEqual(await readFile(path.join(publication, 'file-0001.pdf')), bytes);
  assert.deepEqual(await readFile(sourceFile), changedSource);

  await close();
  await open();
  await masks(0);
  const replacement = await selection();
  assert.notEqual(replacement.sourceVersion, first.sourceVersion);
  await expect(runButton()).toBeDisabled();
  const legacyMasks = [{ x0: 30, y0: 40, x1: 60, y1: 80 }];
  const legacy = await value('redactionPreview', { ...replacement, regions: legacyMasks });
  await value('redactionApprove', { ...replacement, regions: legacyMasks, approvalToken: legacy.approvalToken });
  await close();

  await open();
  await masks(1);
  await editor.getByRole('button', { name: 'Reopen approval' }).click();
  await expect(editor.getByRole('button', { name: 'Reopen approval' })).toHaveCount(0);
  await close();
  await open();
  await masks(1);
  await expect(runButton()).toBeDisabled();
  const reopened = await value('redactionPreview', { ...replacement, regions: [] });
  assert.deepEqual(reopened.draft.regions, legacyMasks);
  await keep().click();
  await expect(keep()).not.toBeChecked();
  await expect(keep()).toBeEnabled();
  await close();
  assert.equal(draftRows(), 0);
  console.log(JSON.stringify({ outcome: 'PASS', run, installed: Boolean(slot), pageNavigation: true, defaultSessionOnly: true, retainedUndoRedo: true,
    staleEditRejected: true, staleApprovalRejected: true, replacementUnreviewed: true, reopenedApprovalRetainedAsDraft: true,
    optOutClearedProjectDrafts: true, publicReportExcludesDrafts: true, selectedPageCopy: true, atomicBoundsRejection: true,
    cancelledCopy: true, staleCopyRejected: true, copiedDraftsSurvivedRestart: true, unchangedCopyPreservedApprovals: true,
    canonicalThumbnails: 4, thumbnailSourceMismatchRejected: true, thumbnailLoadingCancelable: true, partialThumbnailRetry: true,
    privacyQueueSerializesRenderers: true, queuedPreviewCanceled: true, lightweightReadsRemainAvailable: true,
    changedDuringPdfRender: 'blocked before publication signal', exactVerifiedPages: proofs.length }));
} catch (error) {
  console.error('Private mask draft evidence: ' + run);
  throw error;
} finally {
  core.close();
  if (app) await app.close();
}
