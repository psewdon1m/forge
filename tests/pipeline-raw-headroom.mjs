import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const files = process.argv.slice(2).map(file => path.resolve(file));
assert(files.length, 'Pass paths to one or more original camera RAW files.');
const root = path.resolve(import.meta.dirname, '..');
const evidence = path.join(root, '.local', 'qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'pipeline-raw-headroom-'));
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const id = randomUUID;
const element = (kind, x, options = {}) =>
  ({ id: id(), kind, position: { x, y: 0 }, width: 200, height: 136, text: '', ...options });
const wire = (from, to, sourcePort = 'image') =>
  ({ id: id(), from: from.id, to: to.id, sourcePort, targetPort: 'image', text: '', route: 'orthogonal' });
const viewport = { x: 0, y: 0, zoom: 1 };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function scopeData(bytes) {
  const width = bytes.readUInt32LE(0);
  const height = bytes.readUInt32LE(4);
  const end = 8 + width * height * 4;
  assert.equal(bytes.length, end + 16);
  assert.equal(bytes.toString('ascii', end, end + 4), 'FSR1');
  return { pixels: bytes.subarray(8, end), width, height, above: bytes.readUInt32LE(end + 4),
    below: bytes.readUInt32LE(end + 8), peak: bytes.readFloatLE(end + 12) };
}

const contrast = { channels: [true, true, true, false], gain: 1, lift: 0, gamma: 1, contrast: 0,
  brightness: 0, saturation: 1, low: 0, high: 1, direction: 'forward',
  clipBlack: false, clipWhite: false, preDivide: false };
const identity = [[0, 0], [1, 1]];
const curves = { colorSpace: 'rgb', channels: Array.from({ length: 5 }, () => [identity, identity, identity]), alpha: identity };
curves.channels[0][0] = [[0, 0], [.5, .48], [1, 1]];
const tone = { contrast: 1, gain: 1, lift: 0, gamma: 1, brightness: 0 };
const levels = { inputLow: 0, inputMid: 1, inputHigh: 1, outputLow: 0, outputHigh: 1 };
const grade = { hue: 0, saturation: 1, tint: 0, strength: 0, tintMode: 'better',
  tone: Array(4).fill(tone), levels: Array(4).fill(levels), suppression: Array(6).fill(1), suppressionAngle: 0 };
const corrector = { ranges: [{ ...grade, saturation: .95 }, grade, grade, grade], histogram: Array(4).fill('keep') };
const blur = { filter: 'box', channels: [true, true, true, true], lockXy: true, sizeX: 2, sizeY: 2, passes: 1, blend: 1 };

for (const [index, file] of files.entries()) {
  const core = new CoreClient(executable);
  const value = async input => {
    const reply = await core.request(input);
    assert.equal(reply.ok, true, input.kind + ' ' + JSON.stringify(reply.error));
    return reply.value;
  };
  const view = () => value({ kind: 'view', renderEditorOutputs: false });
  const edit = async change => value({ kind: 'apply', request: { operationId: id(), baseRevision: (await view()).revision, change } });
  const importImage = async file => (await value({ kind: 'importAssets',
    request: { paths: [file], operationId: id(), baseRevision: (await view()).revision, position: { x: 0, y: 0 } } })).items[0];
  async function makePipeline(source, canvas) {
    const nodeId = id();
    await edit({ kind: 'add', node: { id: nodeId, label: 'Pipeline', position: { x: 300, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.pipeline', plainId: id(), schemaVersion: 1,
      payload: JSON.stringify({ recipe: null, exports: [], canvas }),
    } } });
    await edit({ kind: 'connect', id: id(), source: { nodeId: source.nodeId, portId: 'images' },
      target: { nodeId, portId: 'images' } });
    return nodeId;
  }
  const destination = name => path.join(run, index + '-' + name);
  async function scope(targetId, element, name) {
    const output = destination(name + '.rgba');
    await value({ kind: 'exportPipelineScopePixels', targetId, scopeId: element.id, destination: output });
    return scopeData(await readFile(output));
  }
  try {
    const originalHash = digest(await readFile(file));
    await value({ kind: 'createIn', parent: run, title: 'RAW ' + index });
    const raw = await importImage(file);
    assert.equal(raw.asset.format, 'raw');
    assert.equal(raw.asset.sha256, originalHash);
    const importer = element('import', 0);
    const develop = element('rawDevelop', 240, { rawDevelop: { exposure: 0, balance: 'asShot' } });
    const gain = element('contrast', 480, { contrast: { ...contrast } });
    const monitor = element('histogram', 720);
    const exporter = element('export', 960);
    const graph = { elements: [importer, develop, gain, monitor, exporter], lines: [
      wire(importer, develop), wire(develop, gain), wire(gain, monitor), wire(gain, exporter),
    ], viewport };
    const target = await makePipeline(raw, graph);
    const save = () => edit({ kind: 'editEditorCanvas', id: target, document: graph });
    const neutral = await scope(target, monitor, 'neutral');
    develop.rawDevelop.exposure = 3;
    await save();
    const bright = await scope(target, monitor, 'plus-3ev');
    assert(bright.peak > 1 && bright.above > 0, 'Positive EV must preserve samples above SDR white');
    assert(Math.abs(bright.peak / neutral.peak - 8) < .0001, 'Exposure must multiply scene RGB by 2^EV');

    gain.contrast.gain = .125;
    await save();
    const recovered = await scope(target, monitor, 'recovered');
    assert.equal(recovered.width, neutral.width);
    assert.equal(recovered.height, neutral.height);
    assert(Math.abs(recovered.peak - neutral.peak) < .0001);
    let maxError = 0;
    for (let i = 0; i < recovered.pixels.length; i++) {
      maxError = Math.max(maxError, Math.abs(recovered.pixels[i] - neutral.pixels[i]));
    }
    assert(maxError <= 1, '+3 EV then inverse gain must restore the original rendered RGB');

    // All four nodes are active. The intermediate values must still exceed SDR white.
    gain.contrast.gain = 1.1;
    const c = element('curves', 1200, { curves });
    const b = element('blur', 1440, { blur });
    const k = element('corrector', 1680, { corrector });
    graph.elements.push(c, b, k);
    graph.lines = [wire(importer, develop), wire(develop, c), wire(c, b), wire(b, k), wire(k, gain),
      wire(gain, monitor), wire(gain, exporter)];
    exporter.delivery = 'linearExr';
    await save();
    const graded = await scope(target, monitor, 'graded');
    assert(graded.above > 0 && graded.peak > 1);
    const published = (await value({ kind: 'view' })).editorOutputs?.[target];
    const exr = destination('linear.exr');
    if (!published) {
      const reply = await core.request({ kind: 'exportAsset', nodeId: target, versionId: id(), destination: exr });
      assert.fail('Pipeline did not publish OpenEXR: ' + JSON.stringify(reply.error));
    }
    assert.equal(published.format, 'exr');
    await value({ kind: 'exportAsset', nodeId: target, versionId: published.versionId, destination: exr });
    const roundTrip = await importImage(exr);
    const { exr: catalog } = await value({ kind: 'pipelineSourceInfo', nodeId: roundTrip.nodeId, versionId: roundTrip.asset.versionId });
    const pass = catalog.passes.find(pass => pass.color);
    assert(pass, 'The exported OpenEXR must expose a color pass');
    const input = element('import', 0);
    const slicer = element('exrSlicer', 240);
    const check = element('histogram', 480);
    const checkId = await makePipeline(roundTrip, { elements: [input, slicer, check],
      lines: [wire(input, slicer), wire(slicer, check, { layer: pass.id })], viewport });
    const persisted = await scope(checkId, check, 'exr-reopened');
    assert.equal(persisted.peak, graded.peak, 'OpenEXR must preserve the linear peak after reopening');
    assert.equal(persisted.above, graded.above);
    assert.equal(persisted.below, graded.below);
    assert.equal(persisted.width, graded.width);
    assert.equal(persisted.height, graded.height);
    if (published.bytes > 128 * 1024 * 1024) {
      const viewerPng = destination('linear-view.png');
      await value({ kind: 'exportViewerAsset', nodeId: roundTrip.nodeId, versionId: roundTrip.asset.versionId,
        destination: viewerPng });
      assert.equal((await readFile(viewerPng)).toString('ascii', 1, 4), 'PNG');
    }
    if (index === 0) {
      await value({ kind: 'runPipelineBatch', id: target, operationId: id(), baseRevision: (await view()).revision });
      const node = (await view()).space.nodes.find(node => node.id === target);
      const batch = JSON.parse(node.content.payload).batch;
      assert.equal(batch.length, 1);
      const database = new DatabaseSync(path.join(run, 'RAW ' + index, '.forge', 'workspace.sqlite'), { readOnly: true });
      try {
        const { metadata } = database.prepare('SELECT metadata FROM asset_versions WHERE version_id = ?').get(batch[0].versionId);
        const batchAsset = JSON.parse(metadata);
        assert.equal(batchAsset.format, 'exr');
        assert.equal(batchAsset.sha256, published.sha256);
      } finally { database.close(); }
      exporter.delivery = 'sdrPng';
      await save();
      const display = (await value({ kind: 'view' })).editorOutputs?.[target];
      assert.equal(display?.format, 'png');
      const png = destination('sdr.png');
      await value({ kind: 'exportAsset', nodeId: target, versionId: display.versionId, destination: png });
      assert.equal((await readFile(png)).toString('ascii', 1, 4), 'PNG');
    }
    assert.equal(digest(await readFile(file)), originalHash);
    console.log(JSON.stringify({ file: path.basename(file), neutralPeak: neutral.peak, overWhiteAtPlus3Ev: bright.above,
      brightPeak: bright.peak, recoveredPeak: recovered.peak, recoveredMaxByteError: maxError,
      gradedPeak: graded.peak, exportedExrPeak: persisted.peak, exrBytes: published.bytes }));
  } finally { core.close(); }
}

console.log('RAW headroom and linear OpenEXR round-trip PASS. Evidence: ' + run);
