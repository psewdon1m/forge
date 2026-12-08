import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources/bin/forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
assert(executable, 'Select the exact installed or dev Core');
const qualification = path.join(root, '.local/qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'png-parser-comparison-'));
const title = 'PNG parser comparison';
const project = path.join(run, title);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const integer = number => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(number);
  return buffer;
};
const chunk = (name, data = Buffer.alloc(0)) => {
  const payload = Buffer.concat([Buffer.from(name), data]);
  return Buffer.concat([integer(data.length), payload, integer(crc32(payload))]);
};
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const header = (width = 2, height = 2, colorType = 2) => chunk('IHDR', Buffer.concat([
  integer(width), integer(height), Buffer.from([8, colorType, 0, 0, 0]),
]));
const pixels = color => Buffer.alloc(12, Buffer.from(color));
const first = pixels([10, 80, 114]), second = pixels([200, 3, 51]), poster = pixels([76, 1, 100]);
const compress = sample => {
  const stride = sample.length / 2;
  return deflateSync(Buffer.concat([Buffer.of(0), sample.subarray(0, stride), Buffer.of(0), sample.subarray(stride)]));
};
const image = (sample, sequence) => sequence === undefined ? chunk('IDAT', compress(sample))
  : chunk('fdAT', Buffer.concat([integer(sequence), compress(sample)]));
const ending = chunk('IEND');
const plain = Buffer.concat([signature, header(), image(first), ending]);
const control = (sequence, width = 2, height = 2) => chunk('fcTL', Buffer.concat([
  integer(sequence), integer(width), integer(height), Buffer.alloc(8), Buffer.of(0, 1, 0, 10, 0, 0),
]));
const animation = ({ separate = false, count = 2, delta = false } = {}) => {
  const middle = separate ? [image(poster), control(0), image(first, 1), control(2), image(second, 3)]
    : [control(0), image(first), control(1, delta ? 1 : 2), image(delta ? second.subarray(0, 6) : second, 2)];
  return Buffer.concat([signature, header(), chunk('acTL', Buffer.concat([integer(count), integer(3)])), ...middle, ending]);
};
const damaged = Buffer.from(plain);
damaged[damaged.length - 1] ^= 1;
const tailCanary = 'PRIVATE_PNG_DECODER_TAIL';
const withTail = '04-post-iend.png';
const fixtures = {
  '01-strict.png': plain,
  '02-animated.png': animation(),
  '03-poster.png': animation({ separate: true }),
  [withTail]: Buffer.concat([plain, Buffer.from(tailCanary)]),
  '05-bad-crc.png': damaged,
  '06-outside-profile.png': Buffer.concat([signature, header(), chunk('tEXt', Buffer.from('Author\0Control')), image(first), ending]),
  '07-decode-limit.png': Buffer.concat([signature, header(4096, 4096), image(first), ending]),
  '08-composited-frame.png': animation({ delta: true }),
  '09-frame-declaration.png': animation({ count: 1 }),
};

function verify(command, input, args = []) {
  const result = spawnSync(executable, [command, ...args], { input, encoding: 'utf8', timeout: 20_000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
assert.equal(verify('--verify-privacy-png', plain, ['2', '2', sha(first)]).sha256, sha(plain));
for (const separate of [false, true]) {
  const plan = Buffer.from(JSON.stringify({ width: 2, height: 2, plays: 3, posterSha256: separate ? sha(poster) : null,
    frames: [first, second].map(sample => ({ delay: [1, 10], pixelSha256: sha(sample) })) }));
  const bytes = animation({ separate });
  assert.equal(verify('--verify-privacy-apng', Buffer.concat([integer(plan.length), plan, bytes])).sha256, sha(bytes));
}

process.env.FORGE_METADATA_EXIFTOOL = path.join(run, 'disabled-exiftool.exe');
const core = new CoreClient(executable);
try {
  const request = async (kind, args = {}) => {
    const response = await core.request({ kind, ...args });
    assert(response.ok, JSON.stringify(response.error));
    return response.value;
  };
  await request('createIn', { parent: run, title });
  await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(project, name), bytes)));
  let { revision } = await request('view');
  const apply = async change => {
    revision = (await request('apply', { request: { change, baseRevision: revision, operationId: randomUUID() } })).revision;
  };
  const add = async kind => {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: kind, position: { x: 0, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + kind, plainId: randomUUID(), schemaVersion: 1, payload: '{}',
    } } });
    return id;
  };
  const directory = await add('directory'), targetId = await add('metadata');
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' },
    target: { nodeId: targetId, portId: 'files' } });
  const { id: resultId } = await request('runMetadata', { request: { baseRevision: revision, operationId: randomUUID(), targetId } });
  const { files } = await request('metadataFiles', { targetId, resultId, offset: 0, limit: 20 });
  const select = name => ({ targetId, resultId, versionId: files.find(row => row.asset.name === name).asset.versionId });
  const reports = {};
  for (const [name, bytes] of Object.entries(fixtures)) {
    const report = reports[name] = await request('metadataForensic', select(name));
    assert.equal(report.algorithm, 'forge.metadata.forensic.v7');
    assert.equal(report.fileSha256, sha(bytes));
    assert.deepEqual(await readFile(path.join(project, name)), bytes);
  }
  const coverage = name => reports[name].checks.find(row => row.name === 'PNG parser agreement')?.status;
  const findings = name => reports[name].findings.filter(row => row.code === 'parserDisagreement');
  for (const name of ['01-strict.png', '02-animated.png', '03-poster.png']) {
    assert.equal(coverage(name), 'complete', name);
    assert.deepEqual(findings(name), [], name);
  }
  assert.equal(coverage(withTail), 'partial');
  assert.deepEqual(findings(withTail).map(item => [item.confidence, item.evidence]), [['observed', {
    metric: 'parserAcceptance', strictAccepted: false, decoderAccepted: true, strictReading: null,
    decoderReading: { dimensions: [2, 2], animationFrames: null, separatePoster: false },
  }]]);
  assert.equal(coverage('05-bad-crc.png'), 'partial');
  assert.deepEqual(findings('05-bad-crc.png'), []);
  assert.equal(coverage('06-outside-profile.png'), 'unsupported');
  assert.equal(coverage('07-decode-limit.png'), 'limit');
  assert.equal(coverage('08-composited-frame.png'), 'unsupported');
  assert.equal(coverage('09-frame-declaration.png'), 'partial');
  assert.deepEqual(findings('09-frame-declaration.png').map(item => [item.confidence, item.evidence]), [['observed', {
    metric: 'frameCount', frameControlCount: 2, decoderFrameCount: 1, strictAccepted: false, decoderAccepted: true,
  }]]);

  const staged = path.join(run, 'forensic.json');
  const reportInput = { ...select(withTail), reportKind: 'forensic' };
  await writeFile(staged, JSON.stringify(reports[withTail]));
  await request('metadataReport', { ...reportInput, staged });
  const exported = await request('metadataPublicReport', reportInput);
  assert(!new RegExp(`decoderReading|strictAccepted|pixelDigests|${tailCanary}`, 'u').test(JSON.stringify(exported)));
  await writeFile(path.join(run, 'observations.json'), JSON.stringify({ reports, exported }, null, 2));
  console.log(JSON.stringify({ outcome: 'PASS', run, installed: Boolean(slot), fixtures: Object.keys(fixtures).length,
    strictVerifierAccepted: true, observedParserDisagreement: true, publicEvidenceExcluded: true, sourcePreserved: true }));
} finally {
  await core.close();
}
