import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand } from './chrome-command.mjs';
import { translationExercises } from '../ui/src/translation-training.ts';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'typing-trainer-'));
const app = await _electron.launch({
  executablePath, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
  },
});

try {
  const page = await app.firstWindow();
  page.on('pageerror', error => console.error(error));
  page.setDefaultTimeout(18_000);
  await app.evaluate(({ BrowserWindow, dialog }, directory) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setBounds({ width: 1400, height: 950 });
    window.showInactive();
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, run);
  const api = async (method, input) => {
    const result = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert.ok(result.ok, JSON.stringify(result.error));
    return result.value;
  };
  const view = () => api('view', { renderEditorOutputs: false });
  const trainers = space => space.nodes.filter(n => n.content.typeId === 'forge.typing-trainer');
  const data = node => JSON.parse(node.content.payload);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill('Typing Trainer qualification');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await chromeCommand(page, 'New node', 'Typing Trainer');
  await expect.poll(async () => trainers((await view()).space).length).toBe(1);
  const [node] = trainers((await view()).space);
  const projectId = (await view()).space.projectId;
  const canvas = page.getByLabel('Space canvas', { exact: true });
  const card = id => canvas.locator('.react-flow__node[data-id=' + JSON.stringify(id) + ']');
  await expect(card(node.id).locator('.react-flow__handle')).toHaveCount(0);
  await page.getByRole('button', { name: 'Fit all', exact: true }).first().click();
  await card(node.id).dblclick();

  const trainer = page.getByRole('region', { name: 'Typing exercise', exact: true });
  await expect(trainer).toBeVisible();
  const click = name => trainer.getByRole('button', { name, exact: true }).click();
  const field = label => trainer.getByLabel(label, { exact: true });
  const target = trainer.getByTestId('typing-target');
  const practiceInput = field('Type the practice text');
  const sidebar = trainer.getByRole('complementary', { name: 'Typing settings' });
  await expect(sidebar).toBeVisible();
  await expect(target.locator('[data-state="current"]')).toBeVisible();
  const [settingsBox, targetBox] = await Promise.all([sidebar.boundingBox(), target.boundingBox()]);
  assert(settingsBox.x + settingsBox.width <= targetBox.x);
  const firstText = await practiceInput.getAttribute('aria-description');
  await click('Hide practice settings');
  const showSettings = trainer.getByRole('button', { name: 'Show practice settings', exact: true });
  await expect(showSettings).toHaveAttribute('aria-expanded', 'false');
  await expect(sidebar).toBeHidden();
  await expect.poll(async () => {
    const [area, line] = await Promise.all([trainer.boundingBox(), target.boundingBox()]);
    return Math.abs((area.x + area.width / 2) - (line.x + line.width / 2));
  }).toBeLessThan(2);
  await expect(practiceInput).toHaveAttribute('aria-description', firstText);
  await showSettings.press('Enter');
  await expect(sidebar).toBeVisible();
  await expect(trainer.getByRole('button', { name: 'Hide practice settings', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(async () => Math.abs((await target.boundingBox()).x - targetBox.x)).toBeLessThan(2);

  for (const label of ['Letters', 'Phrases', 'Digits', 'Russian']) await field(label).check();
  await expect(field('Words')).toBeChecked();
  await expect(field('English')).toBeChecked();
  await expect(field('Lowercase')).toBeChecked();
  await expect(field('Uppercase')).not.toBeChecked();
  await click('Start typing');
  await expect(field('Type the practice text')).toBeFocused();
  await expect(trainer.getByLabel('Active elapsed time')).toHaveText('0:00');
  let text = '';
  for (let i = 0; i < 4; i++) {
    const chunk = await practiceInput.getAttribute('aria-description');
    text += chunk;
    await page.keyboard.insertText(chunk);
  }
  assert.match(text, /[a-z]/u);
  assert.match(text, /[а-яё]/u);
  assert.match(text, /\d/u);
  assert.doesNotMatch(text, /\p{Lu}/u);
  await click('Finish');
  await expect(trainer.getByRole('region', { name: 'Exercise result' })).toContainText('100%');
  await expect(sidebar).toBeVisible();
  const duration = field('Practice duration');
  await expect(duration).toHaveCSS('appearance', 'base-select');
  await duration.click();
  await expect.poll(() => duration.evaluate(el => el.matches(':open'))).toBe(true);
  assert.equal(await duration.evaluate(el => getComputedStyle(el, '::picker(select)').appearance), 'base-select');
  await page.keyboard.press('Escape');
  await expect.poll(() => duration.evaluate(el => el.matches(':open'))).toBe(false);
  await expect(trainer).toBeVisible();
  await duration.selectOption('timed');
  await field('Minutes').focus();
  await expect(field('Minutes')).toHaveCSS('outline-style', 'none');
  await expect(field('Minutes')).toHaveCSS('border-top-width', '0px');
  await field('Minutes').fill('2');
  await field('Minutes').press('Enter');
  await expect(trainer.getByLabel('Time remaining')).toHaveText('2:00');
  await page.clock.install();
  await click('Start typing');
  const preview = await practiceInput.getAttribute('aria-description');
  await page.keyboard.insertText(Array.from(preview)[0]);
  await expect(target).toHaveAttribute('data-cursor', '1');
  await click('Hide practice settings');
  await expect(sidebar).toBeHidden();
  await expect(practiceInput).toBeFocused();
  await expect(target).toHaveAttribute('data-cursor', '1');
  const adjacent = target.locator('[data-index="2"]');
  assert.equal(await adjacent.evaluate(el => el.style.getPropertyValue('--glyph-column')), '1');
  await page.clock.fastForward(120_200);
  await expect(trainer.getByRole('region', { name: 'Exercise result' })).toContainText('100%');
  await expect(trainer.getByLabel('Time remaining')).toHaveText('0:00');
  await expect.poll(async () => data(trainers((await view()).space)[0]).lastResult?.durationMs).toBe(120_000);

  await click('Show practice settings');
  await field('Custom text').check();
  await trainer.getByRole('textbox', { name: 'Practice text', exact: true }).fill('ab в9');
  await click('Start typing');
  await page.keyboard.type('ax');
  await expect(target.locator('[data-state="error"]')).toHaveText('b');
  await page.keyboard.press('Backspace');
  await expect(target.locator('[data-state="current"]')).toHaveText('b');
  await page.keyboard.type('b ');
  await expect(target.locator('[data-state="correct"]')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(trainer.getByRole('button', { name: 'Resume' })).toBeVisible();
  await click('Resume');
  await expect(field('Type the practice text')).toBeFocused();
  await page.keyboard.insertText('в9');
  await expect(trainer.getByRole('region', { name: 'Exercise result' })).toContainText('83.3%');
  await expect(trainer.getByRole('region', { name: 'Exercise result' })).toContainText('b → x');

  await expect.poll(async () => data(trainers((await view()).space)[0]).lastResult?.attempts).toBe(6);
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await page.getByRole('button', { name: 'Fit all', exact: true }).first().click();
  await card(node.id).dblclick();
  await expect(trainer.getByRole('textbox', { name: 'Practice text', exact: true })).toHaveValue('ab в9', { timeout: 15_000 });
  await trainer.getByText('Last result', { exact: true }).first().click();
  await expect(trainer.getByRole('region', { name: 'Last result' })).toContainText('83.3%');
  await page.getByRole('navigation', { name: 'Workspace path' }).getByRole('button', { name: 'Back', exact: true }).click();
  await expect(canvas).toBeVisible();

  const apply = async change => api('apply', { projectId, operationId: randomUUID(), baseRevision: (await view()).revision, change });
  const [original] = trainers((await view()).space);
  await apply({ kind: 'paste', nodes: [original], groups: [], links: [] });
  const [first, copy] = trainers((await view()).space);
  assert.equal(data(first).lastResult.attempts, 6);
  assert.equal(data(copy).customText, 'ab в9');
  assert.equal(data(copy).lastResult, undefined);
  await apply({ kind: 'deleteNode', id: node.id });
  const remaining = trainers((await view()).space);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, copy.id);
  assert.equal(data(remaining[0]).lastResult, undefined);
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await chromeCommand(page, 'New node', 'Translation Trainer');
  const translationNodes = async () => (await view()).space.nodes.filter(n => n.content.typeId === 'forge.translation-trainer');
  const [translationNode] = await translationNodes();
  await page.getByRole('button', { name: 'Fit all', exact: true }).first().click();
  await card(translationNode.id).dblclick();

  const translation = page.getByRole('region', { name: 'Translation exercise', exact: true });
  const direction = translation.getByLabel('Translation direction');
  const answer = translation.getByRole('textbox', { name: 'Your translation' });
  const prompt = translation.locator('.translation-prompt p');
  const translationClick = name => translation.getByRole('button', { name, exact: true }).click();
  const answerFrom = async (direction, category) => {
    const text = await prompt.innerText();
    const exercise = translationExercises({ direction, category }).find(item => item.source === text);
    assert(exercise);
    await answer.fill(exercise.answers.at(-1).toUpperCase());
    await answer.press('Enter');
    await expect(translation.getByRole('region', { name: 'Translation feedback' })).toContainText('Matches a reference');
  };
  await expect(direction).toHaveValue('ruEn');
  await expect(translation.getByRole('radio', { name: 'Expressions' })).toBeChecked();
  await expect(translation.getByRole('radio', { name: 'Words', exact: true })).toHaveCount(0);
  await translationClick('Start practice');
  await expect(prompt).toHaveAttribute('lang', 'ru');
  await expect(answer).toBeFocused();
  const beforeToggle = await prompt.innerText();
  await translationClick('Hide practice settings');
  await expect(prompt).toHaveText(beforeToggle);
  await answerFrom('ruEn', 'expressions');
  await translationClick('Next');
  await expect(prompt).not.toHaveText(beforeToggle);
  await translationClick('Skip');
  await expect(translation.getByRole('region', { name: 'Translation feedback' })).toContainText('Skipped');
  await translationClick('Next');
  await answer.fill('This wording is deliberately outside the reference set.');
  await translationClick('Check translation');
  await expect(translation.getByRole('region', { name: 'Translation feedback' })).toContainText('Compare your translation');
  await translationClick('Accept my translation');
  await translationClick('Finish');
  await expect.poll(async () => data((await translationNodes())[0]).lastResult).toEqual({
    direction: 'ruEn', category: 'expressions', total: 3, matched: 1, selfAccepted: 1, skipped: 1,
  });

  await translationClick('Show practice settings');
  await direction.selectOption('enRu');
  await translation.getByRole('radio', { name: 'Sentences' }).check();
  await translationClick('Start practice');
  await expect(prompt).toHaveAttribute('lang', 'en');
  await expect(answer).toHaveAttribute('lang', 'ru');
  await answerFrom('enRu', 'sentences');
  await translationClick('Finish');
  const expected = { direction: 'enRu', category: 'sentences', total: 1, matched: 1, selfAccepted: 0, skipped: 0 };
  await expect.poll(async () => data((await translationNodes())[0]).lastResult).toEqual(expected);
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await page.getByRole('button', { name: 'Fit all', exact: true }).first().click();
  await card(translationNode.id).dblclick();
  await expect(direction).toHaveValue('enRu');
  await expect(translation.getByRole('radio', { name: 'Sentences' })).toBeChecked();
  await translation.getByText('Last result', { exact: true }).first().click();
  await expect(translation.getByRole('region', { name: 'Last result' })).toContainText('English → Russian');
  const [translationOriginal] = await translationNodes();
  await apply({ kind: 'paste', nodes: [translationOriginal], groups: [], links: [] });
  const translationCopies = await translationNodes();
  assert.deepEqual(data(translationCopies[0]).lastResult, expected);
  assert.deepEqual(data(translationCopies[1]), { direction: 'enRu', category: 'sentences' });
  assert(!translationOriginal.content.payload.includes('deliberately'));
  const practiceLogs = async () => (await api('logsPage', { before: null, query: 'component:practice' })).rows;
  await expect.poll(practiceLogs).toEqual(expect.arrayContaining([
    expect.objectContaining({ summary: 'Add Translation Trainer', outcome: 'success' }),
    expect.objectContaining({ summary: 'Save Translation Trainer', outcome: 'success',
      details: expect.objectContaining({ nodeId: translationNode.id }) }),
    expect.objectContaining({ summary: 'Save Typing Trainer', outcome: 'success' }),
  ]));
  assert.doesNotMatch(JSON.stringify(await practiceLogs()), /deliberately|ab в9|selfAccepted/);
  console.log('Typing Trainer and Translation Trainer passed. Evidence:', run);
} catch (error) {
  const page = await app.firstWindow();
  console.error((await page.locator('body').innerText()).slice(0, 3000));
  await page.screenshot({ path: path.join(run, 'failure.png'), timeout: 5000 }).catch(() => {});
  throw error;
} finally {
  await app.close();
}
