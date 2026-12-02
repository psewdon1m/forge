import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

const { runtime, image } = workerData;
const require = createRequire(import.meta.url);
const createTesseract = require(path.join(runtime, 'tesseract.cjs'));
const engine = await createTesseract({ print: () => {}, printErr: () => {} });
engine.FS.mkdir('/tessdata');
for (const language of ['eng', 'rus']) {
  const name = language + '.traineddata';
  engine.FS.writeFile('/tessdata/' + name, await readFile(path.join(runtime, name)));
}
engine.FS.writeFile('/input', image);
const api = new engine.TessBaseAPI();
try {
  if (api.Init('/tessdata', 'eng+rus', 1, null) !== 0 || api.SetImageFile(1, 0) !== 0 || api.Recognize(null) !== 0) {
    throw new Error('Unable to recognize raster text');
  }
  const lines = new Map();
  for (const row of api.GetTSVText().split('\n')) {
    const [level, page, block, paragraph, line, , left, top, width, height, , word] = row.split('\t');
    if (level !== '5' || !word?.trim()) continue;
    const key = [page, block, paragraph, line].join(':');
    const x = Number(left), y = Number(top), right = x + Number(width), bottom = y + Number(height);
    const item = lines.get(key);
    if (item) {
      item.text += ' ' + word.trim();
      item.x = Math.min(item.x, x);
      item.y = Math.min(item.y, y);
      item.right = Math.max(item.right, right);
      item.bottom = Math.max(item.bottom, bottom);
    } else if (lines.size < 256) {
      lines.set(key, { text: word.trim(), x, y, right, bottom });
    }
  }
  parentPort.postMessage([...lines.values()].map(({text, x, y, right, bottom}) =>
    ({ text, box: [x, y, right - x, bottom - y] })));
} finally {
  api.End();
  api.delete();
}
