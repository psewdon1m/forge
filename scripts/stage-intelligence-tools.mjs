import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const execute = promisify(execFile);
const tools = path.join(root, '.local', 'metadata-tools');
export const intelligenceCache = path.join(tools, 'file-intelligence');
export const intelligenceRuntime = path.join(tools, 'file-intelligence-runtime');
const modelRevision = '48b10fa505aeb51fbd127fc60a5c660040e823b7';
const trustRevision = 'c68494b5954bcd19ec528d092377665ae9f62879';
const modelFile = 'models/object_detection_yolox/object_detection_yolox_2022nov.onnx';
const c2paVersion = 'v0.29.0';
const ortVersion = '1.23.2';
const owlSource = 'https://huggingface.co/Xenova/owlvit-base-patch32/resolve/b75f4e52949639c3bb0b96546ea4149482f6e7ef/';
export const intelligenceSources = {
  'c2patool.zip': [
    'https://github.com/contentauth/c2patool/releases/download/' + c2paVersion + '/' + c2paVersion + '-x86_64-pc-windows-msvc.zip',
    'sha256', 'cc36c274a9a2cfc20f356d5d5c7f8b2c01e906e6550a45018d7fca0158cf5b8a',
  ],
  'yolox.onnx': [
    'https://media.githubusercontent.com/media/opencv/opencv_zoo/' + modelRevision + '/' + modelFile,
    'sha256', 'c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063',
  ],
  'trust-anchors.pem': [
    'https://raw.githubusercontent.com/c2pa-org/conformance-public/' + trustRevision + '/trust-list/C2PA-TRUST-LIST.pem',
    'sha256', '62673a9e68e30f953eda65b4171e980ee111e1f12385989b1230fdfe787bfae8',
  ],
  'ort-node.tgz': [
    'https://registry.npmjs.org/onnxruntime-node/-/onnxruntime-node-' + ortVersion + '.tgz',
    'sha512', 'OBTsG0W8ddBVOeVVVychpVBS87A9YV5sa2hJ6lc025T97Le+J4v++PwSC4XFs1C62SWyNdof0Mh4KvnZgtt4aw==',
  ],
  'ort-common.tgz': [
    'https://registry.npmjs.org/onnxruntime-common/-/onnxruntime-common-' + ortVersion + '.tgz',
    'sha512', '5LFsC9Dukzp2WV6kNHYLNzp8sT6V02IubLCbzw2Xd6X5GOlr65gAX6xiJwyi2URJol/s71gaQLC5F2C25AAR2w==',
  ],
};
export const vocabularySources = {
  'owlvit.onnx': [owlSource + 'onnx/model_quantized.onnx?download=true', 'sha256',
    '06af49bd5db977936bcddad2b45d0031072673517579d15b8cb42bf015a94156'],
  'owlvit-tokenizer.json': [owlSource + 'tokenizer.json', 'sha256',
    '50b24e94079fb11cb1503f65fef0ed08044186a1cd118c79683991554d9a5b23'],
  'owlvit-tokenizer-config.json': [owlSource + 'tokenizer_config.json', 'sha256',
    '2c49c1bc8de9f6f5189fb3e6cbadfe656431174a83064be3aac4f6e0f131f7d0'],
  'tokenizers.tgz': ['https://registry.npmjs.org/@huggingface/tokenizers/-/tokenizers-0.2.0.tgz', 'sha512',
    'LidMHe1FpcSYH4vcSjXooda34pC0M8m1gmDOv7SQi6Iv+ib1zX7J3sHBCC9/3FPCkn2k1b55FneVqMRxrr99pg=='],
};

