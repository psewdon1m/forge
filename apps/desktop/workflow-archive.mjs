import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { link, mkdir } from 'node:fs/promises';
import path from 'node:path';

function archiveTool(format) {
  const { SystemRoot, ProgramFiles, ProgramW6432, PATH } = process.env;
  const programFolders = [ProgramW6432, ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  const searchFolders = (PATH ?? '').split(path.delimiter).map(directory => directory.replace(/^"|"$/g, ''));
  const find = candidates => candidates.find(file => file && path.isAbsolute(file) && statSync(file, { throwIfNoEntry: false })?.isFile());
  const installed = (directory, executable) => find([
    ...programFolders.map(folder => path.join(folder, directory, executable)),
    ...searchFolders.map(folder => path.join(folder, executable)),
  ]);
  if (format === 'rar') {
    return { kind: 'rar', executable: find([process.env.FORGE_RAR]) ?? installed('WinRAR', 'Rar.exe') };
  }
  const sevenZip = installed('7-Zip', '7z.exe');
  return sevenZip ? { kind: '7z', executable: sevenZip }
    : { kind: 'tar', executable: find([SystemRoot && path.join(SystemRoot, 'System32', 'tar.exe')]) };
}

export async function writeExternalArchive(format, entries, destination, level, scratch, progress) {
  const { executable, kind } = archiveTool(format);
  if (!executable) {
    throw new Error(format === 'rar'
      ? 'RAR creation requires WinRAR (Rar.exe). Install WinRAR or choose ZIP or 7z.'
      : '7z creation requires Windows tar with 7zip support.');
  }
  const members = path.join(scratch, 'archive-members');
  await mkdir(members);
  for (const [name, source] of entries) {
    const target = path.join(members, ...name.split('/'));
    await mkdir(path.dirname(target), { recursive: true });
    await link(source, target);
  }

  let args;
  if (kind === 'rar') {
    const method = { 1: 1, 6: 3, 9: 5 }[level];
    args = ['a', '-cfg-', '-idc', '-y', '-r', '-m' + method, destination, '*'];
  } else if (kind === '7z') {
    args = ['a', '-t7z', '-mx=' + level, '-bsp1', '-bso0', '-bse2', '-sccUTF-8', '--', destination, '*'];
  } else {
    args = ['--format=7zip', '--options', '7zip:compression-level=' + level,
      '-cvf', destination, '--', '.'];
  }

  const { SystemRoot, WINDIR } = process.env;
  const child = spawn(executable, args, {
    cwd: members, env: { SystemRoot, WINDIR, TEMP: scratch, TMP: scratch },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let message = '';
  let characters = '';
  const memberNames = new Set(entries.map(([name]) => './' + name));
  const startedMembers = new Set();
  const onData = chunk => {
    characters += chunk.toString();
    const records = characters.split(/[\r\n\b]+/);
    characters = records.pop().slice(-1024);
    if (kind !== 'tar') {
      for (const record of records) {
        const value = /(?:^|\s)(\d{1,3})%\s*$/.exec(record);
        if (value) progress(Math.min(0.99, Number(value[1]) / 100));
      }
    } else {
      for (const record of records) {
        if (!record.startsWith('a ')) continue;
        const name = record.slice(2);
        if (memberNames.has(name)) startedMembers.add(name);
      }
      progress(Math.max(0, startedMembers.size - 1) / entries.length);
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', chunk => {
    if (message.length < 2048) message += chunk.toString().slice(0, 2048 - message.length);
    onData(chunk);
  });
  const timer = setTimeout(() => child.kill(), 15 * 60_000);
  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => code === 0 ? resolve() : reject(new Error(
        'Could not create ' + format.toUpperCase() + ' archive.' + (message.trim() ? ' ' + message.trim() : ''),
      )));
    });
  } finally {
    clearTimeout(timer);
  }
}
