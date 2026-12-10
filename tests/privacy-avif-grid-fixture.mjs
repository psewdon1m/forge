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
const av1Args = ['-c:v', 'libaom-av1', '-still-picture', '1', '-f', 'avif'];
const hevcArgs = ['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params',
  'pools=none:frame-threads=1:log-level=error:info=0:keyint=1:repeat-headers=0', '-tag:v', 'hvc1'];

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
  return encode(ffmpeg, filename, source, codecArgs);
}

function encode(ffmpeg, filename, source, codecArgs) {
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
    color, fullRange, 'iec61966-2-1', av1Args)));
}

function encodeHevcTile(ffmpeg, filename, color, fullRange, transfer) {
  return encodeTile(ffmpeg, filename, color, fullRange, transfer, hevcArgs);
}

export function encodeHeicGridTiles(ffmpeg, run, fullRange = false) {
  const range = fullRange ? 'full' : 'limited';
  return Promise.all(colors.map((color, index) => encodeHevcTile(ffmpeg, path.join(run, `hevc-tile-${range}-${index}.mp4`),
    color, fullRange, 'iec61966-2-1')));
}

export function encodeHdrHeicGridTile(ffmpeg, run) {
  return encodeHevcTile(ffmpeg, path.join(run, 'hevc-tile-pq.mp4'), colors[0], false, 'smpte2084');
}

export function encodeHdrTiles(ffmpeg, run, format, fullRange, hdr = 'pq') {
  const extension = format === 'heic' ? 'mp4' : 'avif';
  const codec = format === 'heic' ? hevcArgs : av1Args;
  const range = fullRange ? 'full' : 'limited';
  const y = fullRange ? [0, 1023] : [64, 940];
  const width = y[1] - y[0];
  const transfer = hdr === 'hlg' ? 'arib-std-b67' : 'smpte2084';
  return Promise.all([[512, 512], [512, 560], [535, 512], [512, 512]].map(([cb, cr], index) => {
    const source = `nullsrc=size=${tileSize}x${tileSize},format=yuv420p10le,` +
      `geq=lum='${y[0]}+${width}*X/(W-1)':cb=${cb}:cr=${cr},` +
      `setparams=range=${range}:color_primaries=bt2020:color_trc=${transfer}:colorspace=bt2020nc`;
    return encode(ffmpeg, path.join(run, `${hdr}-${format}-${range}-${index}.${extension}`), source,
      ['-chroma_sample_location', 'left', ...codec]);
  }));
}

export function encodeLargeHlgHevc(ffmpeg, filename, size, codeValue) {
  const source = `nullsrc=size=${size}x${size},format=yuv420p10le,geq=lum=${codeValue}:cb=512:cr=512,` +
    'setparams=range=full:color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc';
  const options = hevcArgs.map(arg => arg.startsWith('pools=') ? `${arg}:lossless=1` : arg);
  return encode(ffmpeg, filename, source, ['-chroma_sample_location', 'left', ...options]);
}

export function avifGrid(tiles, options) {
  return makeGrid(tiles.map(tile => {
    const root = readBoxes(tile);
    const meta = readBoxes(root.get('meta').subarray(4));
    const properties = readBoxes(readBoxes(meta.get('iprp')).get('ipco'));
    return { data: root.get('mdat'), config: properties.get('av1C'), size: properties.get('ispe') };
  }), 'avif', 'av01', 'av1C', 'avifmif1miafMA1B', options);
}

function hevcTile(tile) {
  const root = readBoxes(tile);
  let track = root.get('moov');
  for (const type of ['trak', 'mdia', 'minf', 'stbl', 'stsd']) track = readBoxes(track).get(type);
  const sampleEntry = readBoxes(track.subarray(8)).get('hvc1');
  const config = readBoxes(sampleEntry.subarray(78)).get('hvcC');
  const size = Buffer.concat([Buffer.alloc(4), number(sampleEntry.readUInt16BE(24), 4), number(sampleEntry.readUInt16BE(26), 4)]);
  return { data: root.get('mdat'), config, size };
}

export function heicGrid(tiles, options) {
  const brand = options?.hdr ? 'heix' : 'heic';
  return makeGrid(tiles.map(hevcTile), brand, 'hvc1', 'hvcC', `mif1${brand}`, options);
}

