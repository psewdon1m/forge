import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as buildRenderer } from 'vite';
import { writeCargoNotices } from './cargo-notices.mjs';
import { stageReleaseMetadata } from './stage-metadata-tools.mjs';
import { packageMetadataRuntime } from './stage-metadata-runtime.mjs';
import { stageXray } from './stage-xray.mjs';
import { buildForgeMcp } from './build-forge-mcp.mjs';
import { componentCatalog, packageBuiltInComponents } from '../apps/desktop/pipeline-components.mjs';
import { embeddedPython, imageWheels } from '../apps/desktop/component-sources.mjs';
import { xrayRelease, xraySource } from '../apps/desktop/xray-release.mjs';
import { bootstrapName, candidateDeliveryFiles, canonical, commitFormat, fileDigest, packageName, schemeRequired, stableVersion, verifySchemeManifest } from './release-format.mjs';
import { verifyDesktopSchemePin } from './verify-desktop-scheme-pin.mjs';
import { applyWindowsMetadata, electronRuntimeFiles } from './windows-metadata.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const [commitSha, outputArg, toolchain] = process.argv.slice(2);
if (!commitFormat.test(commitSha ?? '') || !outputArg ||
    (toolchain !== undefined && toolchain !== '--docker') || process.argv.length > 5) {
  throw new Error('Usage: node scripts/package-release.mjs COMMIT_SHA NEW_OUTPUT_DIRECTORY [--docker]');
}
const output = path.resolve(outputArg);
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const pkg = await readJson(path.join(root, 'package.json'));
const lock = await readJson(path.join(root, 'package-lock.json'));
// PDF.js uses browser canvas in the renderer. Its optional Node canvas bindings are absent from dist.
const runtimeNpmPackages = Object.entries(lock.packages).filter(([entry, item]) =>
  entry && !item.dev && item.version && !(item.optional && entry.startsWith('node_modules/@napi-rs/canvas')));
const npmLicenseFallbacks = new Map([
  ['node_modules/@nodable/entities@3.1.0', ['nodable-entities-3.1.0-MIT.txt', '750cb3fb6362804957ef52caaf9b5c824015be44d494637330d7cd8834d31d40']],
  ['node_modules/react-remove-scroll-bar@2.3.8', ['react-remove-scroll-bar-2.3.8-MIT.txt', 'a79aae0c0f21990d9d963bb3c5a79cdcea9a46f8523ba55c58d7fe776b6ebc84']],
]);
const version = pkg.version;
const electronVersion = pkg.devDependencies.electron;
const anchor = process.env.FORGE_RELEASE_PUBLIC_KEY_HEX;
if (!/^[a-f0-9]{64}$/.test(anchor ?? '')) throw new Error('Package build requires its embedded public key');
if (!stableVersion.test(version) || !stableVersion.test(electronVersion) || lock.version !== version ||
    lock.packages['node_modules/electron'].version !== electronVersion) throw new Error('Package versions must match lockfiles');

const binaries = path.join(root, '.local', 'bin');
const helper = path.join(binaries, 'forge-update-helper.exe');
const runtime = path.join(root, 'node_modules/electron/dist');
const rustMetadata = await readJson(path.join(root, '.local', 'release-rust-metadata.json'));
const members = new Set(rustMetadata.workspace_members);
if (rustMetadata.packages.filter(item => members.has(item.id) && item.version === version).length !== 2) {
  throw new Error('Rust workspace versions do not match the package');
}
if ((await readFile(path.join(runtime, 'version'), 'utf8')).trim() !== electronVersion) throw new Error('Installed Electron runtime does not match the lock');

await mkdir(output);
const staging = await mkdtemp(path.join(output, '.forge-package-'));
const app = path.join(staging, 'resources', 'app');
const bundle = packageName(version);
const bootstrap = bootstrapName(version);
async function writeJson(file, value) {
  await writeFile(file, canonical(value), { flag: 'wx' });
}

