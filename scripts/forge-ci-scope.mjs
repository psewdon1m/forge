import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { commitFormat } from './release-format.mjs';

const { BASE, GITHUB_EVENT_NAME, GITHUB_OUTPUT, KERNEL_COMPAT_REVISION, RUN_SCHEME, SCOPED_CI } = process.env;
let schemeOnly = false;
let schemeDeliveryChanged = false;
const schemeDeliveryFiles = new Set([
  '.gitattributes', 'ui/src/scope-gpu.wgsl',
  '.github/workflows/scheme-ci.yml', '.github/workflows/scheme-release.yml',
  'scripts/build-scheme.mjs', 'scripts/scheme-qualification.mjs', 'scripts/verify-desktop-scheme-pin.mjs',
]);
if (['pull_request', 'push'].includes(GITHUB_EVENT_NAME) && commitFormat.test(BASE ?? '') && !/^0+$/.test(BASE)) {
  try {
    const files = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', BASE, 'HEAD', '--'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
    schemeOnly = files.length > 0 && files.every(file =>
      file.startsWith('packages/scheme-editor/') || file === 'tests/scheme-desktop.mjs');
    schemeDeliveryChanged = files.some(file => schemeDeliveryFiles.has(file));
  } catch {
    // Unavailable comparison evidence requires full Forge verification.
  }
}
const hasCompatibleKernel = commitFormat.test(KERNEL_COMPAT_REVISION ?? '');
const runScheme = hasCompatibleKernel && (schemeOnly || schemeDeliveryChanged);
appendFileSync(GITHUB_OUTPUT, `scheme=${runScheme || RUN_SCHEME === 'true'}\nscoped=${hasCompatibleKernel && schemeOnly && SCOPED_CI === 'true'}\n`);
