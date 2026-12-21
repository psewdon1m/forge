import { artworkBounds, layoutCanvas, paintLayoutFrame, validateLayoutFrame } from './layout-artwork.mjs';

export function layoutRasterArguments(file, destination, video, fullResolution = false) {
  const scale = "scale=w='min(iw,2048)':h='min(ih,2048)':force_original_aspect_ratio=decrease";
  return ['-protocol_whitelist', 'file', '-max_pixels', '50000000', '-i', file,
    ...(video ? ['-map', '0:V:0'] : []), '-frames:v', '1', ...(fullResolution ? [] : ['-vf', scale]), '-an', '-c:v', 'png', destination];
}

function* imageLayers(items) {
  for (const item of items) {
    if (item.hidden) continue;
    if (item.kind === 'image' || item.kind === 'video') yield item;
    if (item.kind === 'group' || item.kind === 'boolean') yield* imageLayers(item.children);
  }
}

export function layoutFrames(config, ids) {
  const frames = JSON.parse(String(config.canvas ?? '[]'));
  if (!Array.isArray(frames) || !frames.length || frames.length > 20) throw new Error('Add at least one frame to export.');
  const selected = ids === undefined ? frames.filter(frame => frame.exportEnabled !== false) : ids.map(id =>
    frames.find(frame => frame.id === id));
  if (!selected.length || selected.some(frame => !frame)) throw new Error('Choose existing frames for this export.');
  selected.forEach(validateLayoutFrame);
  return selected;
}

export async function renderLayout(config, input, loadImage, { frameIds, fullResolution = false } = {}) {
  const frames = layoutFrames(config, frameIds);
  const free = layoutCanvas(JSON.parse(String(config.canvasLayers ?? '[]')));
  validateLayoutFrame(free);
  const assets = new Map(input.map(item => [item.sourceId, item]));
  const previews = new Map();
  const names = new Set();
  let remaining = (fullResolution ? 512 : 100) * 1024 * 1024;
  const result = [];
  for (const frame of frames) {
    const { width, height } = frame;
    const x = frame.x ?? 0;
    const y = frame.y ?? 0;
    const name = frame.name.trim();
    if (names.has(name.toLowerCase())) throw new Error('Give every Framework frame a different name.');
    names.add(name.toLowerCase());
    const overlay = free.items.filter(item => {
      if (item.hidden) return false;
      if (item.mask || item.kind === 'adjustment') return true;
      const bounds = artworkBounds(item);
      // Include art that can reach the export through its stroke or effects.
      const padding = item.effects?.length || item.shadow ? 512 : (item.stroke?.width ?? 2) / 2;
      return bounds.x - padding < x + width && bounds.x + bounds.width + padding > x &&
        bounds.y - padding < y + height && bounds.y + bounds.height + padding > y;
    }).map(item => ({ ...item, x: item.x - x, y: item.y - y }));
    for (const item of imageLayers([...frame.items, ...overlay])) {
      const asset = assets.get(item.source);
      if (!asset) throw new Error('Reconnect the source for a Framework image or video layer.');
      if (!previews.has(item.source)) previews.set(item.source, await loadImage(asset, fullResolution));
      const length = previews.get(item.source).src.length;
      remaining -= length;
      if (remaining < 0 || length > (fullResolution ? 128 : 8) * 1024 * 1024) throw new Error('Embedded Framework images exceed the rendering limit.');
    }
    result.push({ name: name + '.svg', width, height, svg: `<svg xmlns="http://www.w3.org/2000/svg" overflow="hidden" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
      paintLayoutFrame(frame, previews, 'layout') +
      (overlay.length ? paintLayoutFrame(layoutCanvas(overlay), previews, 'layout-canvas', false, { x: 0, y: 0, width, height }) : '') + '</svg>' });
  }
  if (!result.length) throw new Error('Include at least one frame in the SVG export.');
  return result;
}