async function bundlePdfLib() {
  const entry = 'node_modules/pdf-lib';
  const source = path.join(root, entry);
  const destination = path.join(app, entry);
  const { name, version } = await readJson(path.join(source, 'package.json'));
  if (name !== 'pdf-lib' || version !== lock.packages[entry].version) {
    throw new Error('The desktop PDF library does not match the lockfile');
  }
  // The upstream CommonJS-compatible bundle includes the dependencies with scoped npm paths.
  const main = 'dist/pdf-lib.min.js';
  await mkdir(path.join(destination, 'dist'), { recursive: true });
  await cp(path.join(source, main), path.join(destination, main), { errorOnExist: true, force: false });
  await writeJson(path.join(destination, 'package.json'), { name, version, main, type: 'commonjs' });
}

async function bundleDomainParser() {
  const entry = 'node_modules/tldts';
  const source = path.join(root, entry);
  const destination = path.join(app, entry);
  const { name, version } = await readJson(path.join(source, 'package.json'));
  if (name !== 'tldts' || version !== lock.packages[entry].version) throw new Error('Domain parser version mismatch');
  const main = 'dist/index.cjs.min.js';
  await mkdir(path.join(destination, 'dist'), { recursive: true });
  await cp(path.join(source, main), path.join(destination, main), { errorOnExist: true, force: false });
  await writeJson(path.join(destination, 'package.json'), { name, version, main, type: 'commonjs' });
}

async function copyNpmNotices() {
  for (const [entry, item] of runtimeNpmPackages) {
    const installedPackage = path.join(root, entry);
    const files = (await readdir(installedPackage, { withFileTypes: true })).filter(file => file.isFile());
    const licenses = files.filter(file => /^(?:licen[cs]e|copying|ofl)(?:$|[._-])/i.test(file.name));
    const notices = files.filter(file => /^notice(?:$|[._-])/i.test(file.name));
    // The native archive format does not permit @ in Windows path components.
    const archiveParts = entry.split('/').slice(1).map(part => part.replace(/^@/, 'scope-'));
    const destination = path.join(staging, 'notices', 'npm', ...archiveParts);
    await mkdir(destination, { recursive: true });
    if (licenses.length === 0) {
      const fallback = npmLicenseFallbacks.get(entry + '@' + item.version);
      if (!fallback) throw new Error('No distributable license file found in ' + entry);
      const source = path.join(root, 'docs', 'licenses', 'npm', fallback[0]);
      if (await fileDigest(source) !== fallback[1]) throw new Error('Pinned upstream license differs for ' + entry);
      await cp(source, path.join(destination, 'LICENSE'), { errorOnExist: true, force: false });
    }
    for (const file of [...licenses, ...notices]) {
      await cp(path.join(installedPackage, file.name), path.join(destination, file.name), { errorOnExist: true, force: false });
    }
    if (entry === 'node_modules/@docx-editor.dev/core' || entry === 'node_modules/@docx-editor.dev/react') {
      await cp(path.join(installedPackage, 'THIRD_PARTY_NOTICES.md'), path.join(destination, 'THIRD_PARTY_NOTICES.md'));
      await cp(path.join(installedPackage, 'licenses'), path.join(destination, 'licenses'), { recursive: true });
    }
    if (entry === 'node_modules/pdfjs-dist') {
      for (const [directory, names] of Object.entries({
        cmaps: ['LICENSE'],
        standard_fonts: ['LICENSE_FOXIT', 'LICENSE_LIBERATION'],
        wasm: ['LICENSE_JBIG2', 'LICENSE_PDFJS_JBIG2', 'LICENSE_OPENJPEG', 'LICENSE_PDFJS_OPENJPEG'],
      })) {
        await mkdir(path.join(destination, directory));
        for (const name of names) await cp(path.join(installedPackage, directory, name), path.join(destination, directory, name));
      }
    }
  }
}

