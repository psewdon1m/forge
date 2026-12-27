import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

export function revisionSources(config) {
  const mask = config.revisionSources ?? 1;
  if (!Number.isInteger(mask) || mask < 1 || mask > 7) throw new Error('Select at least one Documentation source.');
  return { docs: Boolean(mask & 1), forge: Boolean(mask & 2), history: Boolean(mask & 4) };
}

export async function historyFiles(root, startedAt = Infinity) {
  const files = [];
  const directory = path.join(await realpath(root), '.history');
  const visit = async (folder, parts) => {
    if (parts.length > 31) throw new Error('The history folder is too deeply nested.');
    const info = await lstat(folder).catch(error => {
      if (error.code !== 'ENOENT' || parts.length) throw error;
    });
    if (!info) return;
    if (!info.isDirectory() || info.isSymbolicLink() || path.relative(await realpath(folder), folder)) {
      throw new Error('The history folder contains a linked directory.');
    }
    for (const item of await readdir(folder, { withFileTypes: true })) {
      const file = path.join(folder, item.name);
      const relative = [...parts, item.name];
      if (item.isDirectory()) await visit(file, relative);
      else if (item.isFile()) {
        if (/^\.forge-(saving|export)-/i.test(item.name)) continue;
        const before = await lstat(file);
        if (before.mtimeMs >= startedAt) continue;
        if (files.length >= 5000) throw new Error('The revision exceeds 5000 files.');
        files.push({ file, name: relative.join('/'), before });
      } else throw new Error('The history folder contains a linked or special file.');
    }
  };
  await visit(directory, []);
  return files;
}

export async function snapshotSources(root, scratch, sources, request, baseRevision, startedAt) {
  const paths = [];
  const history = sources.history ? await historyFiles(root, startedAt) : [];
  if (sources.forge) {
    const directory = path.join(scratch, 'snapshot');
    await mkdir(directory);
    await request({ kind: 'documentationSnapshot', baseRevision, directory });
    for (const name of ['manifest.json', 'project.json', 'workspace.sqlite', 'assets.json']) {
      paths.push(['.forge/' + name, path.join(directory, '.forge', name)]);
    }
  }
  if (sources.history && !history.length) paths.push(['.history/', scratch]);
  for (const [index, { file, name, before }] of history.entries()) {
    const destination = path.join(scratch, 'history-' + index);
    await copyFile(file, destination, constants.COPYFILE_EXCL);
    const after = await lstat(file);
    if (!after.isFile() || after.dev !== before.dev || after.ino !== before.ino ||
        after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new Error('A history file changed during export. Run Documentation again.');
    }
    paths.push(['.history/' + name, destination]);
  }
  return paths;
}

export function includedDocument(file, folder) {
  if (!file.relativePath) return true;
  const parts = file.relativePath.map(part => part.toLowerCase());
  if (['.forge', '.history', '.archive', 'assets'].includes(parts[0])) return false;
  if (parts[0] === '.docs' && parts[1] === 'archive') return false;
  const destination = folder.map(part => part.toLowerCase());
  if (destination.length && destination.every((part, index) => parts[index] === part)) return false;
  return !parts.some(part => part.startsWith('.forge-saving-') || part.startsWith('.forge-export-'));
}
