import { get } from 'node:https';
import { createHash } from 'node:crypto';
import { comparePackage, permissions, publicIdMatch } from './link-evidence.mjs';
import { record, step } from './link-report.mjs';
import { restrictedHost } from './link-policy.mjs';

const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value);
const safeName = value => typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value);
const supportedClient = path => {
  if (path.startsWith('.claude-plugin/')) return 'Claude Code';
  if (path.startsWith('.codex-plugin/')) return 'Codex';
  if (path.startsWith('.cursor-plugin/')) return 'Cursor';
  return 'Unspecified';
};
const limit = 2 * 1024 * 1024;

export function publicApi(host, signal) {
  let remaining = limit;
  let requests = 0;
  return path => new Promise((resolve, reject) => {
    if (!['api.github.com', 'addons.mozilla.org'].includes(host) || !path.startsWith('/') || ++requests > 12) {
      return reject(new Error('limit'));
    }
    const request = get({ hostname: host, path, signal, agent: false, autoSelectFamily: false, headers: {
      Accept: 'application/json', 'User-Agent': 'Forge-Link-Inspection',
    } }, response => {
      if (response.statusCode !== 200 || !response.headers['content-type']?.startsWith('application/json')) {
        response.destroy();
        reject(new Error(response.statusCode === 429 ? 'rate_limit' : 'unavailable'));
        return;
      }
      const blocks = [];
      response.on('data', bytes => {
        remaining -= bytes.length;
        if (remaining < 0) request.destroy(new Error('limit'));
        else blocks.push(bytes);
      });
      response.on('error', reject);
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(blocks).toString('utf8'))); }
        catch { reject(new Error('invalid_response')); }
      });
    });
    request.on('socket', socket => socket.on('lookup', (error, address) => {
      if (error || !address || restrictedHost(address.includes(':') ? '[' + address + ']' : address)) {
        request.destroy(new Error('unavailable'));
      }
    }));
    request.on('error', reject);
  });
}

export function catalogSummary(metadata, actions) {
  const file = actions.find(item => item.fileType === 'xpi' && item.host === 'addons.mozilla.org');
  const fileId = Number(file?.href.match(/\/downloads\/file\/(\d+)\//)?.[1]) || null;
  const button = actions.find(item => item.role === 'browser');
  const id = button && new URL(button.href).searchParams.get('utm_content')?.match(/^rta:([a-z0-9_-]{1,512})$/i);
  const match = id && publicIdMatch(Buffer.from(id[1], 'base64url').toString('utf8'), metadata.guid, false);
  return { ...permissions(metadata), ...comparePackage({ href: file?.href, fileId }, metadata),
    publicObjectMatch: match?.publicObjectMatch, version: metadata.version, fileId: metadata.fileId,
    permissions: metadata.permissions, hostPermissions: metadata.host_permissions, size: metadata.size,
    listingId: metadata.listingId, versionId: metadata.versionId, publisher: metadata.publisher,
    compatible: metadata.compatible, guid: metadata.guid };
}

export async function inspectCatalog(report, read) {
  const slug = report.object.name;
  const listing = await read('/api/v5/addons/addon/' + encodeURIComponent(slug) + '/');
  const version = listing.current_version;
  const file = version?.file;
  if (listing.slug !== slug || !file || !safeName(version.version) || !Number.isSafeInteger(file.id) ||
      new URL(file.url).origin !== 'https://addons.mozilla.org') throw new Error('invalid_response');
  const list = value => Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.length < 256).slice(0, 200) : [];
  const metadata = { version: version.version, versionId: version.id, listingId: listing.id,
    fileURL: file.url, fileId: file.id, size: file.size, guid: listing.guid, compatible: version.compatibility,
    publisher: listing.authors?.map(author => author.name).join(', ').slice(0, 256),
    permissions: list(file.permissions), optional_permissions: list(file.optional_permissions),
    host_permissions: list(file.host_permissions), data_collection_permissions: list(file.data_collection_permissions) };
  report.catalog = catalogSummary(metadata, report.page?.actions ?? []);
  if (report.catalog.identityConflict || report.catalog.publicObjectMatch === false ||
      (report.page?.actions.some(item => item.fileType === 'xpi') && !report.catalog.matches)) {
    record(report, 'Downloads', 'The page and catalog refer to different objects or files.', 'high', 'yellow', 'catalog_mismatch');
  }
  step(report, 'catalog', 'complete', 1);
}

export function inspectManifest(manifest) {
  const hooks = Object.entries(manifest.hooks ?? {}).filter(([, entries]) => Array.isArray(entries) && entries.length);
  return { hooks: hooks.map(([name]) => name), declared: !!hooks.length, executed: false };
}

export function readmeLinks(text) {
  const links = new Set(), code = new Set();
  let fence = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(?:~~~|```)/.test(line)) { fence = !fence; continue; }
    for (const found of line.matchAll(/https:\/\/[^\s<>"'`)\]]+/g)) {
      const value = found[0].replace(/[.,;:]+$/, '');
      try {
        const url = new URL(value);
        if (url.username || url.password || value.length > 4096) continue;
        if (fence || line.slice(0, found.index).split('`').length % 2 === 0) code.add(url.href);
        else links.add(url.href);
      } catch { /* Malformed addresses remain text. */ }
    }
  }
  return { links: new Set([...links, ...code]).size, codeLinks: [...code].filter(url => !links.has(url)).length };
}

