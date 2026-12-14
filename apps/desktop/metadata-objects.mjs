import { access } from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

export const detectorSide = 640;
export const detectorFilter = 'scale=640:640:force_original_aspect_ratio=decrease,pad=640:640:0:0:color=0x727272';
export const detectorDescription = Object.freeze({
  method: 'YOLOX CPU', vocabulary: 'COCO 80', input: [detectorSide, detectorSide], scoreThreshold: .35,
  modelSha256: 'c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063',
});
export const openDetector = Object.freeze({
  method: 'OWL-ViT CPU', vocabulary: 'user labels', input: [768, 768], scoreThreshold: .1,
  modelSha256: '06af49bd5db977936bcddad2b45d0031072673517579d15b8cb42bf015a94156',
});

function exchange(worker, signal, pixels) {
  return new Promise((resolve, reject) => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(35_000)]);
    const cleanup = () => {
      worker.off('message', message);
      worker.off('error', finish);
      worker.off('exit', exit);
      deadline.removeEventListener('abort', abort);
    };
    function finish(error) { cleanup(); reject(error); }
    function message(response) {
      cleanup();
      if (response?.failed) reject(new Error('Object detector failed'));
      else resolve(response);
    }
    function exit() { finish(new Error('Object detector stopped')); }
    function abort() { finish(deadline.reason); }
    if (deadline.aborted) { abort(); return; }
    worker.once('message', message).once('error', finish).once('exit', exit);
    deadline.addEventListener('abort', abort, { once: true });
    if (pixels) worker.postMessage(pixels);
  });
}

export async function withObjectDetector(runtime, signal, run, queries = [], vocabulary) {
  if (!runtime) return run(null);
  vocabulary ??= path.join(runtime, 'open-vocabulary');
  const model = queries.length ? path.join(vocabulary, 'owlvit.onnx') : path.join(runtime, 'yolox.onnx');
  if (!await access(model).then(() => true, () => false)) return run(null);
  const source = queries.length ? './metadata-open-objects-worker.mjs' : './metadata-object-worker.mjs';
  const worker = new Worker(new URL(source, import.meta.url), { workerData: { runtime, vocabulary, queries }, execArgv: [] });
  // A worker may fail between exchanges. The next exchange also observes its exit.
  worker.on('error', () => {});
  try {
    const started = await exchange(worker, signal).catch(() => null);
    signal.throwIfAborted();
    return await run(started?.ready ? async pixels => (await exchange(worker, signal, pixels)).detections : null);
  } finally {
    await worker.terminate();
  }
}