export function heicHdrSingle(tile, { fullRange = false, declareColor = true, falseDepth = false,
  hdr = 'pq', staticPeak, essentialStatic = false, forceHlgHint = false } = {}) {
  const { data: sample, config, size } = hevcTile(tile);
  const data = forceHlgHint ? Buffer.concat([Buffer.from([0, 0, 0, 6, 0x4e, 1, 147, 1, 18, 0x80]), sample]) : sample;
  const ftyp = box('ftyp', Buffer.from('heix'), number(0, 4), Buffer.from('mif1heix'));
  const handler = full('hdlr', 0, number(0, 4), Buffer.from('pict'), Buffer.alloc(13));
  const pitm = full('pitm', 0, number(1, 2));
  const item = full('infe', 2, number(1, 2), number(0, 2), Buffer.from('hvc1\0'));
  const iinf = full('iinf', 0, number(1, 2), item);
  const depth = falseDepth ? 8 : 10;
  const configuration = Buffer.from(config);
  if (falseDepth) {
    configuration[17] &= 0xf8;
    configuration[18] &= 0xf8;
  }
  const properties = [box('ispe', size), box('hvcC', configuration), full('pixi', 0, Buffer.from([3, depth, depth, depth]))];
  if (declareColor) properties.push(nclx(hdr, fullRange, 9));
  const firstStatic = properties.length;
  properties.push(...staticHdrBoxes(staticPeak));
  const flags = properties.map((_, index) => index === 1 || essentialStatic && index >= firstStatic ? 0x80 : 0);
  const association = Buffer.from([properties.length, ...flags.map((flag, index) => flag | (index + 1))]);
  const ipma = full('ipma', 0, number(1, 4), number(1, 2), association);
  const iprp = box('iprp', box('ipco', ...properties), ipma);
  const meta = offset => {
    const iloc = full('iloc', 0, Buffer.from([0x44, 0]), number(1, 2), number(1, 2), number(0, 2),
      number(1, 2), number(offset, 4), number(data.length, 4));
    return full('meta', 0, handler, pitm, iloc, iinf, iprp);
  };
  return Buffer.concat([ftyp, meta(ftyp.length + meta(0).length + 8), box('mdat', data),
    box('free', Buffer.from('PRIVATE_HEIF_GRID_CANARY'))]);
}

function nclx(hdr, fullRange, matrix) {
  return box('colr', Buffer.from('nclx'),
    Buffer.from([0, hdr ? 9 : 1, 0, hdr === 'hlg' ? 18 : hdr === 'pq' ? 16 : 13, 0, matrix, fullRange ? 0x80 : 0]));
}

function staticHdrBoxes(peak, short) {
  if (peak === undefined) return [];
  const content = box('clli', number(peak, 2), number(200, short ? 1 : 2));
  const primariesAndWhite = [8500, 39850, 6550, 2300, 35400, 14600, 15635, 16450];
  const mastering = box('mdcv', ...primariesAndWhite.map(chromaticity => number(chromaticity, 2)),
    number(peak * 10_000, 4), number(50, 4));
  return [content, mastering];
}

function makeGrid(tiles, brand, kind, configType, brands, { width = 118, height = 104, order = [10, 11, 12, 13], color = 1,
  childHidden = true, externalIndex = -1, gridColumns = 2, gridRows = 2, tileColor, gridInMdat = false,
  fullRange = false, auxiliary = false, overlap = false, declareColor = true, declarePixels = true,
  repeatFrame = false, truncatedConfig = false, hdr, depth = hdr ? 10 : 8, staticPeak,
  malformedStatic = false, essentialStatic = false } = {}) {
  const descriptors = tiles.map(({ data }, index) => repeatFrame && index === 0 ? Buffer.concat([data, data]) : data);
  const gridDescriptor = Buffer.concat([Buffer.from([0, 0, gridRows - 1, gridColumns - 1]), number(width, 2), number(height, 2)]);
  const ids = tiles.map((_, index) => idFirst + index);
  const iinf = full('iinf', 0, number(ids.length + 1, 2),
    full('infe', 2, number(1, 2), number(0, 2), Buffer.from('grid\0')),
    ...ids.map(id => box('infe', Buffer.from([2, 0, 0, childHidden ? 1 : 0]), number(id, 2), number(0, 2), Buffer.from(`${kind}\0`))));
  const iref = full('iref', 0, box('dimg', number(1, 2), number(order.length, 2), ...order.map(id => number(id, 2))),
    ...(auxiliary ? [box('auxl', number(10, 2), number(1, 2), number(1, 2))] : []));
  const colr = matrix => nclx(hdr, fullRange, hdr && matrix === 1 ? 9 : matrix);
  const properties = [];
  const propertyIndex = value => properties.push(value);
  const primarySize = propertyIndex(full('ispe', 0, number(width, 4), number(height, 4)));
  const primaryColor = declareColor ? [propertyIndex(colr(color))] : [];
  const pixi = declarePixels ? [propertyIndex(full('pixi', 0, Buffer.from([3, depth, depth, depth])))] : [];
  const tileSize = propertyIndex(box('ispe', tiles[0].size));
  const configurations = tiles.map(({ config }, index) =>
    0x80 | propertyIndex(box(configType, truncatedConfig && index === 0 ? config.subarray(0, -1) : config)));
  const tileColors = tileColor === undefined ? [] : [propertyIndex(colr(tileColor))];
  const staticProperties = staticHdrBoxes(staticPeak, malformedStatic)
    .map(value => propertyIndex(value) | (essentialStatic ? 0x80 : 0));
  const ipco = box('ipco', ...properties);
  const associate = (id, indexes) => Buffer.concat([number(id, 2), number(indexes.length, 1), Buffer.from(indexes)]);
  const ipma = full('ipma', 0, number(ids.length + 1, 4), associate(1, [primarySize, ...primaryColor, ...pixi, ...staticProperties]),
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
