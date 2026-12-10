import assert from 'node:assert/strict';

// Small uncompressed TIFF fixtures keep sample words, byte order and every offset explicit.
export function tiffFixture(pages, { big = false, little = true } = {}) {
  const bytes = Buffer.alloc(64 * 1024);
  const offsetWidth = big ? 8 : 4;
  const headerSize = offsetWidth * 2;
  const countWidth = big ? 8 : 2;
  const entryWidth = 4 + 2 * offsetWidth;
  const endian = little ? 'LE' : 'BE';
  let end = headerSize;

  function number(at, width, value) {
    if (width === 8) bytes[`writeBigUInt64${endian}`](BigInt(value), at);
    else bytes[`writeUInt${width * 8}${endian}`](value, at);
  }
  function reserve(length) {
    const alignment = big ? 8 : 2;
    const start = Math.ceil(end / alignment) * alignment;
    end = start + length;
    assert(end <= bytes.length);
    return start;
  }
  function block(values, width) {
    const start = reserve(values.length * width);
    values.forEach((value, index) => number(start + index * width, width, value));
    return start;
  }
  function ifd(entries) {
    const start = reserve(countWidth + entries.length * entryWidth + offsetWidth);
    number(start, countWidth, entries.length);
    for (const [index, { tag, type, values }] of entries.sort((a, b) => a.tag - b.tag).entries()) {
      const entry = start + countWidth + index * entryWidth;
      const field = entry + 4 + offsetWidth;
      const width = { 2: 1, 3: 2, 4: 4, 13: 4, 16: 8, 18: 8 }[type];
      assert(width);
      number(entry, 2, tag);
      number(entry + 2, 2, type);
      number(entry + 4, offsetWidth, values.length);
      if (values.length * width <= offsetWidth) {
        values.forEach((value, index) => {
          if (width === 1) bytes[field + index] = value;
          else number(field + index * width, width, value);
        });
      } else if (width === 1) {
        const stored = reserve(values.length);
        Buffer.from(values).copy(bytes, stored);
        number(field, offsetWidth, stored);
      } else {
        number(field, offsetWidth, block(values, width));
      }
    }
    return { start, next: start + countWidth + entries.length * entryWidth };
  }
  bytes.write(little ? 'II' : 'MM');
  number(2, 2, big ? 43 : 42);
  if (big) number(4, 2, 8);
  let next = offsetWidth;
  const directories = [];
  for (const { width, height, channels, samples, planar = false, photometric = channels >= 3 ? 2 : 1,
    orientation = 1, alpha, sampleFormat = 1, extra = [], children = [] } of pages) {
    const strips = planar ? Array.from({ length: channels }, (_, index) => samples.filter((_, sample) => sample % channels === index)) : [samples];
    const shorts = (tag, values) => ({ tag, type: 3, values });
    const longs = (tag, values) => ({ tag, type: 4, values });
    const offsets = strips.map(strip => block(strip, 2));
    const description = Buffer.from('HOST-TIFF-CANARY\0');
    const entries = [longs(254, [0]), longs(256, [width]), longs(257, [height]), shorts(258, Array(channels).fill(16)),
      shorts(259, [1]), shorts(262, [photometric]), { tag: 270, type: 2, values: [...description] },
      { tag: 273, type: big ? 16 : 4, values: offsets }, shorts(274, [orientation]), shorts(277, [channels]),
      longs(278, [height]), longs(279, strips.map(strip => strip.length * 2)), shorts(284, [planar ? 2 : 1]),
      shorts(339, Array(channels).fill(sampleFormat)), ...extra];
    if (alpha !== undefined) entries.push(shorts(338, [alpha]));
    if (children.length) {
      const targets = children.map(value => ifd([longs(256, [value])]).start);
      entries.push({ tag: 330, type: big ? 18 : 13, values: targets });
    }
    const directory = ifd(entries);
    number(next, offsetWidth, directory.start);
    directories.push(directory);
    next = directory.next;
  }
  return { bytes: bytes.subarray(0, end), directories, offsetWidth, endian };
}
