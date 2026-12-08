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

export async function encodeGridTiles(ffmpeg, run, fullRange = false) {
  return Promise.all(colors.map(async (color, index) => {
    const filename = path.join(run, `tile-${fullRange ? 'full' : 'limited'}-${index}.avif`);
    const source = `color=c=${color}:size=${tileSize}x${tileSize},format=yuv420p,` +
      `setparams=range=${fullRange ? 'full' : 'limited'}:color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709`;
    const result = spawnSync(nativeToolPath(ffmpeg), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi',
      '-i', source, '-frames:v', '1', '-threads', '1', '-c:v', 'libaom-av1', '-still-picture', '1', '-f', 'avif', filename], {
      encoding: 'utf8', timeout: 30_000, windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return readFile(filename);
  }));
}

export function avifGrid(tiles, { width = 118, height = 104, order = [10, 11, 12, 13], color = 1,
  childHidden = true, externalIndex = -1, gridColumns = 2, gridRows = 2, tileColor, gridInMdat = false,
  fullRange = false, auxiliary = false, overlap = false } = {}) {
  const roots = tiles.map(readBoxes);
  const metadata = roots.map(root => readBoxes(root.get('meta').subarray(4)));
  const properties = metadata.map(item => readBoxes(readBoxes(item.get('iprp')).get('ipco')));
  const descriptors = Array.from({ length: tiles.length }, (_, index) => roots[index].get('mdat'));
  const gridDescriptor = Buffer.concat([Buffer.from([0, 0, gridRows - 1, gridColumns - 1]), number(width, 2), number(height, 2)]);
  const ids = tiles.map((_, index) => idFirst + index);
  const iinf = full('iinf', 0, number(ids.length + 1, 2),
    full('infe', 2, number(1, 2), number(0, 2), Buffer.from('grid\0')),
    ...ids.map(id => box('infe', Buffer.from([2, 0, 0, childHidden ? 1 : 0]), number(id, 2), number(0, 2), Buffer.from('av01\0'))));
  const iref = full('iref', 0, box('dimg', number(1, 2), number(order.length, 2), ...order.map(id => number(id, 2))),
    ...(auxiliary ? [box('auxl', number(10, 2), number(1, 2), number(1, 2))] : []));
  const colr = matrix => box('colr', Buffer.from('nclx'), Buffer.from([0, 1, 0, 13, 0, matrix, fullRange ? 0x80 : 0]));
  const ipco = box('ipco', full('ispe', 0, number(width, 4), number(height, 4)), colr(color),
    full('pixi', 0, Buffer.from([3, 8, 8, 8])),
    box('ispe', properties[0].get('ispe')), ...properties.map(item => box('av1C', item.get('av1C'))),
    ...(tileColor !== undefined ? [colr(tileColor)] : []));
  const associate = (id, indexes) => Buffer.concat([number(id, 2), number(indexes.length, 1), Buffer.from(indexes)]);
  const ipma = full('ipma', 0, number(ids.length + 1, 4), associate(1, [1, 2, 3]),
    ...ids.map((id, index) => associate(id, [4, 3, 0x80 | (5 + index), ...(tileColor !== undefined ? [5 + ids.length] : [])])));
  const iprp = box('iprp', ipco, ipma);
  const ftyp = box('ftyp', Buffer.from('avif'), number(0, 4), Buffer.from('avifmif1miafMA1B'));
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
    box('mdat', ...(gridInMdat ? [gridDescriptor] : []), ...descriptors), box('free', Buffer.from('PRIVATE_AVIF_GRID_CANARY'))]);
}