export async function intelligenceDownload(name, source = intelligenceSources[name] ?? vocabularySources[name]) {
  const [url, algorithm, reference] = source;
  const cache = path.join(intelligenceCache, name);
  const checked = bytes => {
    const sum = createHash(algorithm).update(bytes).digest(algorithm === 'sha512' ? 'base64' : 'hex');
    if (sum !== reference) throw new Error(name + ' checksum mismatch.');
    return bytes;
  };
  try {
    return checked(await readFile(cache));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await mkdir(intelligenceCache, { recursive: true });
  const scratch = await mkdtemp(path.join(intelligenceCache, '.download-'));
  try {
    console.error('Downloading pinned metadata dependency ' + name);
    const file = path.join(scratch, name);
    const curl = process.platform === 'win32' ? 'curl.exe' : 'curl';
    try {
      await execute(curl, ['-q', '--silent', '--show-error', '--fail', '--location',
        '--proto', '=https', '--proto-redir', '=https', '--connect-timeout', '18',
        '--max-time', '200', '--retry', '2', '--retry-all-errors', '--retry-delay', '2',
        '--output', file, url], { windowsHide: true, timeout: 620_000 });
    } catch (error) {
      throw new Error('Download failed for pinned metadata dependency ' + name, { cause: error });
    }
    const bytes = checked(await readFile(file));
    await rename(file, cache);
    return bytes;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function extract(archive, folder, members) {
  execFileSync('tar.exe', ['-xf', archive, '-C', folder, ...members], { windowsHide: true, stdio: 'inherit' });
}

export async function stageIntelligenceRuntime(destination = intelligenceRuntime) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('This command stages Windows x64 Intelligence tools.');
  await mkdir(tools, { recursive: true });
  if (destination === intelligenceRuntime && await stat(path.join(destination, 'c2patool.exe')).then(info => info.isFile(), () => false)) return destination;
  const scratch = await mkdtemp(path.join(tools, '.intelligence-'));
  try {
    const development = destination === intelligenceRuntime;
    const output = development ? path.join(scratch, 'runtime') : destination;
    await mkdir(output);
    await Promise.all(Object.keys(intelligenceSources).map(async name => {
      const destination = name.endsWith('.onnx') || name.endsWith('.pem') ? output : scratch;
      await writeFile(path.join(destination, name), await intelligenceDownload(name), { flag: 'wx' });
    }));
    extract(path.join(scratch, 'c2patool.zip'), scratch, ['c2patool/c2patool.exe']);
    await rename(path.join(scratch, 'c2patool', 'c2patool.exe'), path.join(output, 'c2patool.exe'));
    const windows = 'package/bin/napi-v6/win32/x64/';
    for (const [archive, name, files] of [
      ['ort-node.tgz', 'onnxruntime-node', ['package/package.json', 'package/dist',
        windows + 'onnxruntime_binding.node', windows + 'onnxruntime.dll', windows + 'DirectML.dll',
        windows + 'dxcompiler.dll', windows + 'dxil.dll']],
      ['ort-common.tgz', 'onnxruntime-common', ['package/package.json', 'package/dist']],
    ]) {
      const folder = path.join(scratch, name);
      await mkdir(folder);
      extract(path.join(scratch, archive), folder, files);
      const destination = path.join(output, 'node_modules', name);
      await mkdir(path.dirname(destination), { recursive: true });
      await cp(path.join(folder, 'package'), destination, { recursive: true });
    }
    await writeFile(path.join(output, 'runtime.json'), JSON.stringify({ c2paVersion, ortVersion, modelRevision, trustRevision }, null, 2));
    if (development) await rename(output, destination);
    return destination;
  } finally {
    if (path.dirname(scratch) === tools) await rm(scratch, { recursive: true, force: true });
  }
}

export async function stageOpenVocabulary(runtime, portable = false) {
  const destination = path.join(runtime, 'open-vocabulary');
  if (await stat(path.join(destination, 'owlvit.onnx')).then(info => info.isFile(), () => false)) return destination;
  const scratch = await mkdtemp(path.join(tools, '.open-vocabulary-'));
  try {
    const output = portable ? destination : path.join(scratch, 'runtime');
    await mkdir(output);
    for (const [name, file] of [
      ['owlvit.onnx', 'owlvit.onnx'], ['owlvit-tokenizer.json', 'tokenizer.json'],
      ['owlvit-tokenizer-config.json', 'tokenizer_config.json'],
    ]) await writeFile(path.join(output, file), await intelligenceDownload(name), { flag: 'wx' });
    const archive = path.join(scratch, 'tokenizers.tgz');
    await writeFile(archive, await intelligenceDownload('tokenizers.tgz'), { flag: 'wx' });
    extract(archive, scratch, ['package/package.json', 'package/dist', 'package/LICENSE']);
    const scope = portable ? output : path.join(output, 'node_modules', '@huggingface');
    if (!portable) await mkdir(scope, { recursive: true });
    await rename(path.join(scratch, 'package'), path.join(scope, 'tokenizers'));
    if (!portable) await rename(output, destination);
    return destination;
  } finally {
    if (path.dirname(scratch) === tools) await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const runtime = await stageIntelligenceRuntime();
  if (!process.argv.includes('--core-only')) await stageOpenVocabulary(runtime);
  console.log(runtime);
}
