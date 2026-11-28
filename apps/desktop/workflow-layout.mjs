import { nativeImage } from 'electron';

const escape = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
})[character]);

function size(value) {
  if (!Number.isFinite(value) || value < 1 || value > 8192) throw new Error('Frame and layer dimensions must be between 1 and 8192 pixels.');
  return value;
}

function coordinate(value) {
  if (!Number.isFinite(value) || Math.abs(value) > 100000) throw new Error('A layer position exceeds the supported range.');
  return value;
}

function color(value) {
  if (typeof value !== 'string' || !/^#[a-f\d]{6}$/i.test(value)) throw new Error('Choose a valid color.');
  return value;
}

export async function renderLayout(config, input, compatibleImage) {
  const frames = JSON.parse(String(config.canvas ?? '[]'));
  if (!Array.isArray(frames) || !frames.length || frames.length > 20) throw new Error('Save at least one frame.');
  const assets = new Map(input.map(item => [item.sourceId, item]));
  const previews = new Map();
  const names = new Set();
  let remaining = 100 * 1024 * 1024;
  const result = [];
  for (const frame of frames) {
    const width = size(frame.width), height = size(frame.height);
    if (typeof frame.name !== 'string' || !frame.name.trim() || frame.name.length > 100 ||
      !Array.isArray(frame.items) || frame.items.length > 100) throw new Error('Invalid Layout frame.');
    const name = frame.name.trim();
    if (names.has(name.toLowerCase())) throw new Error('Give every Layout frame a different name.');
    names.add(name.toLowerCase());
    const parts = ['<rect width="' + width + '" height="' + height + '" fill="' + color(frame.fill) + '"/>'];
    for (const item of frame.items) {
      const x = coordinate(item.x), y = coordinate(item.y), w = size(item.width), h = size(item.height);
      const bounds = ' x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '"';
      if (item.kind === 'image') {
        const asset = assets.get(item.source);
        if (!asset) throw new Error('Reconnect the source for an image layer.');
        if (!previews.has(item.source)) {
          const path = ['jpeg', 'jpg', 'png'].includes(asset.format) ? asset.file : await compatibleImage(asset);
          const image = nativeImage.createFromPath(path);
          if (image.isEmpty()) throw new Error('Could not decode ' + asset.name + '.');
          const dimensions = image.getSize();
          const scale = Math.min(1, 2048 / Math.max(dimensions.width, dimensions.height));
          const raster = scale < 1 ? image.resize({ width: Math.max(1, Math.round(dimensions.width * scale)) }) : image;
          previews.set(item.source, raster.toDataURL());
        }
        const url = previews.get(item.source);
        remaining -= url.length;
        if (remaining < 0 || url.length > 8 * 1024 * 1024) throw new Error('Embedded Layout images exceed the rendering limit.');
        parts.push('<image' + bounds + ' href="' + escape(url) + '"/>');
      } else if (item.kind === 'rectangle') {
        parts.push('<rect' + bounds + ' fill="' + color(item.fill) + '"/>');
      } else if (item.kind === 'text') {
        const font = Math.max(12, h * .18);
        const text = escape(String(item.text).slice(0, 240));
        parts.push('<text x="' + x + '" y="' + (y + font) + '" font-family="Arial,sans-serif" font-size="' + font + '" fill="' + color(item.fill) + '">' + text + '</text>');
      } else {
        throw new Error('Unknown Layout layer.');
      }
    }
    result.push({ name: name + '.svg', svg: '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height +
      '" viewBox="0 0 ' + width + ' ' + height + '">' + parts.join('') + '</svg>' });
  }
  return result;
}
