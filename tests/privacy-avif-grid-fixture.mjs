import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';

const idFirst = 10;
const tileSize = 64;
const colors = ['red', 'lime', 'blue', 'white'];
const number = (value, width) => {
  const bytes = Buffer.alloc(width);
  bytes.writeUIntBE(value, 0, width);
  return bytes;
};
const box = (type, ...children) => {
  const payload = Buffer.concat(children);
  return Buffer.concat([number(payload.length + 8, 4), Buffer.from(type), payload]);
};
const full = (type, version, ...children) => box(type, Buffer.from([version, 0, 0, 0]), ...children);

function readBoxes(bytes) {
  const items = new Map();
  for (let cursor = 0; cursor < bytes.length;) {
    const count = bytes.readUInt32BE(cursor);
    assert(count >= 8 && cursor + count <= bytes.length);
    items.set(bytes.toString('ascii', cursor + 4, cursor + 8), bytes.subarray(cursor + 8, cursor + count));
    cursor += count;
  }
  return items;
}

async function encodeTile(ffmpeg, filename, color, fullRange, transfer, codecArgs) {
  const source = `color=c=${color}:size=${tileSize}x${tileSize},format=yuv420p,` +
    `setparams=range=${fullRange ? 'full' : 'limited'}:color_primaries=bt709:color_trc=${transfer}:colorspace=bt709`;
  const result = spawnSync(nativeToolPath(ffmpeg), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi',
    '-i', source, '-frames:v', '1', '-threads', '1', ...codecArgs, filename], {
    encoding: 'utf8', timeout: 30_000, windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return readFile(filename);
}

export function encodeGridTiles(ffmpeg, run, fullRange = false) {
  const range = fullRange ? 'full' : 'limited';
  return Promise.all(colors.map((color, index) => encodeTile(ffmpeg, path.join(run, `tile-${range}-${index}.avif`),
    color, fullRange, 'iec61966-2-1', ['-c:v', 'libaom-av1', '-still-picture', '1', '-f', 'avif'])));
}

function encodeHevcTile(ffmpeg, filename, color, fullRange, transfer) {
  return encodeTile(ffmpeg, filename, color, fullRange, transfer,
    ['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params',
      'pools=none:frame-threads=1:log-level=error:info=0:keyint=1:repeat-headers=0', '-tag:v', 'hvc1']);
}

export function encodeHeicGridTiles(ffmpeg, run, fullRange = false) {
  const range = fullRange ? 'full' : 'limited';
  return Promise.all(colors.map((color, index) => encodeHevcTile(ffmpeg, path.join(run, `hevc-tile-${range}-${index}.mp4`),
    color, fullRange, 'iec61966-2-1')));
}

export function encodeHdrHeicGridTile(ffmpeg, run) {
  return encodeHevcTile(ffmpeg, path.join(run, 'hevc-tile-pq.mp4'), colors[0], false, 'smpte2084');
}

export function avifGrid(tiles, options) {
  return makeGrid(tiles.map(tile => {
    const root = readBoxes(tile);
    const meta = readBoxes(root.get('meta').subarray(4));
    const properties = readBoxes(readBoxes(meta.get('iprp')).get('ipco'));
    return { data: root.get('mdat'), config: properties.get('av1C'), size: properties.get('ispe') };
  }), 'avif', 'av01', 'av1C', 'avifmif1miafMA1B', options);
}

export function heicGrid(tiles, options) {
  return makeGrid(tiles.map(tile => {
    const root = readBoxes(tile);
    let track = root.get('moov');
    for (const type of ['trak', 'mdia', 'minf', 'stbl', 'stsd']) track = readBoxes(track).get(type);
    const sampleEntry = readBoxes(track.subarray(8)).get('hvc1');
    const config = readBoxes(sampleEntry.subarray(78)).get('hvcC');
    const size = Buffer.concat([Buffer.alloc(4), number(sampleEntry.readUInt16BE(24), 4), number(sampleEntry.readUInt16BE(26), 4)]);
    return { data: root.get('mdat'), config, size };
  }), 'heic', 'hvc1', 'hvcC', 'mif1heic', options);
}

function makeGrid(tiles, brand, kind, configType, brands, { width = 118, height = 104, order = [10, 11, 12, 13], color = 1,
  childHidden = true, externalIndex = -1, gridColumns = 2, gridRows = 2, tileColor, gridInMdat = false,
  fullRange = false, auxiliary = false, overlap = false, declareColor = true, declarePixels = true,
  repeatFrame = false, truncatedConfig = false } = {}) {
  const descriptors = tiles.map(({ data }, index) => repeatFrame && index === 0 ? Buffer.concat([data, data]) : data);
  const gridDescriptor = Buffer.concat([Buffer.from([0, 0, gridRows - 1, gridColumns - 1]), number(width, 2), number(height, 2)]);
  const ids = tiles.map((_, index) => idFirst + index);
  const iinf = full('iinf', 0, number(ids.length + 1, 2),
    full('infe', 2, number(1, 2), number(0, 2), Buffer.from('grid\0')),
    ...ids.map(id => box('infe', Buffer.from([2, 0, 0, childHidden ? 1 : 0]), number(id, 2), number(0, 2), Buffer.from(`${kind}\0`))));
  const iref = full('iref', 0, box('dimg', number(1, 2), number(order.length, 2), ...order.map(id => number(id, 2))),
    ...(auxiliary ? [box('auxl', number(10, 2), number(1, 2), number(1, 2))] : []));
  const colr = matrix => box('colr', Buffer.from('nclx'), Buffer.from([0, 1, 0, 13, 0, matrix, fullRange ? 0x80 : 0]));
  const properties = [];
  const propertyIndex = value => properties.push(value);
  const primarySize = propertyIndex(full('ispe', 0, number(width, 4), number(height, 4)));
  const primaryColor = declareColor ? [propertyIndex(colr(color))] : [];
  const pixi = declarePixels ? [propertyIndex(full('pixi', 0, Buffer.from([3, 8, 8, 8])))] : [];
  const tileSize = propertyIndex(box('ispe', tiles[0].size));
  const configurations = tiles.map(({ config }, index) =>
    0x80 | propertyIndex(box(configType, truncatedConfig && index === 0 ? config.subarray(0, -1) : config)));
  const tileColors = tileColor === undefined ? [] : [propertyIndex(colr(tileColor))];
  const ipco = box('ipco', ...properties);
  const associate = (id, indexes) => Buffer.concat([number(id, 2), number(indexes.length, 1), Buffer.from(indexes)]);
  const ipma = full('ipma', 0, number(ids.length + 1, 4), associate(1, [primarySize, ...primaryColor, ...pixi]),
    ...ids.map((id, index) => associate(id, [tileSize, ...pixi, configurations[index], ...tileColors])));
  const iprp = box('iprp', ipco, ipma);
  const ftyp = box('ftyp', Buffer.from(brand), number(0, 4), Buffer.from(brands));
  const handler = full('hdlr', 0, number(0, 4), Buffer.from('pict'), Buffer.alloc(13));
  const pitm = full('pitm', 0, number(1, 2));
  const record = (id, construction, from, start, length) => Buffer.concat([number(id, 2), number(construction, 2), number(from, 2),
    number(1, 2), number(start, 4), number(length, 4)]);
  const makeMeta = mediaStart => {
    const firstTile = mediaStart + (gridInMdat ? gridDescriptor.length : 0);
    let offset = firstTile;
    const iloc = full('iloc', 1, Buffer.from([0x44, 0]), number(ids.length + 1, 2),
      record(1, gridInMdat ? 0 : 1, 0, gridInMdat ? mediaStart : 0, gridDescriptor.length),
      ...descriptors.map((item, index) => {
        const entry = record(ids[index], 0, index === externalIndex ? 1 : 0, overlap && index === 1 ? firstTile : offset, item.length);
        offset += item.length;
        return entry;
      }));
    return full('meta', 0, handler, pitm, iloc, iinf, iref, iprp, ...(gridInMdat ? [] : [box('idat', gridDescriptor)]));
  };
  return Buffer.concat([ftyp, makeMeta(ftyp.length + makeMeta(0).length + 8),
    box('mdat', ...(gridInMdat ? [gridDescriptor] : []), ...descriptors), box('free', Buffer.from('PRIVATE_HEIF_GRID_CANARY'))]);
}
