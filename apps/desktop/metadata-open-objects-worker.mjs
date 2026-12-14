import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

const side = 768;
const area = side ** 2;
const imageMean = [.48145466, .4578275, .40821073];
const imageStd = [.26862954, .26130258, .27577711];
const modelHash = '06af49bd5db977936bcddad2b45d0031072673517579d15b8cb42bf015a94156';
const scoreFloor = .10;

function inferRegions(logits, boxes, labels) {
  const count = boxes.dims.at(-2);
  if (boxes.dims.at(-1) !== 4 || count !== logits.dims.at(-2) || logits.dims.at(-1) !== labels.length) {
    throw new Error('Unexpected open-vocabulary output');
  }
  const results = [];
  const bound = number => Math.round(side * Math.min(1, Math.max(0, number)));
  for (let index = 0; index < count; index++) {
    let best = 0;
    for (let query = 1; query < labels.length; query++) {
      if (logits.data[index * labels.length + query] > logits.data[index * labels.length + best]) best = query;
    }
    const score = 1 / (1 + Math.exp(-logits.data[index * labels.length + best]));
    if (!Number.isFinite(score) || score < scoreFloor) continue;
    const [cx, cy, width, height] = boxes.data.subarray(index * 4, index * 4 + 4);
    if (![cx, cy, width, height].every(Number.isFinite)) continue;
    const x = bound(cx - width / 2), y = bound(cy - height / 2);
    const w = bound(cx + width / 2) - x, h = bound(cy + height / 2) - y;
    if (w > 0 && h > 0) results.push({ label: labels[best], score, box: [x, y, w, h] });
  }
  const selected = [];
  for (const item of results.sort((a, b) => b.score - a.score)) {
    if (selected.some(other => other.label === item.label && overlap(other.box, item.box) > .45)) continue;
    selected.push(item);
    if (selected.length >= 32) break;
  }
  return selected.map(item => ({ ...item, score: Math.round(item.score * 1000) / 1000 }));
}

function overlap(a, b) {
  const w = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const h = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  const common = w * h;
  return common / (a[2] * a[3] + b[2] * b[3] - common);
}

try {
  const folder = workerData.vocabulary;
  const require = createRequire(path.join(workerData.runtime, 'package.json'));
  const ort = require('onnxruntime-node');
  const portableTokenizer = path.join(folder, 'tokenizers');
  const { Tokenizer } = existsSync(portableTokenizer) ? require(portableTokenizer)
    : createRequire(path.join(folder, 'package.json'))('@huggingface/tokenizers');
  const [tokenizerData, tokenizerConfig, model] = await Promise.all([
    readFile(path.join(folder, 'tokenizer.json'), 'utf8'),
    readFile(path.join(folder, 'tokenizer_config.json'), 'utf8'),
    readFile(path.join(folder, 'owlvit.onnx')),
  ]);
  if (createHash('sha256').update(model).digest('hex') !== modelHash) throw new Error('Open vocabulary model digest changed');
  const tokenizer = new Tokenizer(JSON.parse(tokenizerData), JSON.parse(tokenizerConfig));
  const session = await ort.InferenceSession.create(model, { executionProviders: ['cpu'], intraOpNumThreads: 3, interOpNumThreads: 1 });
  parentPort.on('message', async pixels => {
    try {
      if (!(pixels instanceof Uint8Array) || pixels.length !== area * 3) throw new Error('Invalid detector input');
      const names = workerData.queries;
      const maxTokens = 16;
      const ids = new BigInt64Array(names.length * maxTokens), attention = new BigInt64Array(ids.length);
      for (const [index, label] of names.entries()) {
        const encoded = tokenizer.encode('a photo of ' + label).ids;
        if (encoded.length > maxTokens) encoded.splice(maxTokens - 1, encoded.length, encoded.at(-1));
        ids.set(encoded.map(BigInt), index * maxTokens);
        attention.fill(1n, index * maxTokens, index * maxTokens + encoded.length);
      }
      const values = new Float32Array(area * 3);
      for (let i = 0; i < area; i++) {
        for (let channel = 0; channel < 3; channel++) values[channel * area + i] =
          (pixels[i * 3 + channel] / 255 - imageMean[channel]) / imageStd[channel];
      }
      const outputs = await session.run({
        input_ids: new ort.Tensor('int64', ids, [names.length, maxTokens]),
        attention_mask: new ort.Tensor('int64', attention, [names.length, maxTokens]),
        pixel_values: new ort.Tensor('float32', values, [1, 3, side, side]),
      });
      parentPort.postMessage({ detections: inferRegions(outputs.logits, outputs.pred_boxes, names) });
    } catch { parentPort.postMessage({ failed: true }); }
  });
  parentPort.postMessage({ ready: true });
} catch { parentPort.postMessage({ failed: true }); }
