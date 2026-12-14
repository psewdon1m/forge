import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { parentPort, workerData } from 'node:worker_threads';

const { runtime, image, strict, reuse } = workerData;
const engineFile = path.join(runtime, 'tesseract.cjs');
const require = createRequire(engineFile);
const pinnedFiles = {
  'tesseract.cjs': 'eef5f8b2f8e20e150680b20adaec4a60babafee3adbe8a94583c81fee46e8680',
  'eng.traineddata': '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2',
  'rus.traineddata': 'e16e5e036cce1d9ec2b00063cf8b54472625b9e14d893a169e2b0dedeb4df225',
};

async function runtimeFile(name) {
  const bytes = await readFile(path.join(runtime, name));
  if (strict && createHash('sha256').update(bytes).digest('hex') !== pinnedFiles[name]) {
    throw new Error('The local OCR runtime differs from the supported build');
  }
  return bytes;
}

async function loadEngine() {
  if (!strict) return require(engineFile);
  const bytes = await runtimeFile('tesseract.cjs');
  const module = { exports: {} };
  const load = compileFunction(bytes.toString('utf8'),
    ['exports', 'require', 'module', '__filename', '__dirname'], { filename: engineFile });
  load(module.exports, require, module, engineFile, runtime);
  return module.exports;
}

const createTesseract = await loadEngine();
const engine = await createTesseract({ print: () => {}, printErr: () => {} });
engine.FS.mkdir('/tessdata');
for (const language of ['eng', 'rus']) {
  const name = language + '.traineddata';
  engine.FS.writeFile('/tessdata/' + name, await runtimeFile(name));
}
const api = new engine.TessBaseAPI();
if (api.Init('/tessdata', 'eng+rus', 1, null) !== 0) throw new Error('Unable to initialize raster OCR');

function recognize(bytes) {
  engine.FS.writeFile('/input', bytes);
  try {
    if (api.SetImageFile(1, 0) !== 0 || api.Recognize(null) !== 0) {
      throw new Error('Unable to recognize raster text');
    }
    return readLines(api.GetTSVText());
  } finally {
    if (reuse) api.Clear();
    engine.FS.unlink('/input');
  }
}

function readLines(tsv) {
  const lines = new Map();
  if (strict && tsv.length > 512 * 1024) throw new Error('The OCR page exceeds the text limit');
  for (const row of tsv.split('\n')) {
    const [level, page, block, paragraph, line, , left, top, width, height, score, word] = row.split('\t');
    if (level !== '5' || !word?.trim()) continue;
    const key = [page, block, paragraph, line].join(':');
    const x = Number(left), y = Number(top), right = x + Number(width), bottom = y + Number(height);
    const confidence = Math.floor(Number(score));
    if (strict && (!score || ![x, y, right, bottom, confidence].every(Number.isSafeInteger)
      || x < 0 || y < 0 || right <= x || bottom <= y || confidence < 0 || confidence > 100)) {
      throw new Error('The OCR page has unverifiable word geometry or confidence');
    }
    const item = lines.get(key);
    if (item) {
      item.text += ' ' + word.trim();
      item.x = Math.min(item.x, x);
      item.y = Math.min(item.y, y);
      item.right = Math.max(item.right, right);
      item.bottom = Math.max(item.bottom, bottom);
      item.confidence = Math.min(item.confidence, confidence);
    } else if (lines.size < 256) {
      lines.set(key, { text: word.trim(), x, y, right, bottom, confidence });
    } else if (strict) {
      throw new Error('The OCR page exceeds the line limit');
    }
  }
  return [...lines.values()].map(({text, x, y, right, bottom, confidence}) =>
    ({ text, box: [x, y, right - x, bottom - y], ...(strict ? { confidence } : {}) }));
}

if (reuse) {
  parentPort.on('message', bytes => {
    try { parentPort.postMessage(recognize(bytes)); }
    catch { parentPort.postMessage(null); }
  });
} else {
  try { parentPort.postMessage(recognize(image)); }
  finally {
    api.End();
    engine.destroy(api);
  }
}
