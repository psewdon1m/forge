import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { MetadataAutoScan } from '../apps/desktop/metadata-autoscan.mjs';

const ok = value => ({ ok: true, value });
const file = (versionId, inspection = {}) => ({ asset: { versionId }, inspection });
const target = { projectId: 'project', targetId: 'inspector' };
const read = (queue, versionId = 'asset', resultId = 'result') => queue.status({ ...target, versionId, resultId });

async function until(check) {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    if (check()) return;
    await delay(5);
  }
  assert.fail('The automatic scan did not advance');
}

function report(pass) {
  if (pass === 'origin') return { recorded: true, status: { status: 'ready' } };
  if (pass === 'deep') return {
    extractors: [{ tool: 'FFprobe', status: 'complete' }, { tool: 'ExifTool', status: 'unavailable', reason: 'tool_missing' }],
    structure: { coverage: [{ analyzer: 'PNG chunks', status: 'complete' },
      { analyzer: 'ExifTool', status: 'unavailable', reason: 'tool_missing' }], artifacts: [{ status: 'complete' }] },
  };
  return { checks: [{ status: 'complete' }] };
}

test('version-scoped background passes page the source and record independently bounded coverage', async () => {
  const calls = [];
  const queue = new MetadataAutoScan({
    files(input) {
      calls.push(['list', input.offset]);
      return ok(input.offset === 0
        ? { files: [file('asset', { location: true })], nextOffset: 1 }
        : { files: [file('second')], nextOffset: null });
    },
    async run(pass, { versionId }) {
      calls.push([pass, versionId]);
      if (pass === 'forensic' && versionId === 'asset') {
        return { ok: false, error: { code: 'DECODER_UNAVAILABLE' } };
      }
      return ok(report(pass));
    },
  }, { delay: 1 });
  try {
    queue.observe(target, { id: 'result', itemCount: 2 });
    assert.equal(read(queue).stages.rawTags.status, 'queued');
    await until(() => read(queue)?.finished);
    const status = read(queue);
    assert.equal(status.completed, 2);
    assert.deepEqual(Object.fromEntries(Object.entries(status.stages).map(([key, value]) => [key, value.status])), {
      basic: 'ready', origin: 'ready', deep: 'partial', rawTags: 'partial', structure: 'ready',
      embeddedAssets: 'ready', forensic: 'unavailable', intelligence: 'ready', privacyRisk: 'partial',
    });
    assert(status.risks.some(item => item.kind === 'location'));
    assert.equal(status.stages.rawTags.detail, 'A required metadata reader is missing.');
    assert(status.risks.some(item => item.kind === 'unexaminedSurface'));
    assert.deepEqual(calls, [
      ['list', 0], ['origin', 'asset'], ['deep', 'asset'], ['forensic', 'asset'], ['intelligence', 'asset'],
      ['list', 1], ['origin', 'second'], ['deep', 'second'], ['forensic', 'second'], ['intelligence', 'second'],
    ]);
    queue.observe(target, { id: 'result', itemCount: 2 });
    assert.equal(read(queue).completed, 2);

    const selection = { ...target, resultId: 'result', versionId: 'asset' };
    queue.replaceReport({ ...selection, resultId: 'obsolete' }, 'forensic', ok(report('forensic')));
    assert.equal(read(queue).stages.forensic.status, 'unavailable');
    queue.replaceReport(selection, 'forensic', ok({ checks: [{ status: 'complete' }],
      findings: [{ code: 'trailingData' },
        { code: 'possiblePdfCoveringFill', confidence: 'hypothesis', evidence: { rectangleUserSpace: [0, 0, 10, 10] } },
        { code: 'alternateThumbnailAppearance', confidence: 'hypothesis', evidence: { offset: 731 } },
        { code: 'sharedEmbeddedThumbnail', confidence: 'computed', evidence: { peerName: 'PRIVATE' } },
        { code: 'sharedContainerMember', confidence: 'computed', evidence: { matches: ['PRIVATE'] } },
        { code: 'exactDuplicate', confidence: 'computed', evidence: { versionId: 'PRIVATE' } },
        { code: 'sharedXmpIdentifier', confidence: 'recorded', evidence: { peerVersionId: 'PRIVATE' } }] }));
    assert.equal(read(queue).stages.forensic.status, 'ready');
    assert(read(queue).risks.some(risk => risk.kind === 'trailingData'));
    assert.deepEqual(read(queue).risks.filter(risk => risk.evidence), [
      { kind: 'redactionExposure', observedBy: 'forensic', action: 'rebuild',
        evidence: { reportKind: 'forensic', findingCode: 'possiblePdfCoveringFill', confidence: 'hypothesis' } },
      { kind: 'thumbnailAppearanceMismatch', observedBy: 'forensic', action: 'reviewRepresentations',
        evidence: { reportKind: 'forensic', findingCode: 'alternateThumbnailAppearance', confidence: 'hypothesis' } },
      { kind: 'sharedEmbeddedThumbnail', observedBy: 'forensic', action: 'reviewRepresentations',
        evidence: { reportKind: 'forensic', findingCode: 'sharedEmbeddedThumbnail', confidence: 'computed' } },
      { kind: 'sharedContainerMember', observedBy: 'forensic', action: 'reviewRepresentations',
        evidence: { reportKind: 'forensic', findingCode: 'sharedContainerMember', confidence: 'computed' } },
      { kind: 'exactDuplicate', observedBy: 'forensic', action: 'reviewRepresentations',
        evidence: { reportKind: 'forensic', findingCode: 'exactDuplicate', confidence: 'computed' } },
      { kind: 'sharedXmpIdentifier', observedBy: 'forensic', action: 'removeMetadata',
        evidence: { reportKind: 'forensic', findingCode: 'sharedXmpIdentifier', confidence: 'recorded' } },
    ]);
    queue.replaceReport(selection, 'forensic', ok(report('forensic')));
    assert(!read(queue).risks.some(risk => risk.kind === 'trailingData'));
    assert(!read(queue).risks.some(risk => risk.evidence));
    assert(read(queue).risks.some(risk => risk.kind === 'location'));
    assert(read(queue).risks.some(risk => risk.kind === 'unexaminedSurface' && risk.observedBy === 'deep'));
    assert.equal(read(queue).completed, 2);
  } finally {
    queue.clear();
  }
});

