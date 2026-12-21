import { useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type Ref } from 'react';
import { getViewportForBounds, type Viewport } from '@xyflow/react';
import { Crosshair, Hand, Maximize } from 'lucide-react';
import { artworkBounds, layerTransform, layoutCanvasId, layoutLinePath, layoutLinePoints, type LayoutAsset, type LayoutBounds, type LayoutFrame, type LayoutLayer, type LayoutKind } from '../../apps/desktop/layout-artwork.mjs';
import { useCanvasSpaceKey } from './canvas-space-key';
import { CanvasZoom } from './canvas-status-bar';
import { snapLayoutMove, type LayoutGuide, type LayoutSnap } from './layout-alignment';
import { LayoutArtworkView } from './layout-artwork-view';
import { LayoutRulers } from './layout-rulers';
import { ArrowHandle } from './space-arrows';
import { combinedLayoutBounds, combineSelection, layoutExtents, limit, locateLayer, rotateDelta, selectionMode, selectionRoots, targetKey, updateLayers,
  type LayoutTarget, type SelectionMode } from './layout-model';

type Point = { x: number; y: number };
export type LayoutStageHandle = { point: (client?: Point) => Point; zoom: number };
type LayerTool = Exclude<LayoutKind, 'group' | 'path' | 'adjustment' | 'boolean' | 'video'>;
export type DrawingTool = 'pen' | 'pencil';
export type LayoutTool = 'select' | 'area' | 'frame' | DrawingTool | LayerTool;
type ResizeCorner = { x: -1 | 1; y: -1 | 0 | 1 };
const home: Viewport = { x: 0, y: 0, zoom: 1 };
const minZoom = .05;
const maxZoom = 8;
const pathPointLimit = 128;
const pencilBufferLimit = 2048;
type Gesture = { pointer: number; client: Point; origin: Point; zoom: number } & (
  { kind: 'pan'; camera: Viewport } |
  { kind: 'move'; target: LayoutTarget; frames: LayoutFrame[]; layers: { frameId: string; items: LayoutLayer[] }[];
    targets: LayoutTarget[]; copy: boolean; moved: boolean; area: LayoutBounds; alignment: LayoutBounds[] } |
  { kind: 'resize'; frame: LayoutFrame; layer: LayoutLayer; corner: ResizeCorner; point: Point; alignment: LayoutBounds[] } |
  { kind: 'draw'; frame?: LayoutFrame; tool: Exclude<LayoutTool, 'select' | DrawingTool | 'area'>; alignment: LayoutBounds[] } |
  { kind: 'pencil'; frame: LayoutFrame; points: Point[] } |
  { kind: 'marquee'; board?: LayoutFrame; mode: SelectionMode; selection: LayoutTarget[] }
);
function bounds(start: Point, end: Point): LayoutBounds {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    width: limit(Math.abs(end.x - start.x), 1, 8192), height: limit(Math.abs(end.y - start.y), 1, 8192) };
}

function arrowEndpoints(layer: LayoutLayer): [Point, Point] {
  const center = { x: layer.x + layer.width / 2, y: layer.y + layer.height / 2 };
  const world = (point: Point) => {
    const delta = rotateDelta((point.x - center.x) * (layer.flipX ? -1 : 1),
      (point.y - center.y) * (layer.flipY ? -1 : 1), layer.rotation);
    return { x: center.x + delta.x, y: center.y + delta.y };
  };
  const [start, tip] = layoutLinePoints(layer);
  return [world(start), world(tip)];
}

function moveArrowPoint(layer: LayoutLayer, index: number, delta: Point): Partial<LayoutLayer> {
  const points = arrowEndpoints(layer);
  points[index] = { x: points[index].x + delta.x, y: points[index].y + delta.y };
  const [start, tip] = points;
  const local = rotateDelta(tip.x - start.x, tip.y - start.y, -(layer.rotation ?? 0));
  const dx = local.x * (layer.flipX ? -1 : 1);
  const dy = local.y * (layer.flipY ? -1 : 1);
  const width = limit(Math.abs(dx), 1, 8192);
  const height = limit(Math.abs(dy), 1, 8192);
  return { x: limit((start.x + tip.x - width) / 2, -100000, 100000),
    y: limit((start.y + tip.y - height) / 2, -100000, 100000), width, height,
    lineUp: (dx < 0) !== (dy < 0), reverse: dx < 0 };
}

function segmentDistanceSquared(point: Point, start: Point, end: Point) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = dx * dx + dy * dy;
  const fraction = length ? limit(((point.x - start.x) * dx + (point.y - start.y) * dy) / length, 0, 1) : 0;
  return (point.x - start.x - fraction * dx) ** 2 + (point.y - start.y - fraction * dy) ** 2;
}

