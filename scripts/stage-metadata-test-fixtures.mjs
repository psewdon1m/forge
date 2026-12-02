import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { intelligenceDownload } from './stage-intelligence-tools.mjs';

const media = {
  'astronaut.png': ['https://raw.githubusercontent.com/scikit-image/scikit-image/v0.23.2/skimage/data/astronaut.png',
    'sha256', '88431cd9653ccd539741b555fb0a46b61558b301d4110412b5bc28b5e3ea6cb5'],
  'jfk.wav': ['https://raw.githubusercontent.com/ggml-org/whisper.cpp/v1.8.3/samples/jfk.wav',
    'sha256', '59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e'],
};

export async function stageMetadataTestFixtures(destination) {
  if (await stat(path.join(destination, 'c2patool', 'sample', 'C.jpg')).then(info => info.isFile(), () => false)) return destination;
  await mkdir(path.dirname(destination), { recursive: true });
  const scratch = await mkdtemp(path.join(path.dirname(destination), 'metadata-test-'));
  try {
    await Promise.all(Object.entries(media).map(async ([name, source]) =>
      writeFile(path.join(scratch, name), await intelligenceDownload(name, source), { flag: 'wx' })));
    const archive = path.join(scratch, 'c2pa.zip');
    await writeFile(archive, await intelligenceDownload('c2patool.zip'), { flag: 'wx' });
    execFileSync('tar.exe', ['-xf', archive, '-C', scratch, ...['C.jpg','image.jpg','trust_anchors.pem']
      .map(name => 'c2patool/sample/' + name)], { windowsHide: true, timeout: 90_000 });
    await rm(archive);
    await rename(scratch, destination);
    return destination;
  } finally {
    if (path.dirname(scratch) === path.dirname(destination)) await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (!process.argv[2]) throw new Error('Use stage-metadata-test-fixtures.mjs DIRECTORY');
  console.log(await stageMetadataTestFixtures(path.resolve(process.argv[2])));
}
