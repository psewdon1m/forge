import { expect } from '@playwright/test';
export function isolateClipboard(app) {
  return app.evaluate(({ clipboard, ClipboardItem, nativeImage }) => {
    let text = '';
    let items = [];
    clipboard.readText = async () => text;
    clipboard.read = async () => items;
    clipboard.writeText = async value => {
      text = value;
      items = [new ClipboardItem({ 'text/plain': new Blob([value], { type: 'text/plain' }) })];
    };
    globalThis.forgeTestClipboardImage = () => {
      text = '';
      const image = nativeImage.createFromBitmap(Buffer.alloc(32 * 32 * 4, 255), { width: 32, height: 32 });
      items = [new ClipboardItem({ 'image/png': new Blob([image.toPNG()], { type: 'image/png' }) })];
    };
    globalThis.forgeTestClipboardFiles = uri => {
      text = '';
      items = [new ClipboardItem({ 'text/uri-list': new Blob([uri], { type: 'text/uri-list' }) })];
    };
  });
}

export async function addLegacyResearch(page) {
  // Existing projects still open the original Research card. The menu now creates a study.
  await expect(page.getByRole('button', { name: 'Import files', exact: true })).toBeEnabled();
  const result = await page.evaluate(async () => {
    const api = window.forge.project;
    const { value: current } = await api.view();
    const node = {
      id: crypto.randomUUID(), label: 'Research', position: { x: 660, y: 260 },
      content: { kind: 'portal', typeId: 'forge.research', plainId: crypto.randomUUID(), schemaVersion: 1,
        payload: '{"sources":[],"citations":[],"conclusions":[]}' },
    };
    const reply = await api.apply({ projectId: current.space.projectId, baseRevision: current.revision,
      operationId: crypto.randomUUID(), change: { kind: 'add', node } });
    return { ok: reply.ok, error: reply.error, title: current.space.title, id: node.id };
  });
  expect(result.ok, JSON.stringify(result.error)).toBe(true);
  await page.reload();
  await page.getByRole('region', { name: 'Recent projects' }).getByRole('button', { name: result.title, exact: true }).click();
  await expect(page.locator('.react-flow__node[data-id="' + result.id + '"]')).toBeAttached();
}

export async function chromeCommand(page, menu, command) {
  if (menu === 'File' && command === 'Projects') [menu, command] = ['Edit', 'Project Settings…'];
  const trigger = page.getByRole('button', { name: menu, exact: true });
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  const popup = page.getByRole('menu', { name: menu, exact: true });
  const item = popup.getByRole('menuitem', { name: command, exact: true });
  if (menu === 'New node') {
    await expect(popup).toBeVisible();
    // Search also handles nodes outside the current menu viewport.
    if (!await item.isVisible()) await popup.getByRole('textbox', { name: 'Search objects' }).fill(command);
  }
  await item.click();
}

export async function openSettings(page, section) {
  await chromeCommand(page, 'File', 'Settings');
  const nav = page.getByRole('navigation', { name: 'Settings sections' });
  if (await nav.count()) await nav.getByRole('button', { name: section, exact: true }).click();
}

export async function openSpaceNode(page, node) {
  await expect(page.getByLabel('Space canvas', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import files', exact: true })).toBeEnabled();
  await node.press('Enter');
}

export async function zoomDocument(page, viewport, delta) {
  await viewport.hover();
  await page.keyboard.down('Control');
  try { await page.mouse.wheel(0, delta); }
  finally { await page.keyboard.up('Control'); }
}

export function operationNotice(page, action, outcome) {
  const selector = '.operation-notice[data-action=' + JSON.stringify(action) + ']';
  return page.locator(selector + '[data-outcome=' + JSON.stringify(outcome) + ']');
}

export async function expectNoticeDetail(page, action, outcome, detail) {
  await expect(operationNotice(page, action, outcome)).toHaveAttribute('title', new RegExp(RegExp.escape(detail)));
}
