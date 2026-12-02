import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(import.meta.dirname, '..');
const qualification = path.join(root, '.local', 'qualification');
const fixtures = process.env.FORGE_C2PA_TEST_FIXTURES;
assert(fixtures && path.isAbsolute(fixtures), 'Set FORGE_C2PA_TEST_FIXTURES to the upstream c2patool sample directory.');
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'fi-c2pa-'));
const title = 'C2PA qualification';
const project = path.join(run, title);
let core = new CoreClient(executable);

async function request(command) {
  const response = await core.request(command);
  assert(response.ok, JSON.stringify(response.error));
  return response.value;
}

const finding = report => report.findings.find(item => item.code === 'c2paValidation');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

try {
  await request({ kind: 'createIn', parent: run, title });
  const signed = await readFile(path.join(fixtures, 'C.jpg'));
  const unsigned = await readFile(path.join(fixtures, 'image.jpg'));
  const tamper = Buffer.concat([signed.subarray(0, 2), Buffer.from([0xff, 0xfe, 0x00, 0x05, 0x42, 0x41, 0x44]), signed.subarray(2)]);
  await Promise.all([writeFile(path.join(project, 'signed.jpg'), signed), writeFile(path.join(project, 'unsigned.jpg'), unsigned),
    writeFile(path.join(project, 'tampered.jpg'), tamper)]);
  const longFile = await open(path.join(project, 'large-tampered.jpg'), 'wx');
  const largeHash = createHash('sha256');
  try {
    const comment = Buffer.alloc(65536);
    comment.set([0xff, 0xfe, 0xff, 0xfe]);
    const write = async data => { largeHash.update(data); await longFile.writeFile(data); };
    await write(signed.subarray(0, 2));
    for (let i = 0; i < 2049; i++) await write(comment);
    await write(signed.subarray(2));
  } finally { await longFile.close(); }
  let revision = (await request({ kind: 'view' })).revision;
  async function apply(change) {
    await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } });
    revision++;
  }
  async function portal(name) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: name, position: { x: 0, y: 0 },
      content: { kind: 'portal', typeId: 'forge.' + name, schemaVersion: 1, plainId: randomUUID(), payload: '{}' } } });
    return id;
  }
  const directory = await portal('directory');
  const targetId = await portal('metadata');
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' }, target: { nodeId: targetId, portId: 'files' } });
  const result = await request({ kind: 'runMetadata', request: { targetId, operationId: randomUUID(), baseRevision: revision } });
  const { files } = await request({ kind: 'metadataFiles', targetId, resultId: result.id, offset: 0, limit: 50 });
  const reports = {};
  async function forensic(name, key = name) {
    const file = files.find(item => item.asset.name === name);
    assert(file, name);
    const report = await request({ kind: 'metadataForensic', targetId, resultId: result.id, versionId: file.asset.versionId });
    reports[key] = report;
    return report;
  }
  const signedReport = await forensic('signed.jpg');
  const authentic = finding(signedReport);
  assert.equal(authentic?.evidence.outcome, 'validUntrusted', JSON.stringify(signedReport.checks));
  assert.equal(authentic.evidence.claimSignatureValidated, true);
  assert.equal(authentic.evidence.assetBindingValidated, true);
  const broken = finding(await forensic('tampered.jpg'));
  assert.equal(broken?.evidence.outcome, 'invalid');
  assert(broken.evidence.failureCodes.some(code => code === 'assertion.dataHash.mismatch'));
  const empty = await forensic('unsigned.jpg');
  assert.equal(finding(empty), undefined);
  assert.equal(empty.checks.find(item => item.name === 'Content Credentials signature').status, 'partial');
  const large = await forensic('large-tampered.jpg');
  assert.equal(large.fileSha256, largeHash.digest('hex'));
  assert.equal(large.checks.find(item => item.name === 'Input').status, 'limit');
  assert.equal(finding(large)?.evidence.outcome, 'invalid');
  core.close();

  const anchors = path.join(fixtures, 'trust_anchors.pem');
  process.env.FORGE_C2PA_TRUST_ANCHORS = anchors;
  core = new CoreClient(executable);
  await request({ kind: 'open', directory: project });
  const trusted = finding(await forensic('signed.jpg', 'trusted'));
  assert.equal(trusted?.evidence.outcome, 'trusted');
  assert.equal(trusted.confidence, 'verified');
  assert.equal(trusted.evidence.trustAnchorsSha256, sha(await readFile(anchors)));
  assert.equal(trusted.evidence.onlineRevocationChecked, false);
  await writeFile(path.join(run, 'reports.json'), JSON.stringify(reports, null, 2));
  console.log(JSON.stringify({ outcome: 'PASS', run, verified: ['signedUntrusted', 'assetTampered', 'unsigned', 'signedTrusted', 'largeStreamedAsset'] }));
} finally { core.close(); }
