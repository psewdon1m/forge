import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';

export const htmlScheme = 'forge-html';
const prefix = htmlScheme + '://preview/';
const policy = [
  'sandbox allow-scripts', "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
  'img-src data: blob:', 'media-src data: blob:', 'font-src data:', "base-uri 'none'", "form-action 'none'",
].join('; ');

export class HtmlPreviews {
  #documents = new Map();

  #discard;

  constructor(discard) { this.#discard = discard; }

  open(projectId, copy, size) {
    if (this.#documents.size >= 64) return null;
    const src = prefix + randomUUID();
    this.#documents.set(src, { projectId, copy, size, streams: new Set() });
    return src;
  }

  async release(src) {
    const document = this.#documents.get(src);
    if (!document) return;
    this.#documents.delete(src);
    await Promise.all([...document.streams].map(async stream => {
      stream.destroy();
      await finished(stream, { cleanup: true }).catch(() => {});
    }));
    await this.#discard(document.copy.directory);
  }

  async clear() { await Promise.all([...this.#documents.keys()].map(src => this.release(src))); }

  async response(request, projectId) {
    const entry = this.#documents.get(request.url);
    if (request.method !== 'GET' || !entry || entry.projectId !== projectId) return new Response(null, { status: 404 });
    let file;
    try {
      file = await open(entry.copy.file, 'r');
      let charset = 'utf-8';
      // Import validates large HTML as UTF-8. Small files can also use a BOM or legacy Cyrillic.
      if (entry.size <= 2 * 1024 * 1024) {
        const sample = await file.readFile();
        if (sample[0] === 255 && sample[1] === 254) charset = 'utf-16le';
        else if (sample[0] === 254 && sample[1] === 255) charset = 'utf-16be';
        else {
          try { new TextDecoder('utf-8', { fatal: true }).decode(sample); }
          catch { charset = 'windows-1251'; }
        }
      }
      if (this.#documents.get(request.url) !== entry) {
        await file.close();
        return new Response(null, { status: 404 });
      }
      const stream = file.createReadStream({ start: 0 });
      entry.streams.add(stream);
      stream.once('close', () => entry.streams.delete(stream));
      return new Response(Readable.toWeb(stream), { headers: {
        'Content-Type': 'text/html; charset=' + charset,
        'Content-Security-Policy': policy,
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      } });
    } catch {
      await file?.close().catch(() => {});
      return new Response(null, { status: 404 });
    }
  }
}
