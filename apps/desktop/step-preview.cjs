const { readFile, writeFile } = require('node:fs/promises');
const { parentPort, workerData } = require('node:worker_threads');
const initialize = require('occt-import-js');

(async () => {
  const data = await readFile(workerData.input);
  const library = await initialize();
  const scene = library.ReadStepFile(data, null);
  if (!scene.success || !scene.meshes.length) throw new Error('The STEP file contains no readable geometry.');
  const result = JSON.stringify(scene);
  if (Buffer.byteLength(result) > 128 * 1024 * 1024) throw new Error('STEP geometry exceeds the preview limit.');
  await writeFile(workerData.output, result, { flag: 'wx' });
  parentPort.postMessage(null);
})().catch(error => parentPort.postMessage(error.message));
