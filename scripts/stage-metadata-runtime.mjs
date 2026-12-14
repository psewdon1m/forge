import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonical, fileDigest, metadataRuntimeName } from './release-format.mjs';
import { intelligenceCache, intelligenceDownload, intelligenceSources, stageIntelligenceRuntime, stageOpenVocabulary, vocabularySources } from './stage-intelligence-tools.mjs';
import { stageOfficeRuntime } from './stage-office-runtime.mjs';

const sources = {
  'python.zip': ['https://www.python.org/ftp/python/3.13.12/python-3.13.12-embed-amd64.zip', '76f238f606250c87c6beac75dccd35ee99070a13490555936abb6cb64ecce3d0'],
  'usd.whl': ['https://files.pythonhosted.org/packages/ca/54/83e0f3810f74c88a85a56dc9cf950bc7b74a342cea3d5c4e441b3a11b4bb/usd_core-26.8-cp313-none-win_amd64.whl', '8de2d62f148d11a33936634b9e43ded9c691ce565430218b606e8235bdb9cbf2'],
  'whisper.zip': ['https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.3/whisper-bin-x64.zip', 'd824b1e37599f882b396e73f1ee0bfd5d0529f700314c48311dcbd00b803321d'],
  'ggml-tiny.bin': ['https://huggingface.co/ggerganov/whisper.cpp/resolve/80da2d8bfee42b0e836fc3a9890373e5defc00a6/ggml-tiny.bin?download=true', 'be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21'],
  '7zip.msi': ['https://github.com/ip7z/7zip/releases/download/26.06/7z2606-x64.msi', '6dc822569e777d9a3ecd5ffcbc22b55600af87e6c5d9810a64e8566cf5a4af9f'],
  'onnx-nuget.zip': ['https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/1.23.2/microsoft.ml.onnxruntime.1.23.2.nupkg', '25fe172f7fcdf34f2b5b02c8b997f6b88abc282956849d4af4335af23d0c4e4a'],
  'whisper-license.txt': ['https://raw.githubusercontent.com/ggml-org/whisper.cpp/v1.8.3/LICENSE', 'e562a2ddfaf8280537795ac5ecd34e3012b6582a147ef69ba6a6a5c08c84757d'],
  'whisper-model-license.txt': ['https://raw.githubusercontent.com/openai/whisper/v20250625/LICENSE', 'b5d65a59060e68c4ff940e1eddfa6f94b2d68fdf58ed7f4dd57721c997e35e9d'],
  'c2pa-mit.txt': ['https://raw.githubusercontent.com/contentauth/c2patool/v0.29.0/LICENSE-MIT', '89375a50de90d2dcaa04406086da832ad452ebcaf6ab402ef3d51b8401a67c71'],
  'c2pa-apache.txt': ['https://raw.githubusercontent.com/contentauth/c2patool/v0.29.0/LICENSE-APACHE', '86bdd5dafab77451044b6fd6d2efab23e3410ce658eb097f04c04f4f54aed62f'],
  'trust-license.txt': ['https://raw.githubusercontent.com/c2pa-org/conformance-public/c68494b5954bcd19ec528d092377665ae9f62879/LICENSE', '9e5f1b3c610b9c2da5c313bf81d577a7d1acec686bdb0384edefa6df0f90cd94'],
  'yolox-license.txt': ['https://raw.githubusercontent.com/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/object_detection_yolox/LICENSE', '0ec3668d3274bcf29e8a29e9576d5a2cd96fc78d3c5bec4387355a796e5d9088'],
  'owlvit-card.txt': ['https://huggingface.co/Xenova/owlvit-base-patch32/raw/b75f4e52949639c3bb0b96546ea4149482f6e7ef/README.md', '902f8bc944a784357a194fdd3d9ee4eb0a5474102b220b9eca56f354aab5d465'],
  'owlvit-base-card.txt': ['https://huggingface.co/google/owlvit-base-patch32/raw/cbc355fb364588351c5d51c7f74465e8e7ec6f72/README.md', 'a16c707494da894773e85c1be976ae605a7b3a3ce92cf9ed277623dd25f236bf'],
  'ocr-eng.traineddata': ['https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/eng.traineddata', '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2'],
  'ocr-rus.traineddata': ['https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/rus.traineddata', 'e16e5e036cce1d9ec2b00063cf8b54472625b9e14d893a169e2b0dedeb4df225'],
  'ocr-data-license.txt': ['https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/LICENSE', 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'],
};
const ocrCore = ['https://registry.npmjs.org/tesseract.js-core/-/tesseract.js-core-7.0.0.tgz', 'sha512',
  'WnNH518NzmbSq9zgTPeoF8c+xmilS8rFIl1YKbk/ptuuc7p6cLNELNuPAzcmsYw450ca6bLa8j3t0VAtq435Vw=='];

const components = [
  ['application', 'c2patool', '0.29.0', 'MIT OR Apache-2.0', 'c2patool.zip'],
  ['data', 'C2PA Trust List', 'c68494b5954bcd19ec528d092377665ae9f62879', 'CC-BY-4.0', 'trust-anchors.pem'],
  ['machine-learning-model', 'YOLOX OpenCV Zoo', '2022nov', 'Apache-2.0', 'yolox.onnx'],
  ['machine-learning-model', 'OWL-ViT ONNX', 'b75f4e52949639c3bb0b96546ea4149482f6e7ef', 'Apache-2.0', 'owlvit.onnx'],
  ['library', 'ONNX Runtime Node', '1.23.2', 'MIT', 'ort-node.tgz'],
  ['library', 'ONNX Runtime Common', '1.23.2', 'MIT', 'ort-common.tgz'],
  ['library', 'Hugging Face Tokenizers', '0.2.0', 'Apache-2.0', 'tokenizers.tgz'],
  ['application', 'CPython', '3.13.12', 'PSF-2.0', 'python.zip'],
  ['library', 'OpenUSD Core', '26.8', 'LicenseRef-Pixar-OpenUSD', 'usd.whl'],
  ['application', 'whisper.cpp', '1.8.3', 'MIT', 'whisper.zip'],
  ['machine-learning-model', 'Whisper tiny multilingual', '80da2d8bfee42b0e836fc3a9890373e5defc00a6', 'MIT', 'ggml-tiny.bin'],
  ['application', '7-Zip', '26.06', 'LGPL-2.1-or-later', '7zip.msi'],
  ['library', 'Tesseract.js Core', '7.0.0', 'Apache-2.0', 'ocr-core.tgz'],
  ['machine-learning-model', 'Tesseract English language data', '4.1.0', 'Apache-2.0', 'ocr-eng.traineddata'],
  ['machine-learning-model', 'Tesseract Russian language data', '4.1.0', 'Apache-2.0', 'ocr-rus.traineddata'],
];

const materials = Object.fromEntries(Object.entries({
  ...intelligenceSources, ...vocabularySources, 'ocr-core.tgz': ocrCore,
  ...Object.fromEntries(Object.entries(sources).map(([name, [url, digest]]) => [name, [url, 'sha256', digest]])),
}).map(([name, [url, algorithm, digest]]) => [name, {
  url, algorithm, digest: algorithm === 'sha512' ? Buffer.from(digest, 'base64').toString('hex') : digest,
}]));

const writeRecord = (file, value) => writeFile(file, canonical(value), { flag: 'wx' });
function extract(source, target, members = []) {
  execFileSync('tar.exe', ['-xf', source, '-C', target, ...members], { windowsHide: true, timeout: 120_000, stdio: 'inherit' });
}

export async function assembleMetadataRuntime(output, version, commitSha, office, { legacyModels = true } = {}) {
  const moved = /^(?:python\.zip|usd\.whl|whisper(?:-|\.zip)|ggml-tiny\.bin|owlvit|tokenizers\.tgz)/;
  const selectedSources = Object.entries(sources).filter(([name]) => legacyModels || !moved.test(name));
  const selectedMaterials = Object.fromEntries(Object.entries(materials).filter(([name]) => legacyModels || !moved.test(name)));
  await mkdir(intelligenceCache, { recursive: true });
  const scratch = await mkdtemp(path.join(path.dirname(output), 'metadata-stage-'));
  try {
    await stageIntelligenceRuntime(output);
    if (legacyModels) await stageOpenVocabulary(output, true);
    const notices = path.join(output, 'notices');
    const python = path.join(output, 'openusd');
    const usd = path.join(python, 'Lib', 'site-packages');
    const whisper = path.join(output, 'whisper');
    const sevenZip = path.join(output, '7zip');
    const ocr = path.join(output, 'ocr');
    await Promise.all([notices, sevenZip, ocr, ...(legacyModels ? [usd, whisper] : [])].map(dir => mkdir(dir, { recursive: true })));
    await Promise.all(selectedSources.map(async ([name, [url, digest]]) => {
      const folder = name.endsWith('.txt') ? notices : name === 'ggml-tiny.bin' ? whisper : scratch;
      await writeFile(path.join(folder, name), await intelligenceDownload(name, [url, 'sha256', digest]), { flag: 'wx' });
    }));
    const ocrArchive = path.join(scratch, 'ocr-core.tgz');
    await writeFile(ocrArchive, await intelligenceDownload('ocr-core.tgz', ocrCore), { flag: 'wx' });
    extract(ocrArchive, scratch, ['package/tesseract-core-lstm.wasm.js', 'package/LICENSE']);
    await Promise.all([
      cp(path.join(scratch, 'package', 'tesseract-core-lstm.wasm.js'), path.join(ocr, 'tesseract.cjs')),
      cp(path.join(scratch, 'package', 'LICENSE'), path.join(notices, 'ocr-core-license.txt')),
      cp(path.join(scratch, 'ocr-eng.traineddata'), path.join(ocr, 'eng.traineddata')),
      cp(path.join(scratch, 'ocr-rus.traineddata'), path.join(ocr, 'rus.traineddata')),
    ]);
    if (legacyModels) {
      extract(path.join(scratch, 'python.zip'), python);
      await writeFile(path.join(python, 'python313._pth'), 'python313.zip\n.\nLib\\site-packages\nimport site\n');
      await cp(fileURLToPath(new URL('./windows/openusd-sitecustomize.py', import.meta.url)), path.join(python, 'sitecustomize.py'));
      extract(path.join(scratch, 'usd.whl'), usd);
      await cp(path.join(usd, 'usd_core-26.8.dist-info', 'licenses', 'LICENSE.txt'), path.join(notices, 'openusd-license.txt'));
      await cp(path.join(python, 'LICENSE.txt'), path.join(notices, 'python-license.txt'));
      const whisperFiles = ['whisper-cli.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu.dll'];
      extract(path.join(scratch, 'whisper.zip'), scratch, whisperFiles.map(name => 'Release/' + name));
      await Promise.all(whisperFiles.map(name => cp(path.join(scratch, 'Release', name), path.join(whisper, name))));
    }
    const msi = path.join(scratch, '7zip.msi');
    const extracted = path.join(scratch, '7zip-install');
    execFileSync('msiexec.exe', ['/a', msi, '/qn', 'TARGETDIR=' + extracted], { windowsHide: true, timeout: 120_000, stdio: 'inherit' });
    const installed = path.join(extracted, 'Files', '7-Zip');
    await Promise.all(['7z.exe', '7z.dll'].map(name => cp(path.join(installed, name), path.join(sevenZip, name))));
    await cp(path.join(installed, 'License.txt'), path.join(notices, '7zip-license.txt'));
    await mkdir(path.join(notices, 'onnxruntime'));
    extract(path.join(scratch, 'onnx-nuget.zip'), path.join(notices, 'onnxruntime'), ['LICENSE', 'ThirdPartyNotices.txt']);
    await writeFile(path.join(notices, 'Sources.txt'), [
      '7-Zip 26.06 corresponding source: https://github.com/ip7z/7zip/releases/download/26.06/7z2606-src.tar.xz',
      'ONNX Runtime source: https://github.com/microsoft/onnxruntime',
      ...(legacyModels ? [
        'OpenUSD source: https://github.com/PixarAnimationStudios/OpenUSD/tree/v26.08',
        'OWL-ViT is distributed under Apache-2.0. See the model cards and the Apache-2.0 text in this directory.',
        'Whisper model source: https://github.com/openai/whisper',
      ] : []),
      'Tesseract.js Core source: https://github.com/naptha/tesseract.js-core/tree/v7.0.0',
    ].join('\n') + '\n');
    const officeRuntime = office && await stageOfficeRuntime(office.source, output, office.signedBin, commitSha);
    const officeSource = `https://github.com/psewdon1m/forge/tree/${commitSha}/resources/privacy-office`;
    await writeRecord(path.join(output, 'metadata-sbom.cdx.json'), {
      bomFormat: 'CycloneDX', specVersion: '1.6', version: 1,
      metadata: { component: { type: 'application', name: 'Forge Metadata Runtime', version } },
      components: [...components.filter(([, , , , key]) => legacyModels || !moved.test(key)).map(([type, name, version, license, key]) => ({
        type, name, version, licenses: [{ expression: license }],
        hashes: [{ alg: selectedMaterials[key].algorithm === 'sha512' ? 'SHA-512' : 'SHA-256', content: selectedMaterials[key].digest }],
        externalReferences: [{ type: 'distribution', url: selectedMaterials[key].url }],
      })), ...(officeRuntime ? [{ type: 'container', name: 'Forge private Office renderer', version: '7.4.7',
        hashes: [{ alg: 'SHA-256', content: officeRuntime.sha256 }],
        externalReferences: [{ type: 'vcs', url: officeSource }],
        properties: [{ name: 'forge:container-package-inventory', value: '/etc/forge-office-packages' }],
      }] : [])],
    });
    const runtimeMaterials = officeRuntime ? { ...selectedMaterials,
      'office.tar.gz': { url: officeSource, algorithm: 'sha256', digest: officeRuntime.sha256 },
    } : selectedMaterials;
    await writeRecord(path.join(output, 'metadata-provenance.json'), {
      schemaVersion: 1, version, commitSha, materials: runtimeMaterials,
      builder: process.env.GITHUB_WORKFLOW_REF ?? 'local qualification',
      buildRun: process.env.GITHUB_RUN_ID ?? null,
    });
    return runtimeMaterials;
  } finally {
    if (path.dirname(scratch) === path.dirname(output)) await rm(scratch, { recursive: true, force: true });
  }
}

export async function packageMetadataRuntime(staging, delivery, version, commitSha, helper) {
  const officeSource = process.env.FORGE_PRIVACY_OFFICE_RUNTIME;
  if (!officeSource || !path.isAbsolute(officeSource)) throw new Error('Set FORGE_PRIVACY_OFFICE_RUNTIME to the qualified Office archive directory');
  const scratch = await mkdtemp(path.join(delivery, '.metadata-runtime-'));
  try {
    const source = path.join(scratch, 'component');
    const signedBin = path.join(staging, 'resources', 'bin');
    const runtimeMaterials = await assembleMetadataRuntime(source, version, commitSha, { source: officeSource, signedBin }, { legacyModels: false });
    const name = metadataRuntimeName(version);
    const archive = path.join(delivery, name);
    execFileSync(helper, ['pack-metadata-runtime', source, archive], { windowsHide: true, stdio: 'inherit', timeout: 180_000 });
    const bytes = (await stat(archive)).size;
    if (bytes > 512 * 1024 * 1024) throw new Error('The signed Metadata Runtime exceeds the installer download limit');
    const sha256 = await fileDigest(archive);
    const descriptor = canonical({ schemaVersion: 1, version, commitSha, bytes, sha256 });
    await writeFile(path.join(signedBin, 'metadata-runtime.json'), descriptor, { flag: 'wx' });
    await writeFile(path.join(delivery, 'forge-metadata-runtime.json'), descriptor, { flag: 'wx' });
    return { name, bytes, sha256, materials: runtimeMaterials };
  } finally {
    if (path.dirname(scratch) === delivery) await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [output, version, commitSha] = process.argv.slice(2);
  if (!output || !version || !commitSha) throw new Error('Use stage-metadata-runtime.mjs DIRECTORY VERSION COMMIT');
  await assembleMetadataRuntime(path.resolve(output), version, commitSha);
}
