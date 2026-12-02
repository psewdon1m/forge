import { lstat, open } from 'node:fs/promises';
import path from 'node:path';

const zoneLimit = 4096;

async function zoneIdentifier(file) {
  if (process.platform !== 'win32') return { status: 'unsupported' };
  let stream;
  try {
    stream = await open(file + ':Zone.Identifier', 'r');
    const buffer = Buffer.alloc(zoneLimit + 1);
    let length = 0;
    while (length < buffer.length) {
      const reply = await stream.read(buffer, length, buffer.length - length, null);
      if (!reply.bytesRead) break;
      length += reply.bytesRead;
    }
    if (length > zoneLimit) return { status: 'limit' };
    const bytes = buffer.subarray(0, length);
    const text = (bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString('utf16le') : bytes.toString('utf8')).replace(/^\uFEFF/, '');
    const details = { status: 'present' };
    let section = '';
    for (const line of text.split(/\r?\n/)) {
      if (line.trim().startsWith('[')) section = line.trim().toLowerCase();
      if (section !== '[zonetransfer]') continue;
      const field = /^(zoneid|hosturl|referrerurl)=(.*)$/i.exec(line.trim());
      if (!field) continue;
      const value = field[2].trim();
      switch (field[1].toLowerCase()) {
        case 'zoneid': if (/^[0-4]$/.test(value)) details.zoneId = Number(value); break;
        case 'hosturl': details.hostUrl = value; break;
        case 'referrerurl': details.referrerUrl = value; break;
      }
    }
    return details;
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'absent' : 'unreadable' };
  } finally {
    await stream?.close();
  }
}

export async function observeImport(file, info) {
  const parts = path.parse(file);
  const names = [...new Set([parts.name + '.xmp', parts.base + '.xmp', parts.name + '.aae', parts.base + '.json'])];
  const [zone, sidecars] = await Promise.all([
    zoneIdentifier(file),
    Promise.all(names.map(async name => {
      const candidate = await lstat(path.join(parts.dir, name)).catch(() => undefined);
      return candidate?.isFile() ? name : null;
    })),
  ]);
  return {
    createdAt: Number(info.birthtimeMs),
    modifiedAt: Number(info.mtimeMs),
    zone,
    sidecars: sidecars.filter(Boolean),
  };
}
