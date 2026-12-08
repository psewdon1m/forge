import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ensureReleasedOfficeImage, releasedOfficeRuntime } from '../apps/desktop/office-release.mjs';
import { officeArchiveName, officeDescriptorName } from '../apps/desktop/office-runtime-contract.mjs';

test('Office release validates the installation marker and imports only the verified archive once', async () => {
  const temp = await realpath(tmpdir());
  const fixture = await mkdtemp(path.join(temp, 'forge-office-release-'));
  try {
    const bin = path.join(fixture, 'bin');
    const imageRoot = path.join(bin, 'metadata-tools', 'file-intelligence');
    await mkdir(imageRoot, { recursive: true });
    const image = Buffer.from('archive test bytes');
    const sha256 = createHash('sha256').update(image).digest('hex');
    const imageId = '1'.repeat(64);
    const commitSha = 'a'.repeat(40);
    const metadata = JSON.stringify({ schemaVersion: 1, version: '1.2.3', commitSha });
    const metadataFile = path.join(bin, 'metadata-runtime.json');
    const officeFile = path.join(bin, officeDescriptorName);
    const marker = path.join(imageRoot, '.forge-runtime.json');
    const descriptor = { schemaVersion: 1, commitSha, bytes: image.length, sha256, imageIds: [imageId] };
    await writeFile(metadataFile, metadata);
    await writeFile(officeFile, JSON.stringify(descriptor));
    await writeFile(marker, metadata + 'different');
    assert.equal(releasedOfficeRuntime(fixture), undefined);
    await writeFile(marker, metadata);
    await writeFile(officeFile, JSON.stringify({ ...descriptor, commitSha: 'b'.repeat(40) }));
    assert.equal(releasedOfficeRuntime(fixture), undefined);
    await writeFile(officeFile, JSON.stringify(descriptor));
    const runtime = releasedOfficeRuntime(fixture);
    assert.deepEqual(runtime, { ...descriptor, root: imageRoot });

    const script = path.join(fixture, 'docker-fixture.cjs');
    await writeFile(script, `
const fs = require('node:fs');
const [state, id, command, action] = process.argv.slice(2);
if (command === 'version') console.log('linux');
else if (command === 'image' && action === 'inspect') {
  if (fs.existsSync(state)) console.log('sha256:' + id + ' linux amd64');
  else process.exitCode = 1;
} else if (command === 'image' && action === 'load') {
  fs.writeFileSync(state, fs.readFileSync(0), { flag: 'wx' });
} else process.exitCode = 2;
`);
    const state = path.join(fixture, 'loaded');
    const client = [script, state, imageId];
    const load = () => ensureReleasedOfficeImage(process.execPath, client, process.env, runtime);
    const archive = path.join(imageRoot, officeArchiveName);
    await writeFile(archive, Buffer.alloc(image.length));
    await assert.rejects(load(), /Office archive digest changed/);
    await assert.rejects(readFile(state), { code: 'ENOENT' });
    await writeFile(archive, image);
    assert.deepEqual(await Promise.all([load(), load()]), [imageId, imageId]);
    assert.deepEqual(await readFile(state), image);
    assert.equal(await load(), imageId);
  } finally {
    const resolved = await realpath(fixture);
    assert.equal(path.dirname(resolved), temp);
    await rm(resolved, { recursive: true, force: true });
  }
});