function components(cargoNotices, metadataTools) {
  const result = new Map();
  const track = item => result.set(item['bom-ref'], item);
  for (const [entry, item] of runtimeNpmPackages) {
    const name = entry.split('node_modules/').at(-1);
    const purl = 'pkg:npm/' + (name.startsWith('@') ? '%40' + name.slice(1) : name) + '@' + item.version;
    track({ type: 'library', 'bom-ref': purl, name, version: item.version, purl });
  }
  const resolved = new Set(rustMetadata.resolve.nodes.map(node => node.id));
  for (const crate of rustMetadata.packages) {
    if (!resolved.has(crate.id)) continue;
    const purl = 'pkg:cargo/' + crate.name + '@' + crate.version;
    // quircs 0.10.3 declares MIT in Cargo.toml, but its shipped LICENSE is ISC.
    const license = crate.name === 'quircs' && crate.version === '0.10.3' ? 'ISC' : crate.license;
    track({ type: members.has(crate.id) ? 'application' : 'library', 'bom-ref': purl, name: crate.name,
      version: crate.version, purl, ...(license ? { licenses: [{ expression: license }] } : {}),
      ...(cargoNotices.has(crate.id) ? { properties: [{ name: 'forge:bundled-notices', value: cargoNotices.get(crate.id) }] } : {}),
    });
  }
  const purl = 'pkg:npm/electron@' + electronVersion;
  track({ type: 'framework', 'bom-ref': purl, name: 'Electron', version: electronVersion, purl,
    licenses: [{ license: { id: 'MIT' } }], properties: [{ name: 'forge:bundled-notices', value: 'LICENSES.chromium.html' }],
  });
  const xrayPurl = 'pkg:generic/xray-core@' + xrayRelease.version;
  track({ type: 'application', 'bom-ref': xrayPurl, name: 'Xray-core', version: xrayRelease.version, purl: xrayPurl,
    licenses: [{ license: { id: 'MPL-2.0' } }],
    hashes: [{ alg: 'SHA-256', content: xrayRelease.executableSha256 }],
    externalReferences: [{ type: 'vcs', url: xraySource }],
    properties: [{ name: 'forge:bundled-notices', value: 'notices/xray' }],
  });
  for (const tool of metadataTools) {
    for (const binary of tool.binaries) {
      const name = binary.name.replace(/\.exe$/, '');
      const purl = 'pkg:generic/' + name + '@' + tool.version;
      track({ type: 'application', 'bom-ref': purl, name, version: tool.version, purl,
        licenses: [{ expression: tool.license }], hashes: [{ alg: 'SHA-256', content: binary.sha256 }],
        externalReferences: [{ type: 'vcs', url: tool.source }, { type: 'distribution', url: tool.url }],
        properties: [{ name: 'forge:bundled-notices', value: tool.notices }],
      });
    }
  }
  return [...result.keys()].sort().map(key => result.get(key));
}

