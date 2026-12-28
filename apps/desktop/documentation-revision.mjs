import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const revisionSuffix = /_revision_\d{2}-\d{2}-\d{4}_\d{2}-\d{2}(?:_\d+)?\.zip$/i;

export async function snapshotSources(scratch, config, request, baseRevision) {
  if (!(Number(config.revisionSources ?? 1) & 2)) return [];
  const directory = path.join(scratch, 'snapshot');
  await mkdir(directory);
  await request({ kind: 'documentationSnapshot', baseRevision, directory });
  return ['manifest.json', 'project.json', 'workspace.sqlite', 'assets.json'].map(name =>
    ['.forge/' + name, path.join(directory, '.forge', name)]);
}

export function includedDocument(file, folder) {
  if (revisionSuffix.test(file.relativePath?.at(-1) ?? file.name)) return false;
  if (!file.relativePath) return true;
  const parts = file.relativePath.map(part => part.toLowerCase());
  if (['.forge', '.archive', 'assets'].includes(parts[0])) return false;
  if (parts[0] === '.docs' && parts[1] === 'archive') return false;
  if (folder.length && folder.every((part, index) => parts[index] === part.toLowerCase())) return false;
  return !parts.some(part => part.startsWith('.forge-saving-') || part.startsWith('.forge-export-'));
}

export function revisionPaths(input, snapshot) {
  const files = new Map();
  const folders = new Map();
  const paths = [];
  for (const item of input) {
    const name = item.relativePath.join('/');
    const key = name.toUpperCase();
    const parents = item.relativePath.slice(0, -1).map((_, depth) =>
      item.relativePath.slice(0, depth + 1).join('/').toUpperCase());
    const conflict = files.get(key) ?? folders.get(key) ?? parents.map(parent => files.get(parent)).find(Boolean);
    if (conflict || key === '.FORGE' || key.startsWith('.FORGE/')) {
      const other = conflict?.origin ?? 'the reserved .forge folder';
      throw Object.assign(new Error(`Archive path conflict at "${name}" between ${other} and ${item.origin}.`),
        { code: 'DOCUMENTATION_PATH_CONFLICT' });
    }
    files.set(key, item);
    for (const parent of parents) folders.set(parent, item);
    paths.push([name, item.file]);
  }
  return [...paths, ...snapshot];
}
