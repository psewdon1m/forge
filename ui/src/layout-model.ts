import { artworkBounds, layoutCanvas, layoutCanvasId, validateLayoutFrame, type LayoutBounds, type LayoutFrame, type LayoutKind, type LayoutLayer } from '../../apps/desktop/layout-artwork.mjs';

export const frameLimit = 20;
export const layerLimit = 100;
export const layerNames: Record<LayoutKind, string> = {
  rectangle: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow', polygon: 'Polygon', star: 'Star',
  path: 'Path', text: 'Text', image: 'Image', video: 'Video', group: 'Group',
  adjustment: 'Adjustment Layer', boolean: 'Boolean',
};

export type LayoutTarget = { frameId: string; layerId?: string };
export type SelectionMode = 'replace' | 'add' | 'toggle';

export function targetKey({ frameId, layerId }: LayoutTarget) { return JSON.stringify([frameId, layerId]); }

export function selectionMode({ shiftKey, ctrlKey, metaKey }: {
  shiftKey: boolean; ctrlKey: boolean; metaKey: boolean;
}): SelectionMode {
  return ctrlKey || metaKey ? 'toggle' : shiftKey ? 'add' : 'replace';
}

export function combineSelection(current: LayoutTarget[], targets: LayoutTarget[], mode: SelectionMode) {
  if (mode === 'replace') return targets;
  const next = new Map(current.map(target => [targetKey(target), target]));
  for (const target of targets) {
    const key = targetKey(target);
    if (mode === 'toggle' && next.has(key)) next.delete(key);
    else next.set(key, target);
  }
  return [...next.values()];
}

export function selectionRoots(frame: LayoutFrame, targets: LayoutTarget[]) {
  const ids = new Set(targets.filter(target => target.frameId === frame.id).map(target => target.layerId));
  function collect(items: LayoutLayer[]): LayoutLayer[] {
    return items.flatMap(layer => {
      if (layer.locked) return [];
      if (ids.has(layer.id)) return [layer];
      return layer.children ? collect(layer.children) : [];
    });
  }
  return collect(frame.items);
}

export function workspaceInk(color: string) {
  const [r, g, b] = [1, 3, 5].map(offset => {
    const value = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
  });
  return r * .2126 + g * .7152 + b * .0722 > .179 ? '#151515' : '#ffffff';
}

export function limit(value: number, min: number, max: number) { return Math.min(max, Math.max(min, value)); }

export function combinedLayoutBounds(values: LayoutBounds[]): LayoutBounds {
  const x = Math.min(...values.map(value => value.x));
  const y = Math.min(...values.map(value => value.y));
  return { x, y, width: Math.max(...values.map(value => value.x + value.width)) - x,
    height: Math.max(...values.map(value => value.y + value.height)) - y };
}

export function layoutExtents(frames: LayoutFrame[]) {
  const visible = frames.flatMap(board => board.id !== layoutCanvasId ? [board]
    : board.items.filter(layer => !layer.hidden && layer.kind !== 'adjustment').map(artworkBounds));
  return visible.length ? combinedLayoutBounds(visible) : undefined;
}

export function newFrame(name = 'Frame', x = 0, y = 0): LayoutFrame {
  return { id: crypto.randomUUID(), name, x, y, width: 1920, height: 1080, fill: '#ffffff', items: [] };
}

export function readCanvasLayers(value: unknown): LayoutFrame {
  try {
    const board = layoutCanvas(JSON.parse(String(value ?? '[]')));
    validateLayoutFrame(board);
    return board;
  } catch { return layoutCanvas(); }
}

export function readLayout(canvas: unknown): LayoutFrame[] {
  try {
    const values = JSON.parse(String(canvas ?? '[]')) as LayoutFrame[];
    if (canvas === undefined || !Array.isArray(values) || values.length > frameLimit) return [newFrame()];
    let nextY = 0;
    return values.filter(value => value.id !== layoutCanvasId).map((value, index) => {
      const frame = { ...value, name: value.name?.trim() ? value.name : `Frame ${index + 1}`,
        x: value.x ?? 0, y: value.y ?? nextY };
      validateLayoutFrame(frame);
      if (!Number.isFinite(frame.x) || !Number.isFinite(frame.y) || Math.abs(frame.x) > 100000 || Math.abs(frame.y) > 100000) {
        throw new Error('Invalid frame position');
      }
      nextY = frame.y + frame.height + 140;
      return frame;
    });
  } catch { return [newFrame()]; }
}

export function cloneLayer(layer: LayoutLayer): LayoutLayer {
  return { ...layer, id: crypto.randomUUID(), ...(layer.children ? { children: layer.children.map(cloneLayer) } : {}) };
}

export function newLayer(kind: Exclude<LayoutKind, 'group'>, bounds: LayoutBounds, source?: string): LayoutLayer {
  return { id: crypto.randomUUID(), kind, ...bounds, fill: ['text', 'line', 'arrow'].includes(kind) ? '#151515' : '#d9e2e5',
    text: 'Text', ...(source ? { source } : {}), ...(kind === 'text' ? { fontSize: 32 } : {}) };
}

type LayerLocation = {
  layer: LayoutLayer; parent: string | null; depth: number; x: number; y: number; locked: boolean; hidden: boolean;
};

export function locateLayer(items: LayoutLayer[], id: string, parent: string | null = null,
  depth = 0, x = 0, y = 0, locked = false, hidden = false): LayerLocation | undefined {
  for (const layer of items) {
    const location = { layer, parent, depth, x, y, locked: locked || !!layer.locked, hidden: hidden || !!layer.hidden };
    if (layer.id === id) return location;
    if (layer.children) {
      const match = locateLayer(layer.children, id, layer.id, depth + 1, x + layer.x, y + layer.y, location.locked, location.hidden);
      if (match) return match;
    }
  }
}

export function updateLayers(items: LayoutLayer[], parent: string | null, action: (items: LayoutLayer[]) => LayoutLayer[]): LayoutLayer[] {
  if (parent === null) return action(items);
  return items.map(layer => {
    if (!layer.children) return layer;
    return { ...layer, children: layer.id === parent ? action(layer.children) : updateLayers(layer.children, parent, action) };
  });
}

export function flattenLayers(items: LayoutLayer[]): LayoutLayer[] {
  return items.flatMap(layer => [layer, ...flattenLayers(layer.children ?? [])]);
}

export function groupBounds(items: LayoutLayer[]): LayoutBounds {
  const artwork = items.filter(item => item.kind !== 'adjustment');
  if (artwork.length) items = artwork;
  const x = Math.min(...items.map(item => item.x));
  const y = Math.min(...items.map(item => item.y));
  const width = Math.max(...items.map(item => item.x + item.width)) - x;
  const height = Math.max(...items.map(item => item.y + item.height)) - y;
  return { x, y, width: limit(width, 1, 8192), height: limit(height, 1, 8192) };
}

export function rotateDelta(x: number, y: number, degrees = 0) {
  const angle = degrees * Math.PI / 180;
  return { x: x * Math.cos(angle) - y * Math.sin(angle), y: x * Math.sin(angle) + y * Math.cos(angle) };
}
