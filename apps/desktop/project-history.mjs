import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';

export const historyText = value => String(value).replace(/[\r\n\t\x00-\x1f]+/g, ' ').slice(0, 450);

export async function projectFolder(root, name) {
  const directory = path.join(await realpath(root), name);
  await mkdir(directory).catch(error => { if (error.code !== 'EEXIST') throw error; });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || path.relative(directory, await realpath(directory))) {
    throw new Error('The project folder is unavailable.');
  }
  return directory;
}

export async function writeProjectHistory(root, { event, reason, label, result, pulse = randomUUID(), occurredAt = Date.now(), activatedBy = 'User' }) {
  const { app } = await import('electron');
  const directory = await projectFolder(root, '.history');
  const timestamp = new Date(occurredAt).toISOString();
  const stamp = timestamp.replace(/[:.]/g, '-');
  const filename = path.join(directory, stamp + '_' + event + '_' + randomUUID() + '.txt');
  const line = [timestamp, historyText(reason), historyText(label), historyText(result) + ' [' + pulse + ']',
    'Forge ' + historyText(app.getVersion()), 'Activated by: ' + historyText(activatedBy)].join(' — ') + '\n';
  const file = await open(filename, 'wx', 0o600);
  try {
    try { await file.writeFile(line, 'utf8'); }
    finally { await file.close(); }
  } catch (error) {
    await unlink(filename).catch(() => {});
    throw error;
  }
}