test('source replacement cancels a pending pass and invalidates the previous states', async () => {
  let canceled = false;
  const queue = new MetadataAutoScan({
    files: ({ resultId }) => ok({ files: [file(resultId)], nextOffset: null }),
    run(pass, { resultId }, signal) {
      if (pass !== 'deep' || resultId !== 'old') return ok(report(pass));
      return new Promise(resolve => signal.addEventListener('abort', () => {
        canceled = true;
        resolve(ok(report(pass)));
      }, { once: true }));
    },
  }, { delay: 1 });
  try {
    queue.observe(target, { id: 'old', itemCount: 1 });
    await until(() => read(queue, 'old', 'old')?.stages.deep.status === 'running');
    queue.observe(target, { id: 'new', itemCount: 1 });
    assert.equal(read(queue, 'old', 'old'), null);
    await until(() => read(queue, 'new', 'new')?.finished);
    assert.equal(canceled, true);
    assert.equal(read(queue, 'new', 'new').stages.intelligence.status, 'ready');
    queue.prune(target.projectId, new Set());
    assert.equal(read(queue, 'new', 'new'), null);
  } finally {
    queue.clear();
  }
});

test('interactive scans suspend automatic work and automatic passes retry after release', async () => {
  let attempts = 0;
  const queue = new MetadataAutoScan({
    files: () => ok({ files: [file('asset')], nextOffset: null }),
    run(pass, _input, signal) {
      if (pass !== 'intelligence' || ++attempts > 1) return ok(report(pass));
      return new Promise(resolve => signal.addEventListener('abort', () => {
        resolve({ ok: false, error: { code: 'SEMANTIC_CANCELED' } });
      }, { once: true }));
    },
  }, { delay: 1 });
  try {
    queue.observe(target, { id: 'result', itemCount: 1 });
    await until(() => read(queue)?.stages.intelligence.status === 'running');
    await queue.foreground(async () => {
      await delay(15);
      assert.equal(attempts, 1);
      assert.equal(read(queue).stages.intelligence.status, 'queued');
    });
    await until(() => read(queue)?.finished);
    assert.equal(attempts, 2);
    assert.equal(read(queue).stages.intelligence.status, 'ready');
  } finally {
    queue.clear();
  }
});

test('a canceled Intelligence pass preserves completed evidence and lets the next file run', async () => {
  let cancelIntelligence;
  const queue = new MetadataAutoScan({
    files: () => ok({ files: [file('asset'), file('next')], nextOffset: null }),
    run(pass, { versionId }) {
      if (pass === 'intelligence' && versionId === 'asset') {
        return new Promise(resolve => {
          cancelIntelligence = () => resolve({ ok: false, error: { code: 'SEMANTIC_CANCELED' } });
        });
      }
      return ok(report(pass));
    },
  }, { delay: 1 });
  try {
    queue.observe(target, { id: 'result', itemCount: 2 });
    await until(() => cancelIntelligence);
    assert.equal(read(queue, 'next').stages.basic.status, 'ready');
    assert.equal(read(queue, 'next').stages.intelligence.status, 'queued');
    assert.equal(read(queue).stages.forensic.status, 'ready');
    cancelIntelligence();
    await until(() => read(queue)?.finished);
    assert.equal(read(queue).stages.forensic.status, 'ready');
    assert.equal(read(queue).stages.intelligence.status, 'canceled');
    assert(read(queue).risks.some(item => item.kind === 'unexaminedSurface'));
    assert.equal(read(queue, 'next').stages.intelligence.status, 'ready');
  } finally {
    cancelIntelligence?.();
    queue.clear();
  }
});

test('a file beyond the automatic budget records uninspected stages without using heavy workers', async () => {
  const calls = [];
  const queue = new MetadataAutoScan({
    files: () => ok({ files: [{ asset: { versionId: 'asset', bytes: 128 * 1024 * 1024 + 1 } }], nextOffset: null }),
    run(pass) { calls.push(pass); return ok(report(pass)); },
  }, { delay: 1 });
  try {
    queue.observe(target, { id: 'result', itemCount: 1 });
    await until(() => read(queue)?.finished);
    assert.deepEqual(calls, ['origin']);
    assert.equal(read(queue).stages.intelligence.status, 'partial');
    assert.match(read(queue).stages.deep.detail, /128 MiB/);
    assert(read(queue).risks.some(item => item.kind === 'unexaminedSurface'));
  } finally {
    queue.clear();
  }
});
