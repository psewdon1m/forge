import { randomUUID } from 'node:crypto';

export const htmlScheme = 'forge-html';
const prefix = htmlScheme + '://preview/';
const policy = [
  'sandbox allow-scripts', "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
  'img-src data: blob:', 'media-src data: blob:', 'font-src data:', "base-uri 'none'", "form-action 'none'",
].join('; ');

export class HtmlPreviews {
  #documents = new Map();

  open(projectId, html) {
    if (this.#documents.size >= 64) return null;
    const src = prefix + randomUUID();
    this.#documents.set(src, { projectId, html });
    return src;
  }

  release(src) { this.#documents.delete(src); }
  clear() { this.#documents.clear(); }

  response(request, projectId) {
    const entry = this.#documents.get(request.url);
    if (request.method !== 'GET' || !entry || entry.projectId !== projectId) return new Response(null, { status: 404 });
    return new Response(entry.html, { headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': policy,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    } });
  }
}
