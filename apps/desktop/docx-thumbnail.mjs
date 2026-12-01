import { withDocumentRenderer } from './document-renderer.mjs';

const cache = new Map();
const cacheSize = 16;
export const docxPreviewLimit = 32 * 1024 * 1024;
let queue = Promise.resolve();

export function docxThumbnail(rendererDirectory, key, prepare) {
  const existing = cache.get(key);
  if (existing) {
    cache.delete(key);
    cache.set(key, existing);
    return existing;
  }
  const pending = queue.then(async () => {
    const source = await prepare();
    if (!source.ok || !source.value) return source;
    try {
      const preview = await withDocumentRenderer(rendererDirectory, 'docx-preview.html', source.value.file,
        async ({ size, evaluate, capture }) => {
          if (!size || size > docxPreviewLimit) return null;
          const rect = await evaluate('window.firstDocxPage(' + size + ')');
          if (!rect || !Number.isInteger(rect.width) || !Number.isInteger(rect.height) ||
              rect.width < 1 || rect.height < 1 || rect.width > 640 || rect.height > 640) return null;
          const page = await capture(rect);
          if (page.isEmpty()) return null;
          const pixels = page.getSize();
          const scale = Math.min(1, 640 / Math.max(pixels.width, pixels.height));
          const image = scale < 1 ? page.resize({ width: Math.round(pixels.width * scale), height: Math.round(pixels.height * scale) }) : page;
          return { kind: 'image', src: 'data:image/png;base64,' + image.toPNG().toString('base64') };
        }, { label: 'DOCX preview', timeout: 15_000, viewport: { width: 740, height: 740, useContentSize: true } });
      return { ok: true, value: preview };
    } catch {
      return { ok: true, value: null };
    } finally {
      await source.value.dispose?.();
    }
  });
  queue = pending.catch(() => {});
  cache.set(key, pending);
  void pending.then(result => { if ((!result.ok || !result.value) && cache.get(key) === pending) cache.delete(key); },
    () => { if (cache.get(key) === pending) cache.delete(key); });
  if (cache.size > cacheSize) cache.delete(cache.keys().next().value);
  return pending;
}
