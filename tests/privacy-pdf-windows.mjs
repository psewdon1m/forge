import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { encodePrivacyPdf } from '../apps/desktop/privacy-pdf.mjs';

const root = path.resolve(import.meta.dirname, '..');
const core = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const digest = value => createHash('sha256').update(value).digest('hex');

function page(width, height, color) {
  const pixels = Buffer.alloc(width * height * 3, Buffer.from(color));
  return { width, height, widthMpt: width * 1000, heightMpt: height * 1000, pixels };
}
const pages = [page(16, 12, [219, 11, 28]), page(11, 9, [15, 31, 243])];
// The top-left region tests both pixel order and vertical orientation.
for (let y = 0; y < 4; y++) pages[0].pixels.fill(Buffer.from([3, 239, 7]), y * 48, y * 48 + 15);
const plan = pages.map(({ pixels, ...geometry }) => ({ ...geometry, pixelSha256: digest(pixels) }));
const pdf = encodePrivacyPdf(pages);

function verify(bytes, expected = plan) {
  const body = Buffer.from(JSON.stringify(expected));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  const process = spawnSync(core, ['--verify-privacy-pdf'], {
    input: Buffer.concat([header, body, bytes]), encoding: 'utf8', windowsHide: true, timeout: 15_000,
  });
  if (process.error) throw process.error;
  return process;
}
function rejected(bytes, expected, code) {
  const result = verify(bytes, expected);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, new RegExp(code, 'u'));
  assert.equal(result.stdout, '');
}
function replace(find, value) {
  const at = pdf.indexOf(find);
  assert(at >= 0, find);
  return Buffer.concat([pdf.subarray(0, at), Buffer.from(value), pdf.subarray(at + find.length)]);
}

const passing = verify(pdf);
assert.equal(passing.status, 0, passing.stderr);
assert.deepEqual(JSON.parse(passing.stdout), {
  profile: 'forge.privacy.rgb8-image-pdf.v1', bytes: pdf.length, sha256: digest(pdf), pages: plan,
});
assert.throws(() => encodePrivacyPdf([{ ...pages[0], source: 'PRIVATE_SOURCE_NAME' }]), /INVALID_RGB_PAGE/u);

const fractional = { ...pages[0], widthMpt: 17_005, heightMpt: 9_250 };
const fractionalPdf = encodePrivacyPdf([fractional]);
const fractionalPlan = [{ ...plan[0], widthMpt: fractional.widthMpt, heightMpt: fractional.heightMpt }];
assert.equal(verify(fractionalPdf, fractionalPlan).status, 0);
const independentlyParsed = await PDFDocument.load(fractionalPdf, { updateMetadata: false });
assert.deepEqual(independentlyParsed.getPage(0).getSize(), { width: 17.005, height: 9.25 });
assert.equal(independentlyParsed.getAuthor(), undefined);
assert.equal(independentlyParsed.getProducer(), undefined);

const pixelSubstitution = Buffer.from(pdf);
pixelSubstitution[pdf.indexOf(pages[0].pixels) + 9] ^= 1;
const mutations = [
  ['pixels', pixelSubstitution, plan, 'OUTPUT_CONTENT_MISMATCH'],
  ['page order', pdf, [plan[1], plan[0]], 'OUTPUT_CONTENT_MISMATCH'],
  ['page geometry', pdf, [{ ...plan[0], widthMpt: 10_000 }, plan[1]], 'OUTPUT_CONTENT_MISMATCH'],
  ['incomplete plan', pdf, [plan[0]], 'OUTPUT_STRUCTURE_INVALID'],
  ['unrecognized plan field', pdf, [{ ...plan[0], path: 'CANARY' }, plan[1]], 'INVALID_VERIFIER_PLAN'],
  ['appended bytes', Buffer.concat([pdf, Buffer.from('HIDDEN_TAIL')]), plan, 'OUTPUT_STRUCTURE_INVALID'],
  ['second revision', Buffer.concat([pdf, Buffer.from('xref\ntrailer\n<< /Prev 10 >>\nstartxref\n13\n%%EOF\n')]), plan, 'OUTPUT_STRUCTURE_INVALID'],
  ['second PDF', Buffer.concat([pdf, pdf]), plan, 'OUTPUT_STRUCTURE_INVALID'],
  ['bad xref', replace('0000000000 65535 f ', '0000000001 65535 f '), plan, 'OUTPUT_STRUCTURE_INVALID'],
  ['unreachable object', replace('xref\n', '9 0 obj\n(HIDDEN)\nendobj\nxref\n'), plan, 'OUTPUT_STRUCTURE_INVALID'],
  ['attachment or script name tree', replace('/Pages 2 0 R >>', '/Pages 2 0 R /Names 9 0 R >>'), plan, 'OUTPUT_STRUCTURE_INVALID'],
  ['metadata', replace('/Root 1 0 R >>', '/Root 1 0 R /Info 9 0 R >>'), plan, 'OUTPUT_STRUCTURE_INVALID'],
  ['alternate content', replace('/Im0 Do\nQ', '(HIDDEN) Tj'), plan, 'OUTPUT_STRUCTURE_INVALID'],
  ['changed placement', replace('16 0 0 12 0 0 cm', '16 0 0 12 1 0 cm'), plan, 'OUTPUT_STRUCTURE_INVALID'],
  ['image stream length', replace('/Length 576 >>', '/Length 575 >>'), plan, 'OUTPUT_STRUCTURE_INVALID'],
  ['truncated file', pdf.subarray(0, -4), plan, 'OUTPUT_STRUCTURE_INVALID'],
];
for (const [name, bytes, expected, code] of mutations) {
  try { rejected(bytes, expected, code); }
  catch (error) { throw new Error(`${name} was not rejected as expected`, { cause: error }); }
}

