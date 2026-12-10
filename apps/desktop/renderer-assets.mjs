import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

export const rendererScheme = 'forge-app';
export const rendererOrigin = `${rendererScheme}://renderer`;

const pages = new Set(['index.html', 'tray-menu.html', 'workflow-pdf.html', 'docx-preview.html', 'privacy-svg.html']);
const assetTypes = new Map([
  ['.css', 'text/css; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'], ['.wasm', 'application/wasm'],
  ['.woff', 'font/woff'], ['.woff2', 'font/woff2'],
]);
const assetPath = /^\/assets\/[a-z0-9][a-z0-9._-]*$/iu;

export function rendererPage(name, query) {
  if (!pages.has(name)) throw new Error('Unknown Forge renderer page');
  const url = new URL(`${rendererOrigin}/${name}`);
  if (query) url.search = new URLSearchParams(query).toString();
  return url.href;
}

export function mountRendererAssets(session, directory) {
  if (session.protocol.isProtocolHandled(rendererScheme)) return;
  session.protocol.handle(rendererScheme, request => rendererAssetResponse(directory, request));
}

export async function rendererAssetResponse(directory, request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  let file;
  try {
    const url = new URL(request.url);
    if (url.protocol !== `${rendererScheme}:` || url.host !== 'renderer' || url.username || url.password) {
      return new Response(null, { status: 404 });
    }
    const member = url.pathname.slice(1);
    const mime = pages.has(member) ? 'text/html; charset=utf-8'
      : assetPath.test(url.pathname) ? assetTypes.get(path.extname(member)) : undefined;
    if (!mime) return new Response(null, { status: 404 });
    const root = await realpath(directory);
    const expected = path.join(root, member);
    const resolved = await realpath(expected);
    if (path.relative(expected, resolved)) return new Response(null, { status: 404 });
    const entry = await lstat(resolved, { bigint: true });
    if (!entry.isFile()) return new Response(null, { status: 404 });
    file = await open(resolved, 'r');
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || info.dev !== entry.dev || info.ino !== entry.ino) return new Response(null, { status: 404 });
    const headers = {
      'content-type': mime,
      'content-length': String(info.size),
      'cache-control': 'no-store',
      'cross-origin-resource-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
    };
    if (request.method === 'HEAD') return new Response(null, { headers });
    const response = new Response(Readable.toWeb(file.createReadStream()), { headers });
    file = undefined;
    return response;
  } catch {
    return new Response(null, { status: 404 });
  } finally {
    await file?.close();
  }
}
