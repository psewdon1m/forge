import { open } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';

const maxBytes = 128 * 1024 * 1024;
const maxPagePixels = 20_000_000;
const maxPageMpt = 14_400_000;

function pdfPoints(milliPoints) {
  const whole = Math.floor(milliPoints / 1000);
  const fractional = String(milliPoints % 1000).padStart(3, '0').replace(/0+$/u, '');
  return fractional ? `${whole}.${fractional}` : String(whole);
}

function checkedPage(input) {
  if (!input || typeof input !== 'object' || Object.keys(input).length !== 5
    || !['width', 'height', 'widthMpt', 'heightMpt', 'pixels'].every(key => Object.hasOwn(input, key))) {
    throw new RangeError('INVALID_RGB_PAGE');
  }
  const { width, height, widthMpt, heightMpt, pixels } = input;
  if (![width, height, widthMpt, heightMpt].every(value => Number.isSafeInteger(value) && value > 0)
    || width * height > maxPagePixels || widthMpt > maxPageMpt || heightMpt > maxPageMpt
    || !(pixels instanceof Uint8Array) || pixels.byteLength !== width * height * 3) {
    throw new RangeError('INVALID_RGB_PAGE');
  }
  return { width, height, points: [pdfPoints(widthMpt), pdfPoints(heightMpt)], pixels };
}

// The strict writer accepts approved RGB pixels and geometry. It never opens a
// source file and does not accept document properties, format streams or names.
function writer(pageCount, limit, compress = false) {
  if (!Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > 128) throw new RangeError('PAGE_BUDGET_EXCEEDED');
  const pieces = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets = [];
  let size = pieces[0].length;
  function append(value) {
    const bytes = typeof value === 'string' ? Buffer.from(value, 'ascii') : value;
    size += bytes.byteLength;
    if (size > Math.min(maxBytes, limit)) throw new RangeError('OUTPUT_BUDGET_EXCEEDED');
    pieces.push(bytes);
  }
  function openObject() {
    offsets.push(size);
    append(`${offsets.length} 0 obj\n`);
  }
  function object(dictionary) {
    openObject();
    append(`<< ${dictionary} >>\nendobj\n`);
  }
  function stream(dictionary, bytes) {
    openObject();
    append(`<< ${dictionary}/Length ${bytes.length} >>\nstream\n`);
    append(bytes);
    append('\nendstream\nendobj\n');
  }
  object('/Type /Catalog /Pages 2 0 R');
  const kids = Array.from({ length: pageCount }, (_, index) => `${index * 3 + 3} 0 R`).join(' ');
  object(`/Type /Pages /Count ${pageCount} /Kids [${kids}]`);
  function page(input) {
    if (offsets.length >= 2 + pageCount * 3) throw new RangeError('PAGE_COUNT_MISMATCH');
    const { width, height, points: [widthPt, heightPt], pixels } = checkedPage(input);
    const image = offsets.length + 2;
    object(`/Type /Page /Parent 2 0 R /MediaBox [0 0 ${widthPt} ${heightPt}] `
      + `/Resources << /XObject << /Im0 ${image} 0 R >> >> /Contents ${image + 1} 0 R`);
    const payload = compress ? deflateSync(pixels, { level: 3 }) : pixels;
    const filter = compress ? '/Filter /FlateDecode ' : '';
    stream(`/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 ${filter}`, payload);
    stream('', `q\n${widthPt} 0 0 ${heightPt} 0 0 cm\n/Im0 Do\nQ`);
  }
  function finish() {
    if (offsets.length !== 2 + pageCount * 3) throw new RangeError('PAGE_COUNT_MISMATCH');
    const xref = size;
    const count = offsets.length + 1;
    append(`xref\n0 ${count}\n0000000000 65535 f \n`);
    append(offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join(''));
    append(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  }
  return { page, finish, drain: () => pieces.splice(0), size: () => size };
}

export function encodePrivacyPdf(pages) {
  if (!Array.isArray(pages)) throw new RangeError('INVALID_RGB_PAGE');
  const output = writer(pages.length, maxBytes);
  for (const page of pages) output.page(page);
  output.finish();
  return Buffer.concat(output.drain(), output.size());
}

export async function writePrivacyPdf(destination, pageCount, pages, limit, signal) {
  const output = writer(pageCount, limit, true);
  const file = await open(destination, 'wx', 0o600);
  try {
    await file.writeFile((async function* () {
      yield* output.drain();
      for await (const page of pages) {
        signal?.throwIfAborted();
        output.page(page);
        yield* output.drain();
      }
      output.finish();
      yield* output.drain();
    })(), { signal });
    return output.size();
  } finally { await file.close(); }
}