const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const output = await mkdtemp(path.join(parent, 'privacy-pdf-'));
const moduleUrl = pathToFileURL(path.join(root, 'apps', 'desktop', 'privacy-pdf.mjs')).href;
const render = `
  import { readFileSync } from 'node:fs';
  import { encodePrivacyPdf } from ${JSON.stringify(moduleUrl)};
  const pages = JSON.parse(readFileSync(0, 'utf8'));
  process.stdout.write(encodePrivacyPdf(pages.map(page => ({ ...page, pixels: Buffer.from(page.pixels, 'base64') }))));
`;
const rgb = JSON.stringify(pages.map(input => ({ ...input, pixels: input.pixels.toString('base64') })));
for (const [host, timezone] of [['HOST_PROFILE_CANARY_A', 'UTC'], ['HOST_PROFILE_CANARY_B', 'Pacific/Auckland']]) {
  const cwd = path.join(output, host);
  await mkdir(cwd);
  const encoded = spawnSync(process.execPath, ['--input-type=module', '-e', render], {
    cwd, input: rgb, env: { TZ: timezone, USERNAME: host, USERPROFILE: cwd, COMPUTERNAME: host, TEMP: cwd },
    windowsHide: true, timeout: 15_000,
  });
  if (encoded.error) throw encoded.error;
  assert.equal(encoded.status, 0, encoded.stderr.toString());
  assert.deepEqual(encoded.stdout, pdf);
}
const source = path.join(output, 'rebuilt.pdf');
const raster = path.join(output, 'raster');
await writeFile(source, pdf);
const rendered = spawnSync(process.env.FORGE_TEST_PDFTOPPM ?? 'pdftoppm',
  ['-r', '288', '-aa', 'no', '-aaVector', 'no', source, raster], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
if (rendered.error) throw rendered.error;
assert.equal(rendered.status, 0, rendered.stderr);
for (const [index, expected] of pages.entries()) {
  const bitmap = await readFile(`${raster}-${index + 1}.ppm`);
  const scale = 4;
  const width = expected.width * scale;
  const height = expected.height * scale;
  const header = Buffer.from(`P6\n${width} ${height}\n255\n`);
  assert.deepEqual(bitmap.subarray(0, header.length), header);
  assert.equal(bitmap.length, header.length + width * height * 3);
  const centers = Buffer.alloc(expected.pixels.length);
  for (let y = 0; y < expected.height; y++) {
    for (let x = 0; x < expected.width; x++) {
      // Poppler can resample across a color boundary. Sample the interior of
      // each source pixel footprint. The worker checked every original sample.
      const at = header.length + ((y * scale + 2) * width + x * scale + 2) * 3;
      bitmap.copy(centers, (y * expected.width + x) * 3, at, at + 3);
    }
  }
  assert.deepEqual(centers, expected.pixels, `rendered page ${index + 1}`);
}
console.log(JSON.stringify({ outcome: 'PASS', output, rejectedMutations: mutations.length, matchingRenderedPages: pages.length,
  matchingHostProfiles: 2, pdfSha256: digest(pdf) }));
