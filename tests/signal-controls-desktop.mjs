import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'signal-controls-'));
const app = await _electron.launch({ executablePath: electron, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });
try {
  const page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(window => { window.show(); window.webContents.setBackgroundThrottling(false); });
  await window.dispose();
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    globalThis.testSystemNow = Date.now;
  }, run);
  const button = (owner, name) => owner.getByRole('button', { name, exact: true });
  const call = (method, args) => page.evaluate(([method, args]) => window.forge.project[method](args), [method, args]);
  async function value(method, args) {
    const reply = await call(method, args);
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value;
  }
  async function apply(change) {
    const view = await value('view');
    return value('apply', { projectId: view.space.projectId, baseRevision: view.revision, operationId: randomUUID(), change });
  }
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Signals');
  await button(page, 'Create project').click();
  await expect(page.getByRole('heading', { name: 'Signals', exact: true })).toBeVisible();
  await expect(button(page, 'Import files')).toBeEnabled();
  const instruments = [
    ['signal-button', 'Signal Button', { width: 350, height: 230 }, 'red'],
    ['signal-schedule', 'Signal Schedule', { width: 205, height: 185 }, 'blue'],
    ['signal-timer', 'Signal Timer', undefined, 'teal'],
  ];
  for (const [index, [type, label, size]] of instruments.entries()) {
    await apply({ kind: 'add', node: { id: randomUUID(), label, position: { x: index * 270, y: 100 }, size, content: {
        kind: 'portal', typeId: 'forge.' + type, plainId: randomUUID(), schemaVersion: 1, payload: '{}',
      } },
    });
  }
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await button(page, 'Fit all').click();
  const article = name => page.getByRole('article', { name, exact: true });
  for (const [, label, , color] of instruments) {
    const instrument = article(label);
    await expect(instrument).toHaveCSS('width', '232px');
    await expect(instrument).toHaveCSS('height', '232px');
    await expect(instrument).toHaveCSS('border-top-width', '1px');
    await expect(instrument).toHaveCSS('box-shadow', 'none');
    await expect(instrument.locator('.signal-case')).toHaveCount(0);
    await expect(instrument.locator('.card-head, .card-resize')).toHaveCount(0);
    const parts = await instrument.evaluate(element => {
      const box = element.getBoundingClientRect();
      return [...element.querySelectorAll('button, input, select, .signal-footer, .space-port, .signal-face')].every(part => {
        const member = part.getBoundingClientRect();
        return member.left >= box.left && member.top >= box.top && member.right <= box.right && member.bottom <= box.bottom &&
          getComputedStyle(part).boxShadow === 'none';
      });
    });
    assert(parts, 'Visible controls and output stay inside ' + label);
    const surface = instrument.locator('.signal-surface');
    await expect(surface).toHaveCSS('border-top-left-radius', label === 'Signal Schedule' ? '0px' : '50%');
    await expect(instrument.locator('.signal-wireframe, .signal-indicator')).toHaveCount(0);
    await expect(instrument.locator('.signal-footer')).toHaveCSS('border-top-width', '0px');
    const face = await surface.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const card = element.closest('.signal-instrument').getBoundingClientRect();
      return { width: bounds.width / card.width, centerX: bounds.left + bounds.width / 2 - card.left - card.width / 2 };
    });
    assert(face.width >= .60 && face.width <= .70 && Math.abs(face.centerX) < 1, 'The face is centered at 60–70% of card width');
    const initial = await surface.evaluate(element => getComputedStyle(element).borderTopColor);
    await instrument.click({ button: 'right', position: { x: 15, y: 15 } });
    await page.getByRole('menuitem', { name: 'Color', exact: true }).click();
    await page.getByRole('menuitemradio', { name: color[0].toUpperCase() + color.slice(1), exact: true }).click();
    await expect(instrument).toHaveAttribute('data-space-color', color);
    await expect(surface).not.toHaveCSS('border-top-color', initial);
    const accent = await surface.evaluate(element => getComputedStyle(element).borderTopColor);
    for (const port of await instrument.locator('.space-port').all()) await expect(port).toHaveCSS('border-top-color', accent);
    await expect(instrument.locator('button').first()).toHaveCSS('border-top-color', accent);
  }

  await chromeCommand(page, 'New node', 'Indicator');
  const indicator = article('Indicator');
  await expect(indicator).toBeVisible();
  await expect(indicator).toHaveCSS('border-top-width', '0px');
  const indicatorLens = indicator.locator('.signal-indicator-lens');
  await expect(indicatorLens).toHaveCSS('box-shadow', 'none');
  await expect(indicatorLens).toHaveCSS('clip-path', /^path\(/);
  const placement = await indicator.evaluate(element => {
    const rect = selector => element.querySelector(selector).getBoundingClientRect();
    const label = rect('.signal-indicator-input');
    const bulb = rect('.signal-indicator-bulb');
    const port = rect('.space-port.target');
    return label.right < bulb.left && label.left >= port.right &&
      Math.abs(label.top + label.height / 2 - port.top - port.height / 2) < 1;
  });
  assert(placement, 'Signal must fit between the input and bulb without overlap.');
  await expect(indicatorLens).toHaveCSS('background-image', 'none');
  await expect(indicator.locator('.card-head, .card-title, .card-resize, .space-port.source')).toHaveCount(0);
  const signalInput = indicator.locator('.space-port.target');
  await expect(signalInput).toHaveCount(1);
  await expect(signalInput).toHaveAttribute('data-required', 'true');
  const graph = (await value('view')).space;
  const indicatorId = graph.nodes.find(node => node.content.typeId === 'forge.indicator').id;
  const buttonId = graph.nodes.find(node => node.content.typeId === 'forge.signal-button').id;
  await chromeCommand(page, 'View', 'Data Links…');
  const indicatorLinks = page.getByRole('region', { name: 'Data Links' });
  await indicatorLinks.getByLabel('Source port').selectOption(buttonId + ':signal');
  await indicatorLinks.getByLabel('Target port').selectOption(indicatorId + ':trigger');
  await button(indicatorLinks, 'Connect').click();
  await button(indicatorLinks, 'Close links').click();
  await expect(signalInput).toHaveAttribute('data-connected', 'true');
  await page.evaluate(() => {
    window.testIndicatorFlashes = [];
    document.addEventListener('animationstart', event => {
      if (event.animationName !== 'indicator-flash') return;
      const flash = getComputedStyle(event.target);
      window.testIndicatorFlashes.push([flash.backgroundColor, flash.animationIterationCount, flash.animationDuration]);
    });
  });
  const flashes = () => page.evaluate(() => window.testIndicatorFlashes);
  const history = path.join(run, 'Signals', '.history');
  const indicatorRecords = async () => (await readdir(history)).filter(name => name.includes('_indicator_')).sort();
  const flash = indicator.locator('.signal-indicator-flash');
  const send = button(article('Signal Button'), 'Send signal');
  await send.click();
  await expect(article('Signal Button')).toHaveAttribute('data-state', 'done');
  await expect.poll(flashes).toEqual([['rgb(255, 255, 255)', '1', '0.45s']]);
  await expect(flash).toHaveCount(0);
  await indicator.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Color', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Blue', exact: true }).click();
  await expect(indicator).toHaveAttribute('data-space-color', 'blue');
  await expect(indicatorLens).toHaveCSS('background-color', 'rgb(49, 95, 155)');
  await send.click();
  await expect.poll(flashes).toEqual([['rgb(255, 255, 255)', '1', '0.45s'], ['rgb(49, 95, 155)', '1', '0.45s']]);
  await expect(flash).toHaveCount(0);
  await expect(article('Signal Button')).toHaveAttribute('data-state', 'done');
  const records = await indicatorRecords();
  assert.equal(records.length, 2);
  const pulses = new Set();
  for (const name of records) {
    const line = await readFile(path.join(history, name), 'utf8');
    const match = /^(\S+) — Manual · Signal Button — Indicator — Success \[([\da-f-]{36})\] — Forge .+\n$/.exec(line);
    assert(match, line);
    assert(Number.isFinite(Date.parse(match[1])), line);
    pulses.add(match[2]);
  }
  assert.equal(pulses.size, 2);
  await expect(article('Signal Button').getByText('Pulse sent')).toHaveCount(0);
  const timer = article('Signal Timer');
  const interval = timer.getByLabel('Delay (minutes)');
  const repeat = timer.getByRole('checkbox', { name: 'Repeat' });
  await expect(repeat).not.toBeChecked();
  await expect(repeat).toHaveCSS('width', '13px');
  await expect(repeat).toHaveCSS('border-top-width', '1px');
  await expect(interval).toHaveAttribute('type', 'text');
  await interval.click();
  await expect(interval).toBeFocused();
  await page.keyboard.type('5');
  await expect(interval).toBeFocused();
  await expect(interval).toHaveValue('5');
  await button(timer, 'Save signal settings').click();
  await expect(timer.getByLabel('Time until next pulse')).toHaveText(/00:0[45]:[0-5][0-9]/);
  const schedule = article('Signal Schedule');
  const dateField = schedule.getByLabel('Date and time');
  await dateField.click();
  await page.keyboard.type('2099-06-16 14:30');
  await expect(dateField).toBeFocused();
  await expect(dateField).toHaveValue('2099-06-16 14:30');
  await button(schedule, 'Open date picker').click();
  const picker = page.getByRole('dialog', { name: 'Choose date and time' });
  await expect(button(picker, '2099-06-16')).toHaveAttribute('aria-pressed', 'true');
  await button(picker, '2099-06-17').click();
  await picker.getByLabel('Time', { exact: true }).fill('15:45');
  if (process.env.FORGE_SIGNAL_CAPTURE === '1') await page.screenshot({ path: path.join(run, 'signal-date-picker.png') });
  await button(picker, 'Use date').click();
  await expect(dateField).toHaveValue('2099-06-17 15:45');
  await button(schedule, 'Save signal settings').click();
  await expect(schedule.locator('time')).toHaveAttribute('datetime', /^2099-06-17T/);
  const final = await value('view');
  const scheduleId = final.space.nodes.find(node => node.label === 'Signal Schedule').id;
  const config = label => JSON.parse(final.space.nodes.find(node => node.label === label).content.payload).config;
  assert.equal(config('Signal Timer').minutes, 5);
  assert.match(config('Signal Schedule').date, /^2099-06-17T/);
  if (process.env.FORGE_SIGNAL_CAPTURE === '1') {
    await page.screenshot({ path: path.join(run, 'signal-controls.png') });
  }
  await interval.fill('');
  await button(timer, 'Save signal settings').click();
  await expect(timer.getByLabel('Time until next pulse')).toHaveText('--:--:--');

  const calendarId = randomUUID();
  const ordinaryMark = { id: randomUUID(), date: '2099-06-17', label: 'Regular mark', color: 'blue', task: false };
  await apply({ kind: 'add', node: { id: calendarId, label: 'Calendar', position: { x: 270, y: 510 },
    content: { kind: 'portal', typeId: 'forge.calendar', plainId: randomUUID(), schemaVersion: 1,
      payload: JSON.stringify({ entries: [ordinaryMark] }) } } });
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await button(page, 'Fit all').click();
  await openSpaceNode(page, page.locator('.react-flow__node[data-id="' + calendarId + '"]'));
  const dateLabel = await page.evaluate(() => {
    const date = new Date();
    return new Date(date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  });
  const calendar = page.getByRole('region', { name: 'Calendar', exact: true });
  await button(calendar, dateLabel).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add schedule mark', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Add schedule mark' });
  await editor.getByLabel('Title').fill('Nightly check');
  await editor.getByLabel('Date', { exact: true }).fill('2099-06-17');
  await editor.getByLabel('Time', { exact: true }).fill('27:80');
  await expect(button(editor, 'Add entry')).toBeDisabled();
  await editor.getByLabel('Time', { exact: true }).fill('23:10');
  await button(editor, 'Add entry').click();
  await expect(editor).toHaveCount(0);
  await button(page, 'Back').click();
  await expect(button(page, 'Import files')).toBeEnabled();
  const readEntries = async () => {
    const { space } = await value('view');
    return JSON.parse(space.nodes.find(node => node.id === calendarId).content.payload).entries;
  };
  const mark = (await readEntries()).find(entry => entry.label === 'Nightly check');
  assert.equal(mark.scheduleTime, '23:10');
  await page.evaluate(() => {
    window.forge.project.onWorkflow(event => {
      if (event.signalSchedules) window.testSignalSchedules = event.signalSchedules;
    });
  });
  await chromeCommand(page, 'View', 'Data Links…');
  const links = page.getByRole('region', { name: 'Data Links' });
  await links.getByLabel('Source port').selectOption(calendarId + ':schedules');
  await links.getByLabel('Target port').selectOption(scheduleId + ':schedule');
  await button(links, 'Connect').click();
  const select = schedule.getByLabel('Calendar mark');
  await expect(select).toBeVisible();
  await expect(select.locator('option')).toHaveCount(2);
  await button(links, 'Close links').click();
  await select.selectOption(mark.id);
  await button(schedule, 'Save signal settings').click();
  const expectedTime = time => new Date(mark.date + 'T' + time).valueOf();
  const armed = () => page.evaluate(id => window.testSignalSchedules?.[id] ?? null, scheduleId);
  await expect.poll(armed).toBe(expectedTime('23:10'));
  await expect(schedule.locator('time')).toHaveAttribute('datetime', new Date(expectedTime('23:10')).toISOString());
  const savedSchedule = (await value('view')).space;
  const selection = JSON.parse(savedSchedule.nodes.find(node => node.id === scheduleId).content.payload).config;
  assert.equal(selection.scheduleEntryId, mark.id);
  const wire = savedSchedule.links.find(link => link.target.nodeId === scheduleId && link.target.portId === 'schedule');
  assert.equal(wire.dataType, 'CalendarSchedules');
  await apply({ kind: 'disconnect', id: wire.id });
  await expect.poll(armed).toBe(null);
  await apply({ kind: 'connect', id: randomUUID(), source: wire.source, target: wire.target });
  await expect.poll(armed).toBe(expectedTime('23:10'));
  await apply({ kind: 'editCalendar', id: calendarId, entries: [ordinaryMark, { ...mark, scheduleTime: '23:11' }] });
  await expect.poll(armed).toBe(expectedTime('23:11'));
  await apply({ kind: 'editCalendar', id: calendarId, entries: [ordinaryMark] });
  await expect.poll(armed).toBe(null);
  await apply({ kind: 'editCalendar', id: calendarId, entries: [ordinaryMark, mark] });
  await expect.poll(armed).toBe(expectedTime('23:10'));
  await app.evaluate((_, near) => {
    const now = Date.now;
    const offset = near - now();
    Date.now = () => now() + offset;
  }, expectedTime('23:12') - 4000);
  await apply({ kind: 'editCalendar', id: calendarId, entries: [ordinaryMark, { ...mark, scheduleTime: '23:12' }] });
  await expect(schedule).toHaveAttribute('data-state', 'done', { timeout: 10_000 });
  await expect.poll(armed).toBe(null);
  const completed = (await readEntries()).find(entry => entry.id === mark.id);
  assert.equal(completed.done, true);
  assert.ok(completed.completion.revision > 0);
  assert.match(completed.completion.occurredAt, /^\d{4}-\d\d-\d\dT.+Z$/);
  assert.equal((await readEntries()).find(entry => entry.id === ordinaryMark.id).done, undefined);
  const completionEvents = async () => (await value('logsPage', { before: null, query: 'Complete Calendar schedule mark' })).rows;
  await expect.poll(async () => (await completionEvents()).length).toBe(1);
  const [completionEvent] = await completionEvents();
  assert.equal(completionEvent.severity, 'info');
  assert.equal(completionEvent.details.trigger, 'scheduled-date');
  assert.equal(completionEvent.details.nodeId, calendarId);
  assert.equal(completionEvent.details.revision, completed.completion.revision);

  const calendarNode = page.locator('.react-flow__node[data-id="' + calendarId + '"]');
  await page.evaluate(({ projectId, calendarId }) => {
    localStorage.setItem(`forge.calendar-month:${projectId}:${calendarId}`, '2099-06');
  }, { projectId: savedSchedule.projectId, calendarId });
  await openSpaceNode(page, calendarNode);
  const doneMark = calendar.getByRole('button', { name: 'Nightly check, Schedule mark, Done', exact: true });
  await expect(doneMark.first().getByText('Done', { exact: true })).toBeVisible();
  await button(page, 'Back').click();
  await chromeCommand(page, 'File', 'Close Project');
  const recent = page.getByRole('region', { name: 'Recent projects' });
  await button(recent, 'Signals').click();
  await expect(async () => {
    if (!await calendar.isVisible()) await openSpaceNode(page, calendarNode);
    await expect(doneMark.first()).toBeVisible({ timeout: 600 });
  }).toPass({ timeout: 6000 });
  assert.deepEqual((await readEntries()).find(entry => entry.id === mark.id).completion, completed.completion);
  await button(page, 'Back').click();

  const saver = randomUUID();
  await apply({ kind: 'add', node: { id: saver, label: 'Saver', position: { x: 560, y: 510 },
    content: { kind: 'portal', typeId: 'forge.saver', plainId: randomUUID(), schemaVersion: 1, payload: '{}' } } });
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: scheduleId, portId: 'signal' },
    target: { nodeId: saver, portId: 'trigger' } });
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: saver, portId: 'signal' },
    target: { nodeId: indicatorId, portId: 'trigger' } });
  await app.evaluate((_, near) => {
    const now = Date.now;
    const offset = near - now();
    Date.now = () => now() + offset;
  }, expectedTime('23:13') - 4000);
  await apply({ kind: 'editCalendar', id: calendarId, entries: [ordinaryMark, { ...completed, scheduleTime: '23:13' }] });
  await expect(schedule.locator('.signal-status')).toHaveText('One or more workflow actions failed.', { timeout: 10_000 });
  const pending = (await readEntries()).find(entry => entry.id === mark.id);
  assert.equal(pending.done, undefined);
  assert.equal(pending.completion, undefined);
  assert.equal((await completionEvents()).length, 1);
  assert.equal((await flashes()).length, 2, 'A failed Saver must not send a pulse');
  assert.deepEqual(await indicatorRecords(), records, 'A blocked pulse must not be recorded as an Indicator activation');

  const relay = randomUUID();
  const add = (id, type, label, payload = {}) => apply({ kind: 'add', node: { id, label, position: { x: 800, y: 680 },
    content: { kind: 'portal', typeId: 'forge.' + type, plainId: randomUUID(), schemaVersion: 1, payload: JSON.stringify(payload) } } });
  const connect = (source, port, target, input) => apply({ kind: 'connect', id: randomUUID(),
    source: { nodeId: source, portId: port }, target: { nodeId: target, portId: input } });
  await add(relay, 'junction', 'Relay', 'Signal');
  await connect(buttonId, 'signal', relay, 'in');
  const parallelIndicators = [indicatorId, ...Array.from({ length: 23 }, () => randomUUID())];
  for (const [index, id] of parallelIndicators.entries()) {
    if (index) await add(id, 'indicator', 'Parallel Indicator ' + index);
    await connect(index ? relay : buttonId, index ? 'out' : 'signal', id, 'trigger');
  }
  await page.evaluate(() => {
    window.testSignalDeliveries = [];
    window.forge.project.onWorkflow(event => {
      if (event.signalDelivery) window.testSignalDeliveries.push(event.signalDelivery);
    });
  });
  const sent = await value('runWorkflow', { projectId: savedSchedule.projectId, nodeId: buttonId });
  assert.equal(sent.failed, 0);
  const deliveries = await page.evaluate(() => window.testSignalDeliveries);
  assert.equal(deliveries.length, 1);
  const [delivery] = deliveries;
  assert.equal(delivery.sourceId, buttonId);
  assert.equal(delivery.pulse, sent.pulse);
  assert(Number.isSafeInteger(delivery.signalAt));
  assert.deepEqual(delivery.targets.map(target => target.nodeId).sort(), parallelIndicators.sort());
  assert(delivery.targets.every(target => target.indicator && target.portId === 'trigger'));
  const added = (await indicatorRecords()).filter(name => !records.includes(name));
  assert.equal(added.length, parallelIndicators.length);
  for (const name of added) {
    const line = await readFile(path.join(history, name), 'utf8');
    assert(line.startsWith(new Date(delivery.signalAt).toISOString() + ' — '), line);
    assert(line.includes('[' + sent.pulse + ']'), line);
  }
  const schedulerProject = path.join(run, 'Scheduler');
  await mkdir(schedulerProject);
  const parallel = await app.evaluate(async (_, { moduleUrl, directory }) => {
    const require = process.getBuiltinModule('module').createRequire(moduleUrl);
    const { WorkflowRunner } = require(process.getBuiltinModule('url').fileURLToPath(moduleUrl));
    const { PrivacyWork } = require(process.getBuiltinModule('url').fileURLToPath(new URL('./privacy-work.mjs', moduleUrl)));
    const privateWork = new PrivacyWork(process.getBuiltinModule('path').join(directory, 'Profile'));
    const nodes = [['source', 'signal-button'], ['slow', 'metadata-cleaner'], ['fast', 'metadata-cleaner'],
      ['dependent', 'metadata-cleaner'], ['afterFast', 'indicator']]
      .map(([id, type]) => ({ id, label: id, content: { typeId: 'forge.' + type, payload: '{}' } }));
    const wire = (source, target, dataType = 'Signal') => ({ id: source + '-' + target, dataType, source: { nodeId: source },
      target: { nodeId: target, portId: dataType === 'Signal' ? 'trigger' : 'files' } });
    const links = [wire('source', 'slow'), wire('source', 'fast'), wire('source', 'dependent'),
      wire('slow', 'dependent', 'FileCollection'), wire('fast', 'afterFast')];
    const releaseSlow = Promise.withResolvers();
    const fastDispatched = Promise.withResolvers();
    const entered = [];
    const fileReads = [];
    const events = [];
    const runner = new WorkflowRunner(async command => {
      if (command.kind === 'view') return { ok: true, value: { space: { nodes, links } } };
      if (command.kind === 'linkedAssets') {
        fileReads.push({ targetId: command.targetId, linkId: command.linkId });
        return { ok: true, value: { sourceRevision: 'slow-output', total: 1, nextOffset: null,
          items: [{ versionId: 'slow-file', name: 'photo.png', format: 'png', bytes: 100 }] } };
      }
      if (command.kind !== 'runMetadataCleaner') return { ok: false, error: {
        code: 'UNEXPECTED_COMMAND', message: command.kind,
      } };
      entered.push(command.targetId);
      if (command.targetId === 'slow') await releaseSlow.promise;
      return { ok: true, value: { cleaned: 1, failed: 0 } };
    }, () => directory, (_project, nodeId, status, _view, _schedules, pulse) => {
      if (pulse) events.push(pulse);
      if (pulse?.sourceId === 'fast') fastDispatched.resolve();
      if (status?.state === 'running' && nodeId !== 'source') events.push({ nodeId, signalAt: status.signalAt });
    }, undefined, undefined, undefined, undefined, undefined, privateWork);
    const workflow = runner.run('project', 'source');
    let timeout;
    const advanced = await Promise.race([fastDispatched.promise.then(() => true),
      new Promise(resolve => { timeout = setTimeout(resolve, 4000, false); })]);
    clearTimeout(timeout);
    const beforeRelease = [...entered];
    const readsBeforeRelease = [...fileReads];
    releaseSlow.resolve();
    const result = await workflow;
    return { advanced, beforeRelease, readsBeforeRelease, entered, fileReads, events, result };
  }, { moduleUrl: pathToFileURL(path.join(root, 'apps/desktop/workflow-runner.mjs')).href, directory: schedulerProject });
  assert(parallel.advanced, 'A ready downstream branch waited for unrelated work');
  assert.deepEqual(parallel.beforeRelease.sort(), ['fast', 'slow']);
  assert.deepEqual(parallel.readsBeforeRelease, []);
  assert.deepEqual(parallel.fileReads, [{ targetId: 'dependent', linkId: 'slow-dependent' }]);
  assert.equal(parallel.entered.at(-1), 'dependent');
  assert.equal(parallel.result.value.failed, 0);
  assert.equal(parallel.result.value.success, 3);
  const initialDelivery = parallel.events.find(event => event.sourceId === 'source');
  assert(parallel.events.filter(event => event.nodeId).every(event => event.signalAt === initialDelivery.signalAt));

  await app.evaluate(() => { Date.now = globalThis.testSystemNow; });
  const timerId = final.space.nodes.find(node => node.label === 'Signal Timer').id;
  await connect(timerId, 'signal', indicatorId, 'trigger');
  await chromeCommand(page, 'File', 'Close Project');
  await button(recent, 'Signals').click();
  await button(page, 'Fit all').click();
  const timerNext = () => page.evaluate(id => window.testSignalSchedules?.[id] ?? null, timerId);
  const timerPulses = () => page.evaluate(id => window.testSignalDeliveries.filter(event => event.sourceId === id).length, timerId);
  let move = 0;
  async function advanceTimer(time) {
    await app.evaluate((_, time) => {
      const now = globalThis.testSystemNow;
      const offset = time - now();
      Date.now = () => now() + offset;
    }, time);
    await apply({ kind: 'move', id: relay, position: { x: 800 + ++move, y: 680 } });
  }
  const saveTimer = button(timer, 'Save signal settings');
  const countdown = timer.getByLabel('Time until next pulse');
  await interval.fill('1');
  await saveTimer.click();
  await expect.poll(async () => {
    const { space } = await value('view');
    return JSON.parse(space.nodes.find(node => node.id === timerId).content.payload).config.minutes;
  }).toBe(1);
  await expect.poll(timerNext).not.toBe(null);
  const firstPulse = await timerNext();
  await advanceTimer(firstPulse);
  await expect.poll(timerPulses).toBe(1);
  await expect(countdown).toHaveText('--:--:--');
  await expect(saveTimer).toBeEnabled();
  await advanceTimer(firstPulse + 3 * 60_000);
  assert.equal(await timerNext(), null);
  await chromeCommand(page, 'File', 'Close Project');
  await button(recent, 'Signals').click();
  await expect(countdown).toHaveText('--:--:--');

  await repeat.click();
  await expect(repeat).toBeChecked();
  await expect.poll(timerNext).not.toBe(null);
  const nextRepeat = await timerNext();
  await advanceTimer(nextRepeat);
  await expect.poll(timerPulses).toBe(2);
  const followingRepeat = await timerNext();
  assert(followingRepeat >= nextRepeat + 60_000);
  await advanceTimer(followingRepeat);
  await expect.poll(timerPulses).toBe(3);

  const lastPulse = await timerNext();
  await repeat.click();
  await expect(repeat).not.toBeChecked();
  assert.equal(await timerNext(), lastPulse, 'Turning off Repeat preserves the pending deadline');
  await advanceTimer(lastPulse);
  await expect.poll(timerPulses).toBe(4);
  await expect(countdown).toHaveText('--:--:--');
  await expect(saveTimer).toBeEnabled();
  await chromeCommand(page, 'File', 'Close Project');
  await button(recent, 'Signals').click();
  await expect(repeat).not.toBeChecked();
  await expect(countdown).toHaveText('--:--:--');
  await expect(interval).toHaveValue('1');
  assert.equal(await timerPulses(), 4);
  const timerEvents = async query => (await value('logsPage', { before: null, query })).rows
    .filter(row => row.details?.operation === 'forge.signal-timer');
  await expect.poll(async () => (await timerEvents('Send Signal Timer pulse')).length).toBe(4);
  assert.equal((await timerEvents('one-shot timer')).length, 2);
  assert.equal((await timerEvents('repeating timer')).length, 2);
  const timerDeliveries = await page.evaluate(id => window.testSignalDeliveries.filter(event => event.sourceId === id), timerId);
  assert.deepEqual(new Set((await timerEvents('Send Signal Timer pulse')).map(row => row.correlationId)),
    new Set(timerDeliveries.map(event => event.pulse)));
  await app.evaluate(() => { Date.now = globalThis.testSystemNow; });
  await chromeCommand(page, 'New node', 'Signal Delay');
  const delay = article('Signal Delay');
  const delayId = (await value('view')).space.nodes.find(node => node.content.typeId === 'forge.signal-delay').id;
  const seconds = delay.getByLabel('Delay (seconds)');
  await seconds.focus();
  await expect(seconds).toHaveCSS('outline-style', 'none');
  await expect(seconds).toHaveCSS('border-bottom-width', '2px');
  await expect(seconds).toHaveValue('1');
  await seconds.fill('0');
  await expect(button(delay, 'Save signal settings')).toBeDisabled();
  await seconds.fill('4');
  await button(delay, 'Save signal settings').click();
  await expect.poll(async () => {
    const { space } = await value('view');
    return JSON.parse(space.nodes.find(node => node.id === delayId).content.payload).config?.seconds;
  }).toBe(4);
  await connect(buttonId, 'signal', delayId, 'trigger');
  await connect(delayId, 'signal', indicatorId, 'trigger');
  await chromeCommand(page, 'File', 'Close Project');
  await button(recent, 'Signals').click();
  await button(page, 'Fit all').click();
  await expect(seconds).toHaveValue('4');
  await expect(delay.locator('.space-port[data-connected=true]')).toHaveCount(2);
  const fixture = path.join(run, 'during-signal-delay.txt');
  await writeFile(fixture, 'Import while a pulse is waiting');
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, fixture);
  await page.evaluate(() => { window.testSignalDeliveries = []; });
  await send.click();
  await expect(delay).toHaveAttribute('data-state', 'running');
  await button(page, 'Import files').click();
  await expect(page.getByText('during-signal-delay.txt', { exact: true })).toBeVisible();
  await expect(delay).toHaveAttribute('data-state', 'running');
  await expect(delay).toHaveAttribute('data-state', 'done', { timeout: 8000 });
  const delayed = await page.evaluate(id => window.testSignalDeliveries.filter(event => event.sourceId === id), delayId);
  const initialPulse = await page.evaluate(id => window.testSignalDeliveries.find(event => event.sourceId === id), buttonId);
  assert.equal(delayed.length, 1);
  assert.equal(delayed[0].pulse, initialPulse.pulse);
  assert(delayed[0].signalAt - initialPulse.signalAt >= 4000);
  assert(delayed[0].targets.some(target => target.nodeId === indicatorId));
  await expect.poll(async () => (await value('logsPage', { before: null, query: 'Delay incoming pulse' })).rows
    .find(row => row.details?.operation === 'forge.signal-delay')?.correlationId).toBe(initialPulse.pulse);
  await expect.poll(async () => (await value('logsPage', { before: null, query: 'component:indicator' })).rows
    .some(row => row.details?.nodeId === indicatorId && row.correlationId === initialPulse.pulse)).toBe(true);
  console.log('Signal controls, Signal Delay, import during a pending pulse, one-shot and repeating timers, synchronized fan-out, Indicator flashes and Calendar behavior PASS. Evidence: ' + run);
} finally {
  await app.close();
}
