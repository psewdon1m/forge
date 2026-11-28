import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const xrayRelease = Object.freeze({
  version: '26.11.9',
  archive: 'Xray-windows-64.zip',
  archiveSha256: '1262522266337b824f07beb8e1375786b437683b3890105469088f8e17e0a69d',
  executableSha256: '1ca7a2cf61ba2c5d20b21a80d405b57933939751081cb289f07bd8ddf7cc3185',
  licenseSha256: '1f256ecad192880510e84ad60474eab7589218784b9a50bc7ceee34c2b91f1d5',
});

export const xrayUpstream = 'https://github.com/XTLS/Xray-core';
export const xraySource = xrayUpstream + '/tree/v' + xrayRelease.version;
export const xrayArchiveUrl = xrayUpstream + '/releases/download/v' + xrayRelease.version + '/' + xrayRelease.archive;
export const xrayDevelopmentDirectory = root => path.join(root, '.local', 'xray', xrayRelease.version);

export async function verifyXrayFile(file, expected) {
  return createHash('sha256').update(await readFile(file)).digest('hex') === expected;
}