function simplifyStroke(points: Point[], tolerance: number, maximum: number): Point[] {
  if (points.length < 3) return points;
  // Ramer–Douglas–Peucker in artboard coordinates, with tolerance chosen in screen pixels.
  let result: Point[];
  do {
    const keep = new Set([0, points.length - 1]);
    const remaining = [[0, points.length - 1]];
    const threshold = tolerance ** 2;
    while (remaining.length) {
      const [from, to] = remaining.pop()!;
      let farthest = threshold;
      let split = from;
      for (let index = from + 1; index < to; index++) {
        const distance = segmentDistanceSquared(points[index], points[from], points[to]);
        if (distance > farthest) { split = index; farthest = distance; }
      }
      if (split !== from) {
        keep.add(split);
        remaining.push([from, split], [split, to]);
      }
    }
    result = points.filter((_, index) => keep.has(index));
    tolerance *= 1.6;
  } while (result.length > maximum);
  return result;
}

function encloses(area: LayoutBounds, item: LayoutBounds) {
  return item.x >= area.x && item.y >= area.y && item.x + item.width <= area.x + area.width &&
    item.y + item.height <= area.y + area.height;
}

function marqueeTargets(frames: LayoutFrame[], area: LayoutBounds, startFrame?: LayoutFrame): LayoutTarget[] {
  return frames.flatMap(board => {
    const free = board.id === layoutCanvasId;
    if (!free && board.id !== startFrame?.id && encloses(area, board)) return [{ frameId: board.id }];
    function collect(items: LayoutLayer[], origin: Point): LayoutTarget[] {
      return items.flatMap(layer => {
        if (layer.hidden || layer.locked || layer.kind === 'adjustment') return [];
        const position = { x: origin.x + layer.x, y: origin.y + layer.y };
        const center = { x: position.x + layer.width / 2, y: position.y + layer.height / 2 };
        const corners = [rotateDelta(layer.width / 2, layer.height / 2, layer.rotation),
          rotateDelta(layer.width / 2, -layer.height / 2, layer.rotation)];
        const halfWidth = Math.max(...corners.map(point => Math.abs(point.x)));
        const halfHeight = Math.max(...corners.map(point => Math.abs(point.y)));
        const x = free ? center.x - halfWidth : Math.max(board.x, center.x - halfWidth);
        const y = free ? center.y - halfHeight : Math.max(board.y, center.y - halfHeight);
        const right = free ? center.x + halfWidth : Math.min(board.x + board.width, center.x + halfWidth);
        const bottom = free ? center.y + halfHeight : Math.min(board.y + board.height, center.y + halfHeight);
        if (right > x && bottom > y && encloses(area, { x, y, width: right - x, height: bottom - y })) {
          return [{ frameId: board.id, layerId: layer.id }];
        }
        return layer.children ? collect(layer.children, position) : [];
      });
    }
    return collect(board.items, board);
  });
}

function resized(layer: LayoutLayer, delta: Point, corner: ResizeCorner, keepRatio: boolean): Partial<LayoutLayer> {
  const local = rotateDelta(delta.x, delta.y, -(layer.rotation ?? 0));
  const sx = layer.flipX ? -1 : 1;
  const sy = layer.flipY ? -1 : 1;
  let width = limit(layer.width + local.x * corner.x * sx, 1, 8192);
  let height = limit(layer.height + local.y * corner.y * sy, 1, 8192);
  if (keepRatio && corner.y !== 0) {
    const factorX = width / layer.width;
    const factorY = height / layer.height;
    const scale = limit(Math.abs(factorX - 1) > Math.abs(factorY - 1) ? factorX : factorY,
      Math.max(1 / layer.width, 1 / layer.height), Math.min(8192 / layer.width, 8192 / layer.height));
    width = layer.width * scale;
    height = layer.height * scale;
  }
  const shift = rotateDelta((width - layer.width) * corner.x * sx / 2, (height - layer.height) * corner.y * sy / 2, layer.rotation);
  return { width, height, x: limit(layer.x + (layer.width - width) / 2 + shift.x, -100000, 100000),
    y: limit(layer.y + (layer.height - height) / 2 + shift.y, -100000, 100000) };
}

function alignmentTargets(frames: LayoutFrame[], excluded: LayoutTarget[]) {
  const excludedKeys = new Set(excluded.map(targetKey));
  return frames.flatMap(board => {
    const free = board.id === layoutCanvasId;
    if (excludedKeys.has(targetKey({ frameId: board.id }))) return [];
    const targets: LayoutBounds[] = free ? [] : [board];
    function collect(items: LayoutLayer[], x: number, y: number) {
      for (const layer of items) {
        if (layer.hidden || layer.kind === 'adjustment' || excludedKeys.has(targetKey({ frameId: board.id, layerId: layer.id }))) continue;
        const bounds = artworkBounds({ ...layer, x: layer.x + x, y: layer.y + y });
        targets.push(bounds);
        if (layer.kind === 'group' && layer.children) collect(layer.children, x + layer.x, y + layer.y);
      }
    }
    collect(board.items, board.x, board.y);
    return targets;
  });
}

