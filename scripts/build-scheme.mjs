import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { schemeProtocol } from '../packages/scheme-editor/model.ts';
import { commitFormat, schemeVersion } from './release-format.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(root, 'packages/scheme-editor');
const output = path.resolve(process.argv[2] ?? '.local/scheme');
const { version } = JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8'));
const [releaseTag, sourceRevision] = process.argv.slice(3);
if (Boolean(releaseTag) !== Boolean(sourceRevision) || (releaseTag && !commitFormat.test(sourceRevision))) {
  throw new Error('A release requires its exact tag and commit');
}
if (releaseTag?.startsWith('scheme-v') &&
    (!schemeVersion.test(version) || version === '0.0.0' || releaseTag !== 'scheme-v' + version)) {
  throw new Error('The Scheme release tag must match the module version');
}
const [result] = [await build({
  root,
  configFile: false,
  plugins: [{
    name: 'scheme-browser-host-boundary',
    enforce: 'pre',
    resolveId(source) {
      const name = source.split('/').at(-1);
      if (name === 'file-viewer' || name === 'canvas-file-preview') return '\0scheme-host:' + name;
    },
    load(id) {
      if (id === '\0scheme-host:file-viewer') return 'export const FileViewer = () => null';
      if (id === '\0scheme-host:canvas-file-preview') return 'export const CanvasFilePreview = () => null';
    },
  }],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    target: 'es2022', write: false,
    lib: { entry: path.join(source, 'browser.tsx'), name: 'ForgeScheme', formats: ['iife'] },
  },
})].flat();
const script = result.output.find(item => item.type === 'chunk')?.code;
const style = result.output.find(item => item.type === 'asset' && item.fileName.endsWith('.css'))?.source;
if (!script || typeof style !== 'string' || /<\/script/i.test(script) || /<\/style/i.test(style)) {
  throw new Error('Scheme must build a self-contained script and stylesheet safe for an HTML frame');
}
const asset = 'forge-scheme-web.json.gz';
const bytes = gzipSync(JSON.stringify({ script, style }), { level: 9 });
const manifest = {
  format: 'forge-scheme-web-v1',
  version,
  protocol: schemeProtocol,
  documentSchemas: [1],
  releaseTag: releaseTag ?? null,
  sourceRevision: sourceRevision ?? null,
  artifact: { name: asset, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
};
await mkdir(output, { recursive: true });
await writeFile(path.join(output, asset), bytes);
await writeFile(path.join(output, 'forge-scheme-web.json'), JSON.stringify(manifest, null, 2) + '\n');
