import { BrowserWindow } from 'electron';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const offlineSessions = new WeakSet();

export async function withDocumentRenderer(rendererDirectory, entry, source, run, { label, timeout = 60_000, viewport, signal } = {}) {
  signal?.throwIfAborted();
  const file = await open(source, 'r');
  let window;
  try {
    const { size } = await file.stat();
    signal?.throwIfAborted();
    window = new BrowserWindow({ show: false, ...viewport, webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      partition: 'forge-' + path.basename(entry, '.html'),
      preload: fileURLToPath(new URL('./workflow-pdf-preload.cjs', import.meta.url)),
    } });
    const contents = window.webContents;
    const session = contents.session;
    if (!offlineSessions.has(session)) {
      session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
        (_details, callback) => callback({ cancel: true }));
      offlineSessions.add(session);
    }
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-frame-navigate', event => event.preventDefault());
    contents.ipc.handle('forge:workflow-pdf:read', async (event, start, end) => {
      if (event.senderFrame !== contents.mainFrame || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
          start < 0 || end > size || end <= start || end - start > 1024 * 1024) throw new Error('Invalid ' + label + ' byte range.');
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
        timer = setTimeout(() => reject(new Error(label + ' processing timed out.')), timeout);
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
    await withDeadline(() => window.loadFile(path.join(rendererDirectory, entry)));
    return await run({
      size,
      evaluate: script => withDeadline(() => contents.executeJavaScript(script)),
      capture: rect => withDeadline(() => contents.capturePage(rect, { stayHidden: true, stayAwake: true })),
    });
  } finally {
    if (window && !window.isDestroyed()) window.destroy();
    await file.close();
  }
}
