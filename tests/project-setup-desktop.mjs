import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, operationNotice } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'project-setup-'));
const title = 'Project Setup test';
const project = path.join(run, title);
const ssh = path.join(project, '.ssh');
const key = path.join(ssh, 'deploy-test');
const app = await _electron.launch({ executablePath: electron, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'profile'),
} });

try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await app.evaluate(({ BrowserWindow, dialog }, folder) => {
    BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).webContents.setBackgroundThrottling(false);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, run);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill(title);
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page.getByLabel('Space canvas', { exact: true })).toBeVisible();
  await chromeCommand(page, 'New node', 'Project Setup');
  const card = page.getByRole('article', { name: 'Project Setup' });
  const button = (owner, name) => owner.getByRole('button', { name, exact: true });
  const status = card.getByRole('status');
  await expect(card).toBeVisible();
  await card.locator('.card-head').dblclick();
  await expect(card).toBeVisible();
  await expect(card.locator('.card-head svg')).toHaveCount(1);
  for (const [label, relative, expected] of [
    ['History example', '.history/00-READ-FIRST.txt', /2026-12-10T17:39:14.324Z/],
    ['README example', 'README.md', /# Example project/],
    ['Agent instructions', 'AGENTS.md', /\.history\/00-READ-FIRST.txt/],
  ]) {
    const file = path.join(project, relative);
    await button(card, label).click();
    await expect(status).toHaveText('Created ' + relative);
    const content = await readFile(file, 'utf8');
    assert.match(content, expected);
    if (relative === 'AGENTS.md') {
      assert.match(content, /^## Principles$/m);
      assert.deepEqual(content.match(/^### \d+\. .+$/gm), [
        '### 1. Structural Backbone',
        '### 2. Trace-Reversible Workflow',
        '### 3. Absolute Transparency',
        '### 4. Non-Monolithic Modularity',
        '### 5. Defined Terms First',
        '### 6. Automate Everything',
        '### 7. Roadmap Checkpoints',
        '### 8. Two-Way Verification',
        '### 9. Intent Before Implementation',
        '### 10. Root Cause First',
        '### 11. Minimal Sufficient Complexity',
        '### 12. Single Source of Truth',
        '### 13. Independent Review',
        '### 14. Test Before Implementation',
        '### 15. Proportional Rigor',
      ]);
    }
    await writeFile(file, 'Existing content');
    await button(card, label).click();
    await expect(status).toContainText('File already exists');
    assert.equal(await readFile(file, 'utf8'), 'Existing content');
    console.log('PASS', label, 'creation and collision');
  }
  const dialog = page.getByRole('dialog', { name: 'SSH key pair' });
  async function createKey(name) {
    await button(card, 'SSH key pair').click();
    await dialog.getByLabel('Key name').fill(name);
    await button(dialog, 'Create key pair').click();
  }
  await button(card, 'SSH key pair').click();
  await button(dialog, 'Cancel').click();
  await assert.rejects(readdir(ssh), { code: 'ENOENT' });
  await createKey('deploy-test');
  await expect(status).toContainText('Created .ssh/deploy-test');
  const pub = await readFile(key + '.pub', 'utf8');
  assert.match(pub, /^ssh-ed25519 /);
  assert.equal(execFileSync('ssh-keygen', ['-y', '-f', key], { encoding: 'utf8' }).trim(), pub.trim());
  await createKey('deploy-test');
  await expect(status).toContainText('already exists');
  assert.equal(await readFile(key + '.pub', 'utf8'), pub);
  for (const suffix of ['', '.pub']) {
    const name = suffix ? 'public-only' : 'private-only';
    const existing = path.join(ssh, name + suffix);
    await writeFile(existing, 'Existing content');
    await createKey(name);
    await expect(status).toContainText('.ssh/' + name);
    await expect(status).toContainText('already exists');
    assert.equal(await readFile(existing, 'utf8'), 'Existing content');
    await assert.rejects(readFile(path.join(ssh, name + (suffix ? '' : '.pub'))), { code: 'ENOENT' });
  }
  const journal = path.join(project, '.history');
  const records = await Promise.all((await readdir(journal)).filter(name => name.includes('_setup')).map(name => readFile(path.join(journal, name), 'utf8')));
  assert.equal(records.length, 4);
  assert(records.every(entry => entry.includes('Activated by: User') && !entry.includes('deploy-test')));
  await expect.poll(async () => {
    const result = await page.evaluate(() => window.forge.project.logsPage({ before: null, query: 'component:project setup', limit: 50 }));
    return result.value.rows.filter(row => row.outcome === 'success' && records.some(entry => entry.includes('[' + row.correlationId + ']'))).length;
  }).toBe(4);
  console.log('PASS SSH key pair, cancellation, matching keys and both single-file collisions');
  await chromeCommand(page, 'File', 'Archive');
  await expect(operationNotice(page, 'Archive', 'success')).toBeVisible();
  const folder = path.join(project, '.archive');
  const archive = path.join(folder, (await readdir(folder))[0]);
  const entries = execFileSync('tar', ['-tf', archive], { encoding: 'utf8' }).split(/\r?\n/);
  assert(entries.includes('.ssh/deploy-test') && entries.includes('.ssh/deploy-test.pub'));
  console.log('PASS full archive includes .ssh');
} finally {
  await app.close();
  await unlink(key).catch(() => {});
  await unlink(key + '.pub').catch(() => {});
  for (const name of await readdir(path.join(project, '.archive')).catch(() => [])) {
    await unlink(path.join(project, '.archive', name));
  }
}
