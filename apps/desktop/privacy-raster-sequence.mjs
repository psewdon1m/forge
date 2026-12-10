import { crc32, deflateSync } from 'node:zlib';

function invalid() {
  return Object.assign(new Error('The ordered raster states could not be read completely.'), { code: 'RENDER_MISMATCH' });
}

export function readRasterSequence(bytes) {
  if (bytes.length < 8 || bytes.toString('ascii', 0, 4) !== 'FRG1') throw invalid();
  const flags = bytes.readUInt32BE(4);
  const animated = flags === 1;
  const jpegFlags = 0b1110;
  if (!animated && (flags & ~jpegFlags) !== 0) throw invalid();
  const pages = [];
  for (let offset = 8; offset < bytes.length;) {
    if (offset + 8 > bytes.length || pages.length === 128) throw invalid();
    const width = bytes.readUInt32BE(offset);
    const height = bytes.readUInt32BE(offset + 4);
    if (width < 1 || height < 1 || width > 19_200 || height > 19_200 || width * height > 16_000_000) throw invalid();
    const start = offset + 8;
    offset = start + width * height * 3;
    if (offset > bytes.length) throw invalid();
    pages.push({ width, height, widthMpt: width * 750, heightMpt: height * 750, pixels: bytes.subarray(start, offset) });
  }
  if (!pages.length || (flags & jpegFlags) !== 0 && pages.length !== 1) throw invalid();
  return { pages, animated, output: animated || pages.length > 1 ? 'pdf' : 'png' };
}

export function maskRasterState(page, regions = []) {
  if (!regions.length) return page;
  const { width, height } = page;
  const pixels = Buffer.from(page.pixels);
  for (const { x0, y0, x1, y1 } of regions) {
    if (x0 < 0 || y0 < 0 || x0 >= x1 || y0 >= y1 || x1 > width || y1 > height) {
      throw Object.assign(new Error('Choose non-empty rectangles inside the rendered image.'), { code: 'REDACTION_MASK_INVALID' });
    }
  }
  const ordered = [...regions].sort((a, b) => a.x0 - b.x0);
  for (let y = 0; y < height; y++) {
    let written = 0;
    for (const { x0, y0, x1, y1 } of ordered) {
      const start = Math.max(written, x0);
      if (y < y0 || y >= y1 || x1 <= start) continue;
      pixels.fill(0, (y * width + start) * 3, (y * width + x1) * 3);
      written = x1;
    }
  }
  return { ...page, pixels };
}

export function encodeRasterPng({ width, height, pixels }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rowBytes = width * 3;
  const filtered = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    filtered.set(pixels.subarray(rowBytes * y, rowBytes * (y + 1)), (rowBytes + 1) * y + 1);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(filtered, { level: 1 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type, data) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length);
  header.write(type, 4, 'ascii');
  const footer = Buffer.alloc(4);
  footer.writeUInt32BE(crc32(data, crc32(header.subarray(4))));
  return Buffer.concat([header, data, footer]);
}
