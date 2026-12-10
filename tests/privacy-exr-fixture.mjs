function word(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32LE(value);
  return bytes;
}

function float(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeFloatLE(value);
  return bytes;
}

function attribute(name, type, bytes) {
  return Buffer.concat([Buffer.from(`${name}\0${type}\0`), word(bytes.length), bytes]);
}

export function exrFixture({ id, chromaticities = id === undefined, cropped = false, extraChannel = false, nonfinite = false } = {}) {
  const width = 8;
  const height = 6;
  const data = Buffer.concat([0, 0, width - 1, height - 1].map(word));
  const display = Buffer.concat([0, 0, width - 1 + Number(cropped), height - 1].map(word));
  const names = extraChannel ? ['B', 'G', 'R', 'Z'] : ['B', 'G', 'R'];
  const channelList = names.map(name => Buffer.concat([
    Buffer.from(`${name}\0`), word(2), Buffer.alloc(4), word(1), word(1),
  ]));
  const header = Buffer.concat([
    Buffer.from([0x76, 0x2f, 0x31, 0x01]), word(2),
    attribute('channels', 'chlist', Buffer.concat([...channelList, Buffer.alloc(1)])),
    attribute('compression', 'compression', Buffer.alloc(1)),
    attribute('dataWindow', 'box2i', data),
    attribute('displayWindow', 'box2i', display),
    attribute('lineOrder', 'lineOrder', Buffer.alloc(1)),
    attribute('pixelAspectRatio', 'float', float(1)),
    attribute('screenWindowCenter', 'v2f', Buffer.alloc(8)),
    attribute('screenWindowWidth', 'float', float(1)),
    ...(chromaticities ? [attribute('chromaticities', 'chromaticities', Buffer.concat([
      0.64, 0.33, 0.30, 0.60, 0.15, 0.06, 0.3127, 0.3290,
    ].map(float)))] : []),
    ...(id ? [attribute('colorInteropID', 'string', Buffer.from(id))] : []),
    attribute('owner', 'string', Buffer.from('PRIVATE_OPENEXR_OWNER_8159')),
    Buffer.alloc(1),
  ]);
  const source = [[-0.25, 0.25, 1.5], [0.5, 0, 1], [0.125, 0.0625, 0.75]];
  const expected = [[0, 137, 255], [188, 0, 255], [99, 71, 225]];
  const offsets = Buffer.alloc(height * 8);
  let offset = header.length + offsets.length;
  const rows = Array.from({ length: height }, (_, y) => {
    offsets.writeBigUInt64LE(BigInt(offset), y * 8);
    const values = names.flatMap((_, channel) => Array.from({ length: width }, (_, x) =>
      nonfinite && x === 0 && y === 0 ? NaN : source[(x + y) % source.length][2 - channel] ?? 25));
    const row = Buffer.concat([word(y), word(values.length * 4), ...values.map(float)]);
    offset += row.length;
    return row;
  });
  const pixels = Buffer.from(Array.from({ length: width * height }, (_, i) =>
    expected[(i % width + Math.floor(i / width)) % expected.length]).flat());
  return { bytes: Buffer.concat([header, offsets, ...rows]), width, height, pixels };
}