export function LayoutStage({ frames, frame, selected, images, tool, blocked, canDrawMedia, navigationEnabled, tools, top, children, onSelect, onRename, onFrame, onLayers, onDraw, onPath, onDrawingTool,
  onDuplicate, onReparent, showRulers, guides, onGuides, snapping, stageRef, dropTarget }: {
  frames: LayoutFrame[]; frame: LayoutFrame; selected: LayoutTarget[]; images: ReadonlyMap<string, LayoutAsset>;
  tool: LayoutTool; blocked: boolean; canDrawMedia: boolean; navigationEnabled: boolean;
  tools: (stopHand: () => void) => ReactNode; top: ReactNode; children: ReactNode;
  onSelect: (targets: LayoutTarget[], activeFrame?: string) => void;
  onRename: (target: LayoutTarget) => void;
  onFrame: (id: string, change: Partial<LayoutFrame>) => void;
  onLayers: (id: string, changes: Map<string, Partial<LayoutLayer>>) => void;
  onDraw: (tool: LayerTool | 'frame', bounds: LayoutBounds, frame?: LayoutFrame, lineUp?: boolean, reverse?: boolean) => void;
  onPath: (frame: LayoutFrame, points: Point[], closed: boolean, source: DrawingTool) => void;
  onDrawingTool: (tool: DrawingTool) => void;
  onDuplicate: (targets: LayoutTarget[], delta: Point) => void;
  onReparent: (layers: { frameId: string; layerId: string; x: number; y: number }[]) => void;
  showRulers: boolean; guides: LayoutGuide[]; onGuides: (guides: LayoutGuide[]) => void; snapping: boolean;
  stageRef: Ref<LayoutStageHandle>; dropTarget?: string;
}) {
  const [camera, setCamera] = useState(home);
  const [draggingCanvas, setDraggingCanvas] = useState(false);
  const [draft, setDraft] = useState<LayoutBounds>();
  const [snapMarks, setSnapMarks] = useState<LayoutSnap[]>([]);
  const [pathDraft, setPathDraft] = useState<{ frame: LayoutFrame; points: Point[] }>();
  const [pencilDraft, setPencilDraft] = useState<Point[]>();
  const [arrowDraft, setArrowDraft] = useState<{ frameId: string; id: string; patch: Partial<LayoutLayer> }>();
  const pencilAnimation = useRef(0);
  const canvas = useRef<HTMLDivElement>(null);
  const viewArea = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture>(undefined);
  const { zoom } = camera;
  const freeCanvas = frames.find(board => board.id === layoutCanvasId)!;
  const extents = useMemo(() => layoutExtents(frames), [frames]);

  function visibleArea() {
    const root = canvas.current?.getBoundingClientRect();
    const area = viewArea.current?.getBoundingClientRect();
    if (!root || !area || !area.width || !area.height) return;
    return { x: area.left - root.left, y: area.top - root.top, width: area.width, height: area.height };
  }

  function fitAll() {
    const area = visibleArea();
    if (!area) return;
    if (!extents) { setCamera({ x: area.x + area.width / 2, y: area.y + area.height / 2, zoom: 1 }); return; }
    const fitted = getViewportForBounds(extents, area.width, area.height, minZoom, maxZoom, '96px');
    setCamera({ x: fitted.x + area.x, y: fitted.y + area.y, zoom: fitted.zoom });
  }

  const spaceKey = useCanvasSpaceKey(canvas, navigationEnabled, fitAll, target =>
    target === canvas.current?.closest('.plain-workbench'));
  useLayoutEffect(() => { fitAll(); }, []);

  const drawingKeys = useEffectEvent((event: KeyboardEvent) => {
    if (!navigationEnabled || blocked || gesture.current || event.defaultPrevented || event.repeat || event.isComposing ||
      event.ctrlKey || event.metaKey || event.altKey || (event.code !== 'KeyP' && event.key.toLowerCase() !== 'p')) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest('input, textarea, select, [contenteditable], [role="menu"], [role="dialog"]')) return;
    const root = canvas.current;
    if (!root || !root.contains(target) && target !== root.closest('.plain-workbench')) return;
    event.preventDefault();
    if (spaceKey.hand) spaceKey.toggleHand();
    onDrawingTool(event.shiftKey ? 'pencil' : 'pen');
    root.focus({ preventScroll: true });
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => drawingKeys(event);
    window.addEventListener('keydown', listener);
    return () => {
      window.removeEventListener('keydown', listener);
      cancelAnimationFrame(pencilAnimation.current);
    };
  }, []);
  const lastFrame = useRef(frame.id);
  useLayoutEffect(() => {
    if (lastFrame.current === frame.id || gesture.current) return;
    lastFrame.current = frame.id;
    if (frame.id === layoutCanvasId) return;
    const area = visibleArea();
    if (!area) return;
    setCamera(current => {
      const x = frame.x * current.zoom + current.x;
      const y = frame.y * current.zoom + current.y;
      if (x + frame.width * current.zoom >= area.x && x < area.x + area.width &&
        y + frame.height * current.zoom >= area.y && y < area.y + area.height) return current;
      return { ...current, x: area.x + area.width / 2 - (frame.x + frame.width / 2) * current.zoom,
        y: area.y + area.height / 2 - (frame.y + frame.height / 2) * current.zoom };
    });
  }, [frame]);

  function world(client: Point): Point {
    const rect = canvas.current?.getBoundingClientRect();
    return { x: (client.x - (rect?.left ?? 0) - camera.x) / zoom, y: (client.y - (rect?.top ?? 0) - camera.y) / zoom };
  }

  useImperativeHandle(stageRef, () => ({ zoom, point: client => {
    if (client) return world(client);
    const rect = viewArea.current?.getBoundingClientRect();
    return rect ? world({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) : { x: 0, y: 0 };
  } }));

  function zoomBy(factor: number, client?: Point) {
    const rect = canvas.current?.getBoundingClientRect();
    const area = visibleArea();
    if (!rect || !area) return;
    const x = client ? client.x - rect.left : area.x + area.width / 2;
    const y = client ? client.y - rect.top : area.y + area.height / 2;
    setCamera(current => {
      const next = limit(current.zoom * factor, minZoom, maxZoom);
      if (next === current.zoom) return current;
      const ratio = next / current.zoom;
      return { x: x - (x - current.x) * ratio, y: y - (y - current.y) * ratio, zoom: next };
    });
  }

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (!navigationEnabled || event.altKey ||
        event.target instanceof Element && event.target.closest('.layout-topbar, .layout-bar')) return;
      event.preventDefault();
      spaceKey.cancelTaps();
      if (gesture.current) return;
      if (spaceKey.panning && !event.ctrlKey) {
        const unit = event.deltaMode === 1 ? 20 : 1;
        const horizontal = event.shiftKey && !event.deltaX;
        setCamera(current => ({ ...current, x: current.x - (horizontal ? event.deltaY : event.deltaX) * unit,
          y: current.y - (horizontal ? 0 : event.deltaY) * unit }));
      } else {
        const unit = event.deltaMode === 1 ? .05 : event.deltaMode === 2 ? 1 : .002;
        zoomBy(2 ** (-event.deltaY * unit), { x: event.clientX, y: event.clientY });
      }
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  });

  useEffect(() => { if (tool !== 'pen' || blocked) setPathDraft(undefined); }, [tool, blocked]);

  function finishPath(closed: boolean) {
    if (pathDraft && pathDraft.points.length >= 2) onPath(pathDraft.frame, pathDraft.points, closed, 'pen');
    setPathDraft(undefined);
  }

  function resetPencil() {
    cancelAnimationFrame(pencilAnimation.current);
    pencilAnimation.current = 0;
    setPencilDraft(undefined);
  }

  function drawPencil(action: Extract<Gesture, { kind: 'pencil' }>, event: PointerEvent<SVGSVGElement>, finished: boolean) {
    const { frame: board, zoom, origin, client } = action;
    const samples = finished ? [event.nativeEvent] : event.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const sample of samples.length ? samples : [event.nativeEvent]) {
      const point = {
        x: board.id === layoutCanvasId ? origin.x + (sample.clientX - client.x) / zoom
          : limit(origin.x + (sample.clientX - client.x) / zoom, board.x, board.x + board.width),
        y: board.id === layoutCanvasId ? origin.y + (sample.clientY - client.y) / zoom
          : limit(origin.y + (sample.clientY - client.y) / zoom, board.y, board.y + board.height),
      };
      const previous = action.points[action.points.length - 1];
      if (Math.hypot(point.x - previous.x, point.y - previous.y) * zoom < (finished ? .01 : 1)) continue;
      action.points.push(point);
    }
    if (finished) {
      resetPencil();
      if (!blocked && navigationEnabled && action.points.length > 1) {
        onPath(board, simplifyStroke(action.points, .75 / zoom, pathPointLimit), false, 'pencil');
      }
      return;
    }
    if (action.points.length >= pencilBufferLimit) action.points = simplifyStroke(action.points, .5 / zoom, pencilBufferLimit / 2);
    if (!pencilAnimation.current) pencilAnimation.current = requestAnimationFrame(() => {
      pencilAnimation.current = 0;
      setPencilDraft([...action.points]);
    });
  }

  function start(event: PointerEvent<SVGSVGElement>) {
    if (!navigationEnabled || gesture.current || event.button < 0 || event.button > 2) return;
    spaceKey.cancelTaps();
    const target = event.target as Element;
    const client = { x: event.clientX, y: event.clientY };
    const origin = world(client);
    const base = { pointer: event.pointerId, client, origin, zoom };
    const owner = target.closest('[data-frame-id], [data-canvas-layer-owner]');
    const layerId = target.closest('[data-layout-layer]')?.getAttribute('data-layout-layer') ?? undefined;
    const targetFrame = owner?.hasAttribute('data-canvas-layer-owner') ? freeCanvas
      : frames.find(value => value.id === owner?.getAttribute('data-frame-id'));
    const drawBoard = targetFrame ?? freeCanvas;
    if (event.button !== 0 || spaceKey.panning) {
      gesture.current = { ...base, kind: 'pan', camera };
      setDraggingCanvas(true);
    } else if (tool === 'pencil' && !blocked) {
      if (drawBoard.id !== layoutCanvasId && (origin.x < drawBoard.x || origin.y < drawBoard.y ||
        origin.x > drawBoard.x + drawBoard.width || origin.y > drawBoard.y + drawBoard.height)) return;
      gesture.current = { ...base, kind: 'pencil', frame: drawBoard, points: [origin] };
    } else if (tool === 'pen' && !blocked) {
      const board = pathDraft?.frame ?? drawBoard;
      const points = pathDraft?.points ?? [];
      if (points.length > 2 && Math.hypot(points[0].x - origin.x, points[0].y - origin.y) * zoom <= 8) {
        finishPath(true);
      } else if (points.length < pathPointLimit) {
        onSelect(board.id === layoutCanvasId ? [] : [{ frameId: board.id }], board.id);
        setPathDraft({ frame: board, points: [...points, origin] });
      }
      event.preventDefault();
      return;
    } else if (!blocked && tool !== 'select' && tool !== 'pen' && tool !== 'pencil' && tool !== 'area') {
      if (tool === 'image' && !canDrawMedia) return;
      const board = tool === 'frame' ? undefined : drawBoard;
      if (board) onSelect(board.id === layoutCanvasId ? [] : [{ frameId: board.id }], board.id);
      gesture.current = { ...base, kind: 'draw', frame: board, tool, alignment: snapping ? alignmentTargets(frames, []) : [] };
    } else {
      const mode = selectionMode(event);
      const frameHit = targetFrame && targetFrame.id !== layoutCanvasId && (event.ctrlKey || target.hasAttribute('data-frame-label') ||
        selected.some(item => item.frameId === targetFrame.id && !item.layerId));
      if (tool === 'area' || !targetFrame || !layerId && !frameHit) {
        gesture.current = { ...base, kind: 'marquee', board: targetFrame, mode, selection: selected };
      } else {
        const hit = { frameId: targetFrame.id, layerId };
        const location = layerId ? locateLayer(targetFrame.items, layerId) : undefined;
        const alreadySelected = selected.some(item => targetKey(item) === targetKey(hit));
        const copy = event.ctrlKey && !blocked && !location?.locked;
        const dragSelection = copy ? alreadySelected ? selected : [hit] : undefined;
        const next = mode === 'replace' && alreadySelected ? selected : combineSelection(selected, [hit], mode);
        if (!copy) onSelect(next, targetFrame.id);
        if (blocked || !copy && mode !== 'replace' || location?.locked) return;
        const handle = target.getAttribute('data-resize');
        if (handle && location && !copy) {
          const { layer } = location;
          const corner: ResizeCorner = { x: handle.includes('w') ? -1 : 1, y: handle.includes('n') ? -1 : handle.includes('s') ? 1 : 0 };
          const point = { x: targetFrame.x + location.x + layer.x + (corner.x > 0 ? layer.width : 0),
            y: targetFrame.y + location.y + layer.y + (corner.y + 1) * layer.height / 2 };
          gesture.current = { ...base, kind: 'resize', frame: targetFrame, layer, point, corner,
            alignment: snapping ? alignmentTargets(frames, [hit]) : [] };
        }
        else {
          const targets = dragSelection ?? next;
          const boards = frames.filter(board => board.id !== layoutCanvasId && targets.some(item => item.frameId === board.id && !item.layerId));
          const layers = frames.filter(board => !boards.includes(board)).flatMap(board => {
            const items = selectionRoots(board, targets).filter(layer => layer.kind !== 'adjustment');
            return items.length ? [{ frameId: board.id, items }] : [];
          });
          const areas = [...boards, ...layers.flatMap(entry => {
            const board = frames.find(value => value.id === entry.frameId)!;
            return entry.items.map(layer => {
              const parent = locateLayer(board.items, layer.id)!;
              return artworkBounds({ ...layer, x: board.x + parent.x + layer.x, y: board.y + parent.y + layer.y });
            });
          })];
          if (!areas.length) return;
          gesture.current = { ...base, kind: 'move', target: hit, frames: boards, layers, targets, copy, moved: false,
            area: combinedLayoutBounds(areas), alignment: alignmentTargets(frames, targets) };
        }
      }
    }
    if (gesture.current) {
      event.preventDefault();
      if (gesture.current.kind !== 'move' || gesture.current.copy) event.currentTarget.setPointerCapture(event.pointerId);
    }
  }

  function move(event: PointerEvent<SVGSVGElement>, finished: boolean) {
    const action = gesture.current;
    if (!action || action.pointer !== event.pointerId) return;
    const dx = event.clientX - action.client.x;
    const dy = event.clientY - action.client.y;
    let delta = { x: dx / action.zoom, y: dy / action.zoom };
    const visibleGuides = showRulers ? guides : [];
    const small = Math.hypot(dx, dy) < 4;
    if (action.kind === 'pan') {
      setCamera({ ...action.camera, x: action.camera.x + dx, y: action.camera.y + dy });
    } else if (action.kind === 'pencil') {
      drawPencil(action, event, finished);
    } else if (action.kind === 'marquee') {
      const area = { x: action.origin.x + Math.min(0, delta.x), y: action.origin.y + Math.min(0, delta.y),
        width: Math.abs(delta.x), height: Math.abs(delta.y) };
      if (!finished) { setDraft(small ? undefined : area); return; }
      const targets = small ? action.board ? [{ frameId: action.board.id }] : [] : marqueeTargets(frames, area, action.board);
      setDraft(undefined);
      onSelect(combineSelection(action.selection, targets, action.mode), targets.at(-1)?.frameId);
    } else if (action.kind === 'draw') {
      if (event.shiftKey) {
        const size = Math.max(Math.abs(delta.x), Math.abs(delta.y));
        delta = { x: delta.x < 0 ? -size : size, y: delta.y < 0 ? -size : size };
        setSnapMarks([]);
      } else if (snapping && !small) {
        const snap = snapLayoutMove({ ...action.origin, width: 0, height: 0 }, delta, action.alignment, visibleGuides, action.zoom);
        delta = snap.delta;
        setSnapMarks(finished ? [] : snap.marks);
      }
      const end = { x: action.origin.x + delta.x, y: action.origin.y + delta.y };
      const area = bounds(action.origin, end);
      if (event.shiftKey) area.height = area.width = limit(Math.abs(delta.x), 1, 8192);
      if (!finished) { setDraft(area); return; }
      setDraft(undefined);
      const placement = small ? { ...area, width: action.tool === 'frame' ? 640 : 240,
        height: event.shiftKey ? action.tool === 'frame' ? 640 : 240 : action.tool === 'frame' ? 420 : action.tool === 'text' ? 80 : 160 } : area;
      onDraw(action.tool, placement, action.frame, (delta.x < 0) !== (delta.y < 0), delta.x < 0 || delta.x === 0 && delta.y < 0);
    } else if (action.kind === 'move') {
      if (action.moved || !small) {
        const snap = snapping ? snapLayoutMove(action.area, delta, action.alignment, visibleGuides, action.zoom) : undefined;
        delta = snap?.delta ?? delta;
        setSnapMarks(finished ? [] : snap?.marks ?? []);
        const position = (item: Point) => ({
          x: limit(item.x + (snap?.marks.some(mark => mark.axis === 'x') ? delta.x : Math.round(delta.x)), -100000, 100000),
          y: limit(item.y + (snap?.marks.some(mark => mark.axis === 'y') ? delta.y : Math.round(delta.y)), -100000, 100000),
        });
        if (!finished && !action.moved) event.currentTarget.setPointerCapture(event.pointerId);
        action.moved = true;
        if (action.copy) {
          if (finished) {
            setDraft(undefined);
            onDuplicate(action.targets, delta);
          } else setDraft({ ...action.area, ...position(action.area) });
        } else {
          for (const board of action.frames) onFrame(board.id, position(board));
          for (const entry of action.layers) onLayers(entry.frameId, new Map(entry.items.map(layer => [layer.id, position(layer)])));
          if (finished) onReparent(action.layers.flatMap(entry => entry.items.map(layer =>
            ({ frameId: entry.frameId, layerId: layer.id, ...position(layer) }))));
        }
      } else if (finished) onSelect(action.copy ? combineSelection(selected, [action.target], 'toggle') : [action.target], action.target.frameId);
    } else if (Math.abs(dx) + Math.abs(dy) > 0) {
      const keepRatio = event.shiftKey || !!action.layer.aspectLocked;
      if (snapping && !keepRatio && !(action.layer.rotation ?? 0) && !action.layer.flipX && !action.layer.flipY) {
        const snap = snapLayoutMove({ ...action.point, width: 0, height: 0 }, delta, action.alignment, visibleGuides, action.zoom);
        delta = { x: snap.delta.x, y: action.corner.y ? snap.delta.y : delta.y };
        setSnapMarks(finished ? [] : snap.marks.filter(mark => mark.axis === 'x' || action.corner.y !== 0));
      } else setSnapMarks([]);
      onLayers(action.frame.id, new Map([[action.layer.id,
        resized(action.layer, delta, action.corner, keepRatio)]]));
    }
    if (finished) gesture.current = undefined;
  }

  return <div className="layout-stage" style={{ '--layout-camera-x': `${camera.x}px`, '--layout-camera-y': `${camera.y}px`,
    '--layout-camera-zoom': zoom } as CSSProperties}>
    <div ref={viewArea} className="layout-visible-area" aria-hidden="true" />
    <div ref={canvas} className="layout-frame-view" aria-label="Framework canvas" tabIndex={0}
      data-tool={spaceKey.panning || draggingCanvas ? 'hand' : tool} data-panning={draggingCanvas}
      onContextMenu={event => event.preventDefault()} onKeyDown={event => {
        if (event.key === 'Escape' && gesture.current?.kind === 'pencil') {
          event.preventDefault(); event.stopPropagation();
          gesture.current = undefined;
          resetPencil();
          return;
        }
        if (pathDraft && (event.key === 'Enter' || event.key === 'Escape')) {
          event.preventDefault(); event.stopPropagation();
          if (event.key === 'Enter') finishPath(false); else setPathDraft(undefined);
        }
      }}>
      <svg aria-label="Artboards" data-forge-file-drop={dropTarget} data-forge-layout-drop={dropTarget ? '' : undefined}
        onPointerDown={event => { canvas.current?.focus({ preventScroll: true }); start(event); }}
        onPointerMove={event => move(event, false)} onPointerUp={event => move(event, true)}
        onPointerLeave={() => { if (gesture.current?.kind === 'move' && !gesture.current.moved) gesture.current = undefined; }}
        onPointerCancel={() => { gesture.current = undefined; resetPencil(); }}
        onDoubleClick={event => {
          if (tool !== 'select' || blocked || spaceKey.panning || !(event.target instanceof Element)) return;
          const owner = event.target.closest('[data-frame-id], [data-canvas-layer-owner]');
          const frameId = owner?.hasAttribute('data-canvas-layer-owner') ? layoutCanvasId : owner?.getAttribute('data-frame-id');
          const layerId = event.target.closest('[data-layout-layer]')?.getAttribute('data-layout-layer') ?? undefined;
          if (frameId && (layerId || event.target.hasAttribute('data-frame-label'))) onRename({ frameId, layerId });
        }}
        onLostPointerCapture={() => { gesture.current = undefined; setDraggingCanvas(false); setDraft(undefined); setSnapMarks([]); resetPencil(); }}>
        <g className="layout-world" transform={`translate(${camera.x} ${camera.y}) scale(${zoom})`}>
        {frames.filter(board => board.id !== layoutCanvasId || board.items.length).map(board => {
          const draft = arrowDraft?.frameId === board.id ? arrowDraft : undefined;
          const location = draft && locateLayer(board.items, draft.id);
          const preview = draft && location ? { ...board, items: updateLayers(board.items, location.parent,
            items => items.map(layer => layer.id === draft.id ? { ...layer, ...draft.patch } : layer)) } : board;
          return <g key={board.id}
          data-frame-id={board.id !== layoutCanvasId ? board.id : undefined} data-canvas-layer-owner={board.id === layoutCanvasId || undefined}
          transform={`translate(${board.x} ${board.y})`}>
          <LayoutArtworkView frame={preview} images={images} edit labelSize={12 / zoom}
            active={selected.some(item => item.frameId === board.id && !item.layerId)}/>
          {selected.filter(item => item.frameId === board.id && item.layerId).map(({ layerId }) => {
            const id = layerId!;
            const location = locateLayer(board.items, id);
            if (!location || location.hidden || location.layer.kind === 'adjustment') return null;
            const { layer } = location;
            const editable = !location.locked && !blocked && !spaceKey.panning && tool === 'select' && selected.length === 1;
            if (layer.kind === 'arrow') {
              const drawn = draft?.id === id ? { ...layer, ...draft.patch } : layer;
              return <g key={id} data-layout-layer={id} transform={`translate(${location.x} ${location.y})`} className="layout-arrow-edit">
                <path className="layout-layer-outline" transform={layerTransform(drawn)} d={layoutLinePath(drawn)} />
                {editable && arrowEndpoints(drawn).map((point, index) => <ArrowHandle key={index} point={point}
                  index={index} count={2} zoom={zoom}
                  onDraft={delta => setArrowDraft(delta && { frameId: board.id, id, patch: moveArrowPoint(layer, index, delta) })}
                  onEdit={(_, delta) => onLayers(board.id, new Map([[id, moveArrowPoint(layer, index, delta)]]))} />)}
              </g>;
            }
            const container = layer.kind === 'group' || layer.kind === 'boolean';
            const corners = [['nw', layer.x, layer.y], ['ne', layer.x + layer.width, layer.y],
              ['sw', layer.x, layer.y + layer.height], ['se', layer.x + layer.width, layer.y + layer.height]] as const;
            const sizing = layer.kind === 'text' ? layer.typography?.sizing : undefined;
            const handles = sizing === 'auto-width' ? [] : sizing === 'auto-height' ?
              [['w', layer.x, layer.y + layer.height / 2], ['e', layer.x + layer.width, layer.y + layer.height / 2]] as const : corners;
            return <g key={id} data-layout-layer={id} transform={`translate(${location.x} ${location.y}) ${container ? '' : layerTransform(layer)}`}>
              {layer.kind === 'line'
                ? <path className="layout-layer-outline" d={layoutLinePath(layer)}/>
                : <rect className="layout-layer-outline" data-group={container} x={layer.x} y={layer.y} width={layer.width} height={layer.height}/>}
              {!location.locked && !blocked && selected.length === 1 && !container && handles.map(([key, x, y]) =>
                <rect key={key} className="layout-resize-handle" data-resize={key} x={x - 4 / zoom} y={y - 4 / zoom} width={8 / zoom} height={8 / zoom}/>)}
            </g>;
          })}
        </g>; })}
        {draft && <rect className="layout-gesture-outline" {...draft}/>}
        {snapMarks.map(({ axis, position, start, end, gaps }) => <g key={axis} className="layout-snap-mark" data-snap-axis={axis}>
          {gaps ? gaps.map(gap => <g key={gap.start}>
            {axis === 'x' ? <line x1={gap.start} x2={gap.end} y1={gap.cross} y2={gap.cross}/>
              : <line x1={gap.cross} x2={gap.cross} y1={gap.start} y2={gap.end}/>}
            <text x={axis === 'x' ? (gap.start + gap.end) / 2 : gap.cross + 8 / zoom}
              y={axis === 'y' ? (gap.start + gap.end) / 2 : gap.cross - 5 / zoom} fontSize={11 / zoom}>{Math.round(gap.end - gap.start)}</text>
          </g>) : axis === 'x' ? <line x1={position} x2={position} y1={start - 18 / zoom} y2={end + 18 / zoom}/>
            : <line x1={start - 18 / zoom} x2={end + 18 / zoom} y1={position} y2={position}/>}
        </g>)}
        {pencilDraft && <polyline className="layout-pen-outline" data-pencil-draft="" pointerEvents="none"
          points={pencilDraft.map(point => `${point.x},${point.y}`).join(' ')}/>}
        {pathDraft && <g pointerEvents="none">
          <polyline className="layout-pen-outline" points={pathDraft.points.map(point => `${point.x},${point.y}`).join(' ')}/>
          {pathDraft.points.map((point, index) => <circle key={index} className="layout-resize-handle" cx={point.x} cy={point.y} r={3 / zoom}/>)}
        </g>}
        </g>
      </svg>
      {showRulers && <LayoutRulers camera={camera} guides={guides} blocked={blocked || spaceKey.panning} onChange={onGuides}/>}
      <div className="layout-topbar">{top}</div>
      <div className="layout-bar">
        <div className="tools layout-tools" aria-label="Framework tools" role="toolbar" onClick={event => {
          if (event.detail > 0 && event.target instanceof Element && !event.target.closest('select, .layout-tool-menu')) canvas.current?.focus({ preventScroll: true });
        }}>
          <button type="button" aria-label="Pan canvas" title="Pan canvas (Space)" aria-pressed={spaceKey.hand}
            onClick={spaceKey.toggleHand}><Hand size={15}/></button>
          <button type="button" aria-label="Fit all" title="Fit all (Space × 2)" onClick={fitAll}><Maximize size={15}/></button>
          <button type="button" aria-label="Reset view" title="Reset view" onClick={() => setCamera(home)}><Crosshair size={15}/></button>
          {tools(() => { if (spaceKey.hand) spaceKey.toggleHand(); })}
        </div>
        <div className="layout-zoom" aria-label="Canvas zoom">
          <CanvasZoom zoom={zoom} onZoomOut={() => zoomBy(1 / 1.2)} onZoomIn={() => zoomBy(1.2)}/>
        </div>
      </div>
    </div>
    {children}
  </div>;
}