export async function inspectRepository(report, read, revision) {
  const { name, kind, ref } = report.object;
  const base = '/repos/' + name;
  const repo = await read(base);
  if (repo.private !== false || repo.full_name?.toLowerCase() !== name.toLowerCase()) throw new Error('invalid_response');
  const selected = revision || ref || repo.default_branch;
  if (!safeName(selected) || ['.', '..'].includes(selected)) throw new Error('invalid_response');
  let hash = selected;
  if (kind === 'releases' && ref) {
    const tag = await read(base + '/git/ref/tags/' + selected);
    if (tag.ref !== 'refs/tags/' + selected || !sha(tag.object?.sha)) throw new Error('invalid_response');
    let object = tag.object;
    if (object.type === 'tag') object = (await read(base + '/git/tags/' + object.sha)).object;
    if (object.type !== 'commit' || !sha(object.sha)) throw new Error('invalid_response');
    hash = object.sha;
  }
  const commit = await read(base + '/commits/' + hash);
  const tree = commit.commit?.tree?.sha;
  if (!sha(commit.sha) || !sha(tree) || (sha(hash) && commit.sha !== hash)) throw new Error('invalid_response');
  const listing = await read(base + '/git/trees/' + tree + '?recursive=1');
  const result = report.repository = { name, revision: commit.sha, tree, archive: !!repo.archived, id: repo.id, defaultBranch: repo.default_branch,
    fork: !!repo.fork, partial: !!listing.truncated, files: [], hooks: 0, commands: 0, links: 0, codeLinks: 0 };
  const paths = [/^README\.md$/i, /^(?:\.[a-z-]+\/)?(?:plugin|marketplace)\.json$/i, /(?:^|\/)hooks\.json$/i,
    /^(?:INSTALL|AGENTS|CLAUDE)\.md$/i, /^package\.json$/, /^(?:package-lock\.json|Cargo\.lock|pnpm-lock\.yaml)$/];
  const files = listing.tree.filter(item => paths.some(pattern => pattern.test(item.path)));
  const declared = new Set();
  const maxFiles = kind === 'releases' && ref ? 7 : 9;
  files.sort((a, b) => paths.findIndex(pattern => pattern.test(a.path)) - paths.findIndex(pattern => pattern.test(b.path)));
  for (const file of files) {
    if (result.files.length >= maxFiles || file.type !== 'blob' || !['100644', '100755'].includes(file.mode) ||
        !sha(file.sha) || !Number.isSafeInteger(file.size) || file.size > 160000) {
      result.partial = true;
      continue;
    }
    const blob = await read(base + '/git/blobs/' + file.sha);
    if (blob.encoding !== 'base64') throw new Error('invalid_response');
    const bytes = Buffer.from(blob.content, 'base64');
    const digest = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    if (digest !== file.sha || bytes.length !== file.size) throw new Error('invalid_response');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (text.includes('\0') || text.startsWith('version https://git-lfs.github.com/')) { result.partial = true; continue; }
    const entry = { path: file.path, client: supportedClient(file.path), hooks: [], commands: 0, declared: false };
    if (/\.json$/i.test(file.path) && !file.path.endsWith('-lock.json')) {
      const manifest = JSON.parse(text);
      entry.hooks = inspectManifest(manifest).hooks;
      if (typeof manifest.hooks === 'string' && /^\.\/[a-zA-Z0-9_./-]+\.json$/.test(manifest.hooks)) {
        const target = manifest.hooks.slice(2);
        if (!target.split('/').includes('..')) declared.add(target);
      }
      entry.declared = declared.has(file.path) || entry.hooks.length > 0;
      entry.commands = Object.keys(manifest.scripts ?? {}).length;
      result.hooks += entry.hooks.length;
    }
    if (/\.md$/i.test(file.path)) {
      entry.commands = (text.match(/(?:^|\n)\s*(?:npm|npx|git|curl|pip|bash|powershell|claude plugin)\b/g) ?? []).length;
      if (/^README\.md$/i.test(file.path)) Object.assign(result, readmeLinks(text));
    }
    result.commands += entry.commands;
    result.files.push(entry);
  }
  if ([...declared].some(target => !result.files.some(item => item.path === target))) result.partial = true;
  step(report, 'repository', result.partial ? 'partial' : 'complete', result.files.length,
    files.length - result.files.length, result.partial ? 'file_limit' : '');
}