try {
  await mkdir(path.join(staging, 'resources', 'bin'), { recursive: true });
  await mkdir(app);
  await buildRenderer({ root, build: { outDir: path.join(app, 'dist') } });
  const xray = await stageXray();
  const mcpPackages = await buildForgeMcp(path.join(staging, 'resources', 'bin', 'forge-mcp.mjs'));
  for (const entry of mcpPackages) {
    if (!lock.packages[entry]?.version) throw new Error('Missing MCP dependency in lockfile: ' + entry);
    if (lock.packages[entry].dev) runtimeNpmPackages.push([entry, lock.packages[entry]]);
  }
  const metadataTools = await stageReleaseMetadata(staging);
  const componentCache = path.join(root, '.local', 'component-downloads');
  await packageBuiltInComponents(path.join(staging, 'resources', 'bin'), componentCache);
  const metadataRuntime = process.env.FORGE_DELIVERY_OUTPUT
    ? await packageMetadataRuntime(staging, output, version, commitSha, helper) : undefined;
  const xrayNotices = path.join(staging, 'notices', 'xray');
  const xrayRuntime = path.join(staging, 'resources', 'bin', 'xray');
  await Promise.all([mkdir(xrayNotices, { recursive: true }), mkdir(xrayRuntime)]);
  await Promise.all([
    cp(path.join(xray, 'xray.exe'), path.join(xrayRuntime, 'xray.exe')),
    cp(path.join(xray, 'LICENSE'), path.join(xrayNotices, 'LICENSE')),
    writeFile(path.join(xrayNotices, 'SOURCE.txt'), 'Xray-core ' + xrayRelease.version + '\nSource code: ' + xraySource + '\n', { flag: 'wx' }),
  ]);
  const cargoNotices = await writeCargoNotices(rustMetadata, staging, { docker: toolchain === '--docker' });
  await copyNpmNotices();
  for (const relative of electronRuntimeFiles) {
    await cp(path.join(runtime, relative), path.join(staging, relative), { recursive: relative === 'locales', errorOnExist: true, force: false });
  }
  await Promise.all([
    cp(path.join(runtime, 'electron.exe'), path.join(staging, 'Forge.exe')),
    cp(path.join(runtime, 'electron_wer.dll'), path.join(staging, 'Forge_wer.dll')),
    cp(path.join(binaries, 'forge-core.exe'), path.join(staging, 'resources', 'bin', 'forge-core.exe')),
    cp(helper, path.join(staging, 'forge-update-helper.exe')),
    cp(path.join(root, 'docs', 'licenses', 'git'), path.join(staging, 'notices', 'git'), { recursive: true }),
    bundlePdfLib(),
    bundleDomainParser(),
    cp(path.join(root, 'apps'), path.join(app, 'apps'), { recursive: true, filter: file => {
      const relative = path.relative(path.join(root, 'apps'), file);
      return relative === '' || relative === 'desktop' || ['ai-perception.py', 'alembic-preview.py', 'pipeline-component-worker.py', 'pipeline-base-requirements.txt', 'pipeline-sam3-requirements.txt']
          .some(file => relative === path.join('desktop', file))
        || (relative.startsWith('desktop' + path.sep) && /\.(?:mjs|cjs|png|ico)$/.test(relative));
    } }),
    cp(path.join(root, 'node_modules', 'occt-import-js'), path.join(app, 'node_modules', 'occt-import-js'), {
      recursive: true, filter: file => {
        const relative = path.relative(path.join(root, 'node_modules', 'occt-import-js'), file).split(path.sep).join('/');
        return ['', 'package.json', 'LICENSE.md', 'dist', 'dist/occt-import-js.js', 'dist/occt-import-js.wasm',
          'dist/license.occt-import-js.txt', 'dist/license.occt.txt'].includes(relative);
      },
    }),
  ]);
  await mkdir(path.join(app, 'scripts'), { recursive: true });
  await cp(path.join(root, 'scripts', 'setup-ai.ps1'), path.join(app, 'scripts', 'setup-ai.ps1'));
  await cp(path.join(root, 'scripts', 'forge-notebook.ipynb'), path.join(app, 'scripts', 'forge-notebook.ipynb'));
  await cp(path.join(root, 'scripts', 'ai-mind'), path.join(app, 'scripts', 'ai-mind'), { recursive: true });
  await cp(path.join(root, 'scripts', 'windows', 'openusd-sitecustomize.py'), path.join(app, 'apps', 'desktop', 'openusd-sitecustomize.py'));
  await writeJson(path.join(app, 'package.json'), {
    name: 'forge-desktop', productName: 'Forge', version, type: 'module', main: 'apps/desktop/main.mjs', private: true,
  });
  await writeJson(path.join(staging, 'forge-package.json'), { product: 'forge', platform: 'windows-x64', version, commitSha, electronVersion });
  await cp(path.join(binaries, 'forge-launcher.exe'), path.join(output, bootstrap));
  await applyWindowsMetadata(version, {
    desktop: path.join(staging, 'Forge.exe'),
    core: path.join(staging, 'resources', 'bin', 'forge-core.exe'),
    updater: path.join(staging, 'forge-update-helper.exe'),
    launcher: path.join(output, bootstrap),
  });
  execFileSync(helper, ['pack', staging, path.join(output, bundle)], { windowsHide: true, stdio: 'inherit' });
  const releaseNotes = await readFile(path.join(root, 'docs', 'releases', version + '.md'), 'utf8');
  await writeFile(path.join(output, 'release-notes.md'), releaseNotes.replaceAll('\r\n', '\n'), { flag: 'wx' });
  await writeJson(path.join(output, 'forge-sbom.cdx.json'), {
    bomFormat: 'CycloneDX', specVersion: '1.6', version: 1,
    metadata: { component: { type: 'application', name: 'Forge', version } },
    components: [...components(cargoNotices, metadataTools), ...componentCatalog().filter(item => item.builtIn).map(item => ({
      type: 'machine-learning-model', name: item.title, version: item.version,
      hashes: [{ alg: 'SHA-256', content: item.files[0].sha256 }],
      externalReferences: [{ type: 'distribution', url: item.files[0].url }],
    })), ...[embeddedPython, ...imageWheels].map(item => ({
      type: 'library', name: item.name, hashes: [{ alg: 'SHA-256', content: item.sha256 }],
      externalReferences: [{ type: 'distribution', url: item.url }],
    })), ...(metadataRuntime ? [{
      type: 'application', name: 'Forge Metadata Runtime', version, hashes: [{ alg: 'SHA-256', content: metadataRuntime.sha256 }],
      properties: [{ name: 'forge:metadata-runtime-sbom', value: metadataRuntime.name + '#metadata-sbom.cdx.json' }],
    }] : [])],
  });
  let scheme;
  if (schemeRequired(version)) {
    execFileSync(process.execPath, [path.join(root, 'scripts/build-scheme.mjs'), output, 'forge-v' + version, commitSha], { stdio: 'inherit' });
    const manifest = JSON.parse(await verifySchemeManifest(output, 'forge-v' + version, commitSha));
    scheme = { version: manifest.version, sourceRevision: manifest.sourceRevision, browserSha256: manifest.artifact.sha256 };
    if (process.env.FORGE_VERIFY_SCHEME_PIN === '1') scheme.pin = await verifyDesktopSchemePin(output, anchor);
  }
  const files = candidateDeliveryFiles(version, Boolean(metadataRuntime)).slice(0, -1);
  const subjects = await Promise.all(files.map(async name => ({ name, digest: { sha256: await fileDigest(path.join(output, name)) } })));
  await writeJson(path.join(output, 'forge-build-provenance.json'), {
    _type: 'https://in-toto.io/Statement/v1',
    subject: subjects,
    predicateType: 'https://github.com/psewdon1m/forge/provenance/build/v1',
    predicate: {
      source: { repository: 'https://github.com/psewdon1m/forge', commitSha },
      ...(scheme ? { scheme } : {}),
      releasePublicKeySha256: createHash('sha256').update(Buffer.from(anchor, 'hex')).digest('hex'),
      builder: { workflow: process.env.GITHUB_WORKFLOW_REF ?? 'local qualification', run: process.env.GITHUB_RUN_ID ?? null },
      materials: [
        ...await Promise.all(['Cargo.lock', 'package-lock.json'].map(async name => ({
          name, sha256: await fileDigest(path.join(root, name)),
        }))),
        ...metadataTools.map(tool => ({ name: tool.url, sha256: tool.archiveSha256 })),
        ...[embeddedPython, ...imageWheels, ...componentCatalog().filter(item => item.builtIn).flatMap(item => item.files)]
          .map(source => ({ name: source.url, sha256: source.sha256 })),
        ...Object.values(metadataRuntime?.materials ?? {}).map(tool => ({ name: tool.url, [tool.algorithm]: tool.digest })),
      ],
      runtime: { platform: 'windows-x64', electronVersion, node: process.versions.node, xrayVersion: xrayRelease.version },
    },
  });
  subjects.push({ name: 'forge-build-provenance.json', digest: { sha256: await fileDigest(path.join(output, 'forge-build-provenance.json')) } });
  await writeFile(path.join(output, 'SHA256SUMS'), subjects.map(item => item.digest.sha256 + '  ' + item.name + '\n').join(''), { flag: 'wx' });
  console.log(path.join(output, bundle));
} finally {
  if (path.dirname(staging) === output) await rm(staging, { recursive: true, force: true });
}
