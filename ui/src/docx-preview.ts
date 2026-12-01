import { createDocxEditor } from '@docx-editor.dev/core';
import '@docx-editor.dev/core/styles/editor.css';

const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

declare global {
  interface Window {
    firstDocxPage: (size: number) => Promise<{ x: number; y: number; width: number; height: number } | null>;
  }
}

window.firstDocxPage = async size => {
  const bytes = new Uint8Array(size);
  const chunk = 1024 * 1024;
  for (let offset = 0; offset < size; offset += chunk) {
    bytes.set(await window.workflowPdfSource.read(offset, Math.min(size, offset + chunk)), offset);
  }

  const host = document.getElementById('document')!;
  const startingZoom = .5;
  const editor = createDocxEditor({ container: host, mode: 'view', zoom: startingZoom });
  let failed = false;
  editor.on('error', () => { failed = true; });
  editor.load(bytes);

  const deadline = performance.now() + 8000;
  const firstPage = () => host.querySelector<HTMLElement>('.docx-page');
  let page = firstPage();
  while (!page && !failed && performance.now() < deadline) {
    await frame();
    page = firstPage();
  }
  if (!page || failed) return null;

  const { width, height } = page.getBoundingClientRect();
  const longest = Math.max(width, height);
  if (!(longest > 0)) return null;
  editor.setZoom(Math.min(1, startingZoom * 600 / longest));
  await frame();

  page = firstPage();
  if (!page) return null;
  await Promise.allSettled([document.fonts.ready, ...Array.from(page.querySelectorAll('img'), image => image.decode())]);
  await frame();
  page = firstPage();
  if (!page) return null;
  page.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  await frame();
  const rect = page.getBoundingClientRect();
  const x = Math.max(0, Math.ceil(rect.left));
  const y = Math.max(0, Math.ceil(rect.top));
  const right = Math.min(innerWidth, Math.floor(rect.right));
  const bottom = Math.min(innerHeight, Math.floor(rect.bottom));
  if (right - x < rect.width - 3 || bottom - y < rect.height - 3) return null;
  return { x, y, width: right - x, height: bottom - y };
};
