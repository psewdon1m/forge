import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

const side = 640;
const cells = side * side;
const labels = ('person,bicycle,car,motorcycle,airplane,bus,train,truck,boat,traffic light,fire hydrant,stop sign,parking meter,bench,bird,cat,dog,horse,sheep,cow,elephant,bear,zebra,giraffe,' +
  'backpack,umbrella,handbag,tie,suitcase,frisbee,skis,snowboard,sports ball,kite,baseball bat,baseball glove,skateboard,surfboard,tennis racket,bottle,wine glass,cup,fork,knife,spoon,bowl,banana,apple,sandwich,orange,' +
  'broccoli,carrot,hot dog,pizza,donut,cake,chair,couch,potted plant,bed,dining table,toilet,tv,laptop,mouse,remote,keyboard,cell phone,microwave,oven,toaster,sink,refrigerator,book,clock,vase,scissors,teddy bear,hair drier,toothbrush').split(',');
const expectedModel = 'c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063';
const scoreFloor = .35;
const grid = [8, 16, 32].flatMap(stride => Array.from({ length: (side / stride) ** 2 }, (_, i) =>
  [i % (side / stride), Math.floor(i / (side / stride)), stride]));

function predictions(output) {
  if (output.dims.length !== 3 || output.dims[0] !== 1 || output.dims[1] !== grid.length || output.dims[2] !== 5 + labels.length) {
    throw new Error('Unexpected detector output');
  }
  const stride = 5 + labels.length;
  const rows = [];
  const scale = value => Math.min(side, Math.max(0, value));
  for (const [index, [x, y, cell]] of grid.entries()) {
    const i = index * stride;
    const objectness = output.data[i + 4];
    if (objectness < scoreFloor) continue;
    let category = 0;
    for (let next = 1; next < labels.length; next++) {
      if (output.data[i + 5 + next] > output.data[i + 5 + category]) category = next;
    }
    const score = objectness * output.data[i + 5 + category];
    if (!Number.isFinite(score) || score < scoreFloor) continue;
    const cx = (output.data[i] + x) * cell, cy = (output.data[i + 1] + y) * cell;
    const w = Math.exp(output.data[i + 2]) * cell, h = Math.exp(output.data[i + 3]) * cell;
    if (![cx, cy, w, h].every(Number.isFinite)) continue;
    const box = [scale(cx - w / 2), scale(cy - h / 2), scale(cx + w / 2), scale(cy + h / 2)];
    if (box[2] <= box[0] || box[3] <= box[1]) continue;
    rows.push({ label: labels[category], score, box });
  }
  const kept = [];
  for (const item of rows.sort((one, two) => two.score - one.score).slice(0, 512)) {
    if (kept.some(other => other.label === item.label && overlap(item.box, other.box) > .6)) continue;
    kept.push(item);
    if (kept.length >= 64) break;
  }
  return kept.map(item => ({ label: item.label, score: Math.round(item.score * 1000) / 1000,
    box: [item.box[0], item.box[1], item.box[2] - item.box[0], item.box[3] - item.box[1]].map(Math.round) }));
}

function overlap(a, b) {
  const shared = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
    Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  return shared / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - shared);
}

try {
  const runtime = workerData.runtime;
  const require = createRequire(path.join(runtime, 'package.json'));
  const ort = require('onnxruntime-node');
  const model = await readFile(path.join(runtime, 'yolox.onnx'));
  if (createHash('sha256').update(model).digest('hex') !== expectedModel) throw new Error('Detector model digest changed');
  const session = await ort.InferenceSession.create(model, { executionProviders: ['cpu'], intraOpNumThreads: 2, interOpNumThreads: 1 });
  parentPort.on('message', async pixels => {
    try {
      if (!(pixels instanceof Uint8Array) || pixels.length !== cells * 3) throw new Error('Invalid detector input');
      const input = new Float32Array(pixels.length);
      for (let index = 0; index < cells; index++) {
        input[index] = pixels[index * 3];
        input[index + cells] = pixels[index * 3 + 1];
        input[index + cells * 2] = pixels[index * 3 + 2];
      }
      const outputs = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, side, side]) });
      parentPort.postMessage({ detections: predictions(outputs[session.outputNames[0]]) });
    } catch { parentPort.postMessage({ failed: true }); }
  });
  parentPort.postMessage({ ready: true });
} catch { parentPort.postMessage({ failed: true }); }
