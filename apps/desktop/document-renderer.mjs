import { BrowserWindow } from 'electron';
import { createHash } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mountRendererAssets, rendererPage } from './renderer-assets.mjs';
import { documentLimits } from './privacy-budget.mjs';

const offlineSessions = new WeakSet();

export async function withDocumentRenderer(rendererDirectory, entry, source, run, { label, timeout = 60_000, viewport, signal, temporarySourceSha256 } = {}) {
  const entryUrl = rendererPage(entry);
  signal?.throwIfAborted();
  let file = await open(source, 'r');
  let window;
  try {
    const { size } = await file.stat();
    signal?.throwIfAborted();
    let snapshot;
    if (temporarySourceSha256) {
      if (size < 1 || size > documentLimits.stagedBytes) throw Object.assign(new Error('The document source exceeds the size limit.'), { code: 'LIMIT' });
      snapshot = Buffer.allocUnsafe(size);
      for (let offset = 0; offset < size;) {
        signal?.throwIfAborted();
        const { bytesRead } = await file.read(snapshot, offset, Math.min(size - offset, 1024 * 1024), offset);
        if (!bytesRead) throw changedSource();
        offset += bytesRead;
      }
      if (createHash('sha256').update(snapshot).digest('hex') !== temporarySourceSha256) throw changedSource();
      await file.close();
      file = undefined;
      await unlink(source);
    }
    window = new BrowserWindow({ show: false, ...viewport, webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      partition: 'forge-' + path.basename(entry, '.html'),
      preload: path.toNamespacedPath(fileURLToPath(new URL('./workflow-pdf-preload.cjs', import.meta.url))),
    } });
    const contents = window.webContents;
    const session = contents.session;
    mountRendererAssets(session, rendererDirectory);
    if (!offlineSessions.has(session)) {
      session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
        (_details, callback) => callback({ cancel: true }));
      offlineSessions.add(session);
    }
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-frame-navigate', event => event.preventDefault());
    contents.ipc.handle('forge:workflow-pdf:read', async (event, start, end) => {
      if (event.senderFrame !== contents.mainFrame || event.senderFrame?.url !== entryUrl ||
          !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
          start < 0 || end > size || end <= start || end - start > 1024 * 1024) throw new Error('Invalid ' + label + ' byte range.');
      if (snapshot) return new Uint8Array(snapshot.subarray(start, end));
      const bytes = new Uint8Array(end - start);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, start + offset);
        if (!bytesRead) throw new Error('Could not read the ' + label + '.');
        offset += bytesRead;
      }
      return bytes;
    });
    async function withDeadline(operation) {
      signal?.throwIfAborted();
      let timer, abort;
      const interrupted = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error(label + ' processing timed out.'), {
          code: 'DOCUMENT_RENDER_TIMEOUT',
        })), timeout);
        if (signal) {
          abort = () => reject(signal.reason);
          signal.addEventListener('abort', abort, { once: true });
        }
      });
      try { return await Promise.race([operation(), interrupted]); }
      finally {
        clearTimeout(timer);
        if (abort) signal.removeEventListener('abort', abort);
      }
    }
    await withDeadline(() => window.loadURL(entryUrl));
    return await run({
      size,
      evaluate: script => withDeadline(() => contents.executeJavaScript(script)),
      capture: rect => withDeadline(() => contents.capturePage(rect, { stayHidden: true, stayAwake: true })),
    });
  } finally {
    if (window && !window.isDestroyed()) window.destroy();
    await file?.close();
  }
}

function changedSource() {
  return Object.assign(new Error('The staged document differs from the verified source.'), { code: 'SOURCE_CHANGED' });
}
