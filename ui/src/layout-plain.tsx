import { useEffect, useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { ArrowDown, ArrowUp, ArrowUpRight, ChevronDown, ChevronRight, Circle, Crop, Eye, EyeOff, Folder, FolderOpen, FolderOutput, Frame, ImagePlus, Layers, Lock, Minus, MousePointer2, Pencil, PenTool, Plus, Scan, Settings2, Shapes, SlidersHorizontal, Square, SquareStack, Star, Trash2, Triangle, Type, Unlock, Video } from 'lucide-react';
import { booleanOperations, layoutCanvasId, validateLayoutFrame, type LayoutBoolean, type LayoutBounds, type LayoutFrame, type LayoutKind, type LayoutLayer, type LayoutPoint } from '../../apps/desktop/layout-artwork.mjs';
import { paintBackground, paintColor, readLayoutPaint, saveLayoutPaint } from '../../apps/desktop/layout-paint.mjs';
import { readLayoutJobs, type LayoutExportJob, type LayoutExportRequest } from '../../apps/desktop/layout-export-config.mjs';
import { emptyCrop, LayoutInspector } from './layout-inspector';
import { LayoutPaintPicker } from './layout-paint-picker';
import { cloneLayer, combineSelection, flattenLayers, frameLimit, groupBounds, layerLimit, layerNames, limit, locateLayer, newFrame, newLayer,
  readCanvasLayers, readLayout, selectionMode, selectionRoots, targetKey, updateLayers, workspaceInk,
  type LayoutTarget, type SelectionMode } from './layout-model';
import { LayoutStage, type DrawingTool, type LayoutStageHandle, type LayoutTool } from './layout-stage';
import { readLayoutGuides, type LayoutGuide } from './layout-alignment';
import { LayoutToolMenu } from './layout-tool-menu';
import { LayoutExportManager, LayoutQuickExport } from './layout-export-panel';
import { importedLayoutSource, LayoutImportPanel, useLayoutImports, type LayoutInput, type LayoutSource } from './layout-import-panel';
import { loadLayoutArtwork, useLayoutArtworkMedia } from './layout-artwork-media';
import { LayoutDockPanel, layoutPanelIds, layoutPanelNames, readLayoutPanels, type FloatingPanelPosition,
  type LayoutPanelId, type LayoutPanelSide } from './layout-panels';
import { measureLayoutText } from './layout-typography';
import { videoFormat } from './video-player';
import type { AssetRef, DataLink } from './project-api';
import type { WorkflowConfig, WorkflowStatus } from './workflow-controls';
import './layout-workspace.css';

const tools = [
  ['select', 'Select', MousePointer2], ['area', 'Select area', Scan],
  ['frame', 'Draw frame', Frame], ['text', 'Text', Type],
] as const;
const primitives = [
  ['rectangle', 'Rectangle'], ['line', 'Line'], ['arrow', 'Arrow'], ['ellipse', 'Ellipse'],
  ['polygon', 'Polygon'], ['star', 'Star'], ['image', 'Image / video'],
] as const;
const icons = { rectangle: Square, ellipse: Circle, line: Minus, arrow: ArrowUpRight, polygon: Triangle, star: Star,
  path: PenTool, text: Type, image: ImagePlus, video: Video, group: Folder,
  adjustment: SlidersHorizontal, boolean: SquareStack };
const panelIcons = { layers: Layers, properties: Settings2, export: FolderOutput, import: FolderOpen, workspace: SlidersHorizontal };

function displayName(layer: LayoutLayer) {
  return layer.name?.trim() || (layer.kind === 'boolean' && layer.operation ? booleanOperations[layer.operation] : layerNames[layer.kind]);
}

function releaseChildren(layer: LayoutLayer, children = layer.children ?? []) {
  return children.map(child => ({ ...child, x: limit(child.x + layer.x, -100000, 100000),
    y: limit(child.y + layer.y, -100000, 100000), hidden: layer.hidden || child.hidden }));
}

function rowTarget(row: HTMLElement): LayoutTarget {
  return { frameId: row.dataset.layoutFrame!, layerId: row.dataset.layoutLayer };
}

type TreeDrag = { pointer: number; x: number; y: number; previous: LayoutTarget[]; mode: SelectionMode; dragging: boolean; copy?: LayoutTarget[] };
export type LayoutSaveHandle = { flush: () => Promise<boolean>; drop: (token: string, client: LayoutPoint) => Promise<void> };

export function LayoutPlain({ projectId, nodeId, config, inputs, importRevision, inputRevision, directoryEpoch, onImport, onAutoMask, busy, visible, status, saveRef, onSave, onRun, onDirty }: {
  projectId: string; nodeId: string; config: WorkflowConfig; inputs: LayoutInput[]; importRevision: string; inputRevision: DataLink[]; directoryEpoch: number;
  onImport: (dropToken?: string) => Promise<AssetRef[] | void> | undefined;
  onAutoMask: (versionId: string) => Promise<AssetRef>; busy: boolean; visible: boolean; status?: WorkflowStatus;
  saveRef: Ref<LayoutSaveHandle>; onSave: (settings: WorkflowConfig) => Promise<boolean>; onRun: (request: LayoutExportRequest) => Promise<void>;
  onDirty: (dirty: boolean) => void;
}) {
  const [frames, setFrames] = useState(() => [...readLayout(config.canvas), readCanvasLayers(config.canvasLayers)]);
  const hasSaved = useRef(typeof config.canvas === 'string');
  const [canvasColor, setCanvasColor] = useState(() => readLayoutPaint(config.canvasColor, '#dadada'));
  const [panelColor, setPanelColor] = useState(() => readLayoutPaint(config.panelColor ?? '#ff55a0', undefined));
  const [accent, setAccent] = useState(() => readLayoutPaint(config.accentColor, '#286355'));
  const [panelBorder, setPanelBorder] = useState(() => readLayoutPaint(config.panelBorderColor ?? '#bababa', undefined));
  const [showRulers, setShowRulers] = useState(config.showRulers !== 0);
  const [guides, setGuides] = useState<LayoutGuide[]>(() => readLayoutGuides(config.guides));
  const [snapping, setSnapping] = useState(config.snapping !== 0);
  const [docks, setDocks] = useState(() => readLayoutPanels(config.panels));
  const [frontPanel, setFrontPanel] = useState<LayoutPanelId>();
  const [jobs, setJobs] = useState<LayoutExportJob[] | undefined>(() => {
    if (config.layoutJobs === undefined) return undefined;
    try { return readLayoutJobs(config.layoutJobs); }
    catch { return []; }
  });
  const boards = useMemo(() => frames.filter(board => board.id !== layoutCanvasId), [frames]);
  const serial = useMemo(() => JSON.stringify(boards), [boards]);
  const canvasLayers = useMemo(() => JSON.stringify(frames.find(board => board.id === layoutCanvasId)?.items ?? []), [frames]);
  const workspace = useMemo(() => ({
    canvas: serial, canvasLayers, canvasColor: saveLayoutPaint(canvasColor), panelColor: panelColor ? saveLayoutPaint(panelColor) : '',
    accentColor: saveLayoutPaint(accent), panelBorderColor: panelBorder ? saveLayoutPaint(panelBorder) : '',
    showRulers: Number(showRulers), guides: JSON.stringify(guides), snapping: Number(snapping), panels: JSON.stringify(docks),
    ...(jobs && { layoutJobs: JSON.stringify(jobs) }),
  }), [serial, canvasLayers, canvasColor, panelColor, accent, panelBorder, showRulers, guides, snapping, docks, jobs]);
  const savedState = useMemo(() => JSON.stringify(workspace), [workspace]);
  const [saved, setSaved] = useState(savedState);
  const [active, setActive] = useState(frames[0].id);
  const [selected, setSelected] = useState<LayoutTarget[]>(() => boards.length ? [{ frameId: boards[0].id }] : []);
  const treeList = useRef<HTMLUListElement>(null);
  const treeAnchor = useRef<string>(undefined);
  const treeDrag = useRef<TreeDrag>(undefined);
  const suppressClick = useRef(false);
  const [rename, setRename] = useState<{ target: LayoutTarget; value: string }>();
  const renameInput = useRef<HTMLInputElement>(null);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const panelId = useId();
  const [importing, setImporting] = useState(false);
  const [masking, setMasking] = useState<string>();
  const [maskStatus, setMaskStatus] = useState<string>();
  const importWork = useRef<Promise<void>>(undefined);
  const stage = useRef<LayoutStageHandle>(null);
  const { catalog: sources, loading: loadingSources, issues: sourceIssues } = useLayoutImports(projectId, nodeId, inputs, importRevision, inputRevision, directoryEpoch);
  const [tool, setTool] = useState<LayoutTool>('select');
  const [source, setSource] = useState('');
  const [saving, setSaving] = useState(false);
  const [renderRequested, setRenderRequested] = useState(false);
  const [failure, setFailure] = useState<{ state: string; message: string }>();
  const openDocks = {
    left: layoutPanelIds.filter(id => docks[id].open && !docks[id].floating && docks[id].side === 'left'),
    right: layoutPanelIds.filter(id => docks[id].open && !docks[id].floating && docks[id].side === 'right'),
  };
  const lastSaved = useRef(saved);
  const pendingSave = useRef<Promise<boolean>>(undefined);
  const draft = { frames, config, workspace, savedState, onSave, onDirty };
  const latestDraft = useRef(draft);
  const dirty = savedState !== saved;
  const saveError = failure?.state === savedState ? failure.message : '';
  const disabled = busy || importing || renderRequested || status?.state === 'running';
  const frame = frames.find(value => value.id === active) ?? frames[0];
  const selectedKeys = new Set(selected.map(targetKey));
  const selectedFrames = boards.filter(board => selectedKeys.has(targetKey({ frameId: board.id }))).map(board => board.id);
  const included = boards.filter(board => board.exportEnabled !== false).length;
  const frameLayers = selected.filter(target => target.frameId === frame.id).flatMap(target => target.layerId ? [target.layerId] : []);
  const picked = frameLayers.flatMap(id => {
    const location = locateLayer(frame.items, id);
    return location ? [location] : [];
  });
  const focused = selected.length === 1 ? picked[0] : undefined;
  const parent = picked[0]?.parent ?? null;
  const container = parent ? locateLayer(frame.items, parent)?.layer : undefined;
  const siblings = container?.children ?? frame.items;
  const index = focused ? siblings.findIndex(layer => layer.id === focused.layer.id) : -1;
  const editable = !disabled && picked.every(value => !value.locked);
  const canGroup = editable && container?.kind !== 'boolean' && picked.length === selected.length && picked.length > 1 &&
    flattenLayers(frame.items).length < layerLimit &&
    picked.every(entry => entry.parent === parent && entry.depth < 9);
  const canCombine = canGroup && picked.length === 2 && picked.every(({ layer }) => !layer.mask && layer.kind !== 'adjustment');
  const canUngroup = editable && container?.kind !== 'boolean' && !!focused?.layer.children;
  const hasRemovableLayers = frames.some(board => selectionRoots(board, selected).length);
  const removable = !disabled && (hasRemovableLayers || selected.some(target => !target.layerId && target.frameId !== layoutCanvasId));
  const panels = panelColor || canvasColor;
  const linked = sources.some(value => value.id === source) ? source : '';
  const usedSources = new Set(frames.flatMap(board => flattenLayers(board.items))
    .filter(layer => layer.kind === 'image' || layer.kind === 'video').map(layer => layer.source));
  const placedSources = sources.filter(value => usedSources.has(value.id));
  const { images, cache: previewCache } = useLayoutArtworkMedia(projectId, nodeId, placedSources);
  useLayoutEffect(() => {
    latestDraft.current = draft;
    onDirty(dirty || importing);
  });

  const autosave = useEffectEvent(() => {
    if (latestDraft.current.savedState !== lastSaved.current) void saveLatest();
  });
  useEffect(() => {
    if (!visible || disabled || !dirty || saving || saveError) return;
    const timer = window.setTimeout(autosave, 280);
    return () => window.clearTimeout(timer);
  }, [visible, disabled, dirty, saving, saveError, savedState]);
  const importLatest = useRef(importMedia);
  useLayoutEffect(() => { importLatest.current = importMedia; });
  useImperativeHandle(saveRef, () => ({
    flush: async () => { await importWork.current; return flush(); },
    drop: (token, client) => importLatest.current(token, client),
  }), []);

  async function maskImage(input: LayoutSource) {
    if (disabled || masking) return;
    setMasking(input.id);
    setMaskStatus('Applying Auto Mask…');
    const target = focused && !focused.locked && focused.layer.source === input.id ? focused.layer.id : undefined;
    try {
      if (!await flush()) throw new Error('Could not save Framework before applying Auto Mask.');
      const generated = importedLayoutSource(nodeId, await onAutoMask(input.asset.versionId));
      if (target) changeLayers(frame.id, new Map([[target, { source: generated.id }]]));
      else {
        setSource(generated.id);
        setTool('image');
      }
      setMaskStatus(generated.asset.name + ' added to Imported.');
    } catch (error) {
      setMaskStatus(error instanceof Error ? error.message : 'Auto Mask failed.');
    } finally {
      setMasking(undefined);
    }
  }

  function importMedia(token?: string, client?: LayoutPoint) {
    if (disabled || importWork.current) return Promise.resolve();
    const point = stage.current?.point(client) ?? { x: 0, y: 0 };
    const board = frames.find(item => item.id === boardAt(point.x, point.y))!;
    setImporting(true);
    const work = (async () => {
      if (!await flush()) return;
      const files = await onImport(token);
      if (!files?.length) return;
      const count = Math.max(0, layerLimit - flattenLayers(board.items).length);
      const added: LayoutLayer[] = [];
      const signal = new AbortController().signal;
      const entries = files.slice(0, count).map(asset => importedLayoutSource(nodeId, asset));
      for (let offset = 0; offset < entries.length; offset += 3) {
        const batch = entries.slice(offset, offset + 3);
        const previews = await Promise.all(batch.map(entry =>
          loadLayoutArtwork(projectId, nodeId, entry, signal).catch(() => undefined)));
        for (const [indexInBatch, entry] of batch.entries()) {
          const { asset } = entry;
          const image = previews[indexInBatch];
          const index = offset + indexInBatch;
          if (image) previewCache.current.set(entry.id, { version: asset.versionId, image });
          const ratio = image?.width && image.height ? image.width / image.height : 1.5;
          const maxWidth = Math.min(320, board.id === layoutCanvasId ? 320 : board.width);
          const maxHeight = Math.min(320, board.id === layoutCanvasId ? 320 : board.height);
          const width = Math.max(1, Math.min(maxWidth, maxHeight * ratio));
          const height = Math.max(1, width / ratio);
          const stagger = index * 24;
          const x = point.x - board.x + stagger;
          const y = point.y - board.y + stagger;
          added.push({ ...newLayer('image', {
            x: board.id === layoutCanvasId ? limit(x, -100000, 100000) : limit(x, 0, Math.max(0, board.width - width)),
            y: board.id === layoutCanvasId ? limit(y, -100000, 100000) : limit(y, 0, Math.max(0, board.height - height)), width, height,
          }, entry.id), name: asset.name });
        }
      }
      if (!added.length) return;
      flushSync(() => {
        setFrames(current => current.map(item => item.id === board.id ? { ...item, items: [...item.items, ...added] } : item));
        select(board.id, added.map(layer => layer.id));
        setTool('select');
      });
    })().finally(() => {
      importWork.current = undefined;
      setImporting(false);
    });
    importWork.current = work;
    return work;
  }

  function changeFrame(id: string, change: Partial<LayoutFrame>) {
    setFrames(current => current.map(value => value.id === id ? { ...value, ...change } : value));
  }
  function changeLayers(id: string, changes: Map<string, Partial<LayoutLayer>>) {
    const update = (items: LayoutLayer[]): LayoutLayer[] => items.map(item => {
      const next = changes.get(item.id);
      if (item.children) return { ...item, ...next, children: update(item.children) };
      if (!next) return item;
      const changed = { ...item, ...next };
      const reflow = item.kind === 'text' && (next.text !== undefined || next.fontSize !== undefined || next.typography !== undefined ||
        item.typography !== undefined && (next.width !== undefined && next.width !== item.width || next.height !== undefined && next.height !== item.height));
      return reflow ? measureLayoutText(changed) : changed;
    });
    setFrames(current => current.map(value => value.id === id ? { ...value, items: update(value.items) } : value));
  }
  function applySelection(targets: LayoutTarget[], activeFrame = targets.at(-1)?.frameId) {
    const nextFrame = targets.length === 1 ? targets[0].frameId : activeFrame;
    if (nextFrame) setActive(nextFrame);
    setSelected(targets);
  }
  function select(id: string, layers: string[] = []) {
    applySelection(layers.length ? layers.map(layerId => ({ frameId: id, layerId })) : [{ frameId: id }], id);
  }
  function showPanel(id: LayoutPanelId, open: boolean) {
    if (open && docks[id].floating) setFrontPanel(id);
    setDocks(current => current[id].open === open ? current : { ...current, [id]: { ...current[id], open } });
  }
  function positionPanel(id: LayoutPanelId, floating: FloatingPanelPosition) {
    setFrontPanel(id);
    setDocks(current => ({ ...current, [id]: { ...current[id], floating } }));
  }
  function panelProps(id: LayoutPanelId) {
    const { side, open, floating } = docks[id];
    const row = openDocks[side].indexOf(id);
    return {
      id: `${panelId}-${id}`, name: layoutPanelNames[id], side, open, row, floating, front: frontPanel === id,
      index: side === 'left' ? row : openDocks[side].length - 1 - row,
      onMove: (destination: LayoutPanelSide) => setDocks(current => ({ ...current, [id]: { open: current[id].open, side: destination } })),
      onFloat: () => positionPanel(id, { x: side === 'left' ? .12 : .88, y: .12 + .18 * layoutPanelIds.indexOf(id) }),
      onPosition: (position: FloatingPanelPosition) => positionPanel(id, position),
      canvasPoint: (client: LayoutPoint) => stage.current?.point(client),
      canvasZoom: () => stage.current?.zoom,
      onRaise: () => setFrontPanel(id),
      onClose: () => {
        document.getElementById(`${panelId}-${id}-toggle`)?.focus({ preventScroll: true });
        showPanel(id, false);
      },
    };
  }
  function panelToggles(side: LayoutPanelSide) {
    return layoutPanelIds.filter(id => docks[id].side === side).map(id => {
      const Icon = panelIcons[id];
      const open = docks[id].open;
      const label = `${open ? 'Hide' : 'Show'} ${layoutPanelNames[id]}`;
      return <button key={id} type="button" className="layout-panel-toggle" id={`${panelId}-${id}-toggle`}
        aria-label={label} title={label} aria-controls={`${panelId}-${id}`} aria-expanded={open}
        onClick={() => showPanel(id, !open)}><Icon size={16}/></button>;
    });
  }
  function treeRows() { return [...(treeList.current?.querySelectorAll<HTMLElement>('[data-layout-frame]') ?? [])]; }

  function selectFromTree(target: LayoutTarget, event: MouseEvent<HTMLButtonElement>) {
    const key = targetKey(target);
    const mode = selectionMode(event);
    if (mode === 'add' && treeAnchor.current) {
      const targets = treeRows().map(rowTarget);
      const start = targets.findIndex(item => targetKey(item) === treeAnchor.current);
      const end = targets.findIndex(item => targetKey(item) === key);
      if (start >= 0 && end >= 0) {
        const range = targets.slice(Math.min(start, end), Math.max(start, end) + 1);
        applySelection(combineSelection(selected, range, mode), target.frameId);
        return;
      }
    }
    treeAnchor.current = key;
    applySelection(combineSelection(selected, [target], mode), target.frameId);
  }
  function dragTree(event: PointerEvent<HTMLUListElement>) {
    const drag = treeDrag.current;
    if (!drag || drag.pointer !== event.pointerId ||
      !drag.dragging && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 4) return;
    if (!drag.dragging) {
      drag.dragging = true;
      suppressClick.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.focus({ preventScroll: true });
    }
    if (drag.copy) return;
    const top = Math.min(drag.y, event.clientY);
    const bottom = Math.max(drag.y, event.clientY);
    const viewport = event.currentTarget.getBoundingClientRect();
    const targets = treeRows().flatMap(row => {
      const rect = row.getBoundingClientRect();
      return Math.max(rect.top, viewport.top) <= bottom && Math.min(rect.bottom, viewport.bottom) > top &&
        rect.bottom > viewport.top && rect.top < viewport.bottom ? [rowTarget(row)] : [];
    });
    const nearest = event.clientY >= drag.y ? targets.at(-1) : targets[0];
    if (targets.length) treeAnchor.current = targetKey(event.clientY >= drag.y ? targets[0] : targets[targets.length - 1]);
    applySelection(combineSelection(drag.previous, targets, drag.mode), nearest?.frameId);
  }

  function startRename(target: LayoutTarget) {
    const board = frames.find(item => item.id === target.frameId);
    if (!board || disabled || !target.layerId && board.id === layoutCanvasId) return;
    const layer = target.layerId ? locateLayer(board.items, target.layerId) : undefined;
    if (target.layerId && (!layer || layer.locked)) return;
    showPanel('layers', true);
    setCollapsed(current => {
      const next = new Set(current);
      if (!layer) return current;
      next.delete(board.id);
      let parent = layer.parent;
      while (parent) {
        next.delete(parent);
        parent = locateLayer(board.items, parent)?.parent ?? null;
      }
      return next;
    });
    treeAnchor.current = targetKey(target);
    applySelection([target], board.id);
    setRename({ target, value: layer ? displayName(layer.layer) : board.name });
  }
  useLayoutEffect(() => {
    const input = renameInput.current;
    if (!input) return;
    input.scrollIntoView({ block: 'nearest' });
    input.focus({ preventScroll: true });
    input.select();
  }, [rename?.target]);

  function finishRename(commit: boolean, restoreFocus = false) {
    if (!rename) return;
    const { target, value } = rename;
    const name = value.trim();
    if (commit && name) {
      if (target.layerId) changeLayers(target.frameId, new Map([[target.layerId, { name }]]));
      else changeFrame(target.frameId, { name });
    }
    setRename(undefined);
    if (restoreFocus) requestAnimationFrame(() => {
      treeRows().find(row => targetKey(rowTarget(row)) === targetKey(target))?.querySelector<HTMLButtonElement>('button.layout-layer-pick')?.focus();
    });
  }
  function toggle(id: string) {
    setCollapsed(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function addFrame(bounds?: LayoutBounds) {
    if (disabled || boards.length >= frameLimit) return;
    const names = new Set(boards.map(value => value.name.trim().toLowerCase()));
    let number = boards.length + 1;
    while (names.has(`frame ${number}`)) number++;
    const added = { ...newFrame(`Frame ${number}`, frame.x, boards.length ? Math.max(...boards.map(value => value.y + value.height)) + 140 : 0), ...bounds };
    added.x = limit(added.x, -100000, 100000);
    added.y = limit(added.y, -100000, 100000);
    setFrames(current => [...current.filter(board => board.id !== layoutCanvasId), added, current.find(board => board.id === layoutCanvasId)!]);
    select(added.id);
    setTool('select');
  }
  function addAdjustment() {
    if (disabled || focused?.locked || container?.kind === 'boolean' || flattenLayers(frame.items).length >= layerLimit) return;
    const layer = newLayer('adjustment', { x: 0, y: 0, width: frame.width, height: frame.height });
    changeFrame(frame.id, { items: updateLayers(frame.items, focused ? parent : null, items => {
      const position = focused ? index + 1 : items.length;
      return [...items.slice(0, position), layer, ...items.slice(position)];
    }) });
    showPanel('layers', true);
    showPanel('properties', true);
    select(frame.id, [layer.id]);
    setTool('select');
  }

  function draw(kind: Exclude<LayoutKind, 'group' | 'adjustment' | 'boolean' | 'video'> | 'frame',
    bounds: LayoutBounds, board?: LayoutFrame, lineUp = false, reverse = false) {
    if (kind === 'frame') { addFrame(bounds); return; }
    if (!board || (kind === 'image' && !linked) || flattenLayers(board.items).length >= layerLimit) return;
    const asset = kind === 'image' ? sources.find(value => value.id === linked)?.asset : undefined;
    const mediaKind = asset && videoFormat(asset.format) ? 'video' : kind;
    const added = newLayer(mediaKind, { ...bounds, x: limit(Math.round(bounds.x - board.x), -100000, 100000),
      y: limit(Math.round(bounds.y - board.y), -100000, 100000) }, kind === 'image' ? linked : undefined);
    if (asset) added.name = asset.name;
    if (kind === 'line' || kind === 'arrow') added.lineUp = lineUp;
    if (kind === 'arrow') added.reverse = reverse;
    changeFrame(board.id, { items: [...board.items, kind === 'text' ? measureLayoutText(added) : added] });
    select(board.id, [added.id]);
    setTool('select');
  }
  function drawPath(board: LayoutFrame, points: LayoutPoint[], closed: boolean, source: DrawingTool) {
    const target = frames.find(value => value.id === board.id);
    if (disabled || !target || flattenLayers(target.items).length >= layerLimit) return;
    const left = Math.min(...points.map(point => point.x));
    const top = Math.min(...points.map(point => point.y));
    const spanX = Math.max(1, Math.max(...points.map(point => point.x)) - left);
    const spanY = Math.max(1, Math.max(...points.map(point => point.y)) - top);
    const layer: LayoutLayer = { ...newLayer('path', { x: limit(left - target.x, -100000, 100000), y: limit(top - target.y, -100000, 100000),
      width: limit(spanX, 1, 8192), height: limit(spanY, 1, 8192) }), closed,
      ...(source === 'pencil' ? { name: 'Pencil' } : {}),
      stroke: { color: '#151515', width: 2 }, points: points.map(point => ({ x: (point.x - left) / spanX, y: (point.y - top) / spanY })) };
    changeFrame(target.id, { items: [...target.items, layer] });
    select(target.id, [layer.id]);
    setTool(source === 'pencil' ? 'pencil' : 'select');
  }
  function reorder(step: -1 | 1) {
    if (!editable || index < 0 || index + step < 0 || index + step >= siblings.length) return;
    const ordered = siblings.slice();
    [ordered[index], ordered[index + step]] = [ordered[index + step], ordered[index]];
    changeFrame(frame.id, { items: updateLayers(frame.items, parent, () => ordered) });
  }
  function group(operation?: LayoutBoolean) {
    if (!(operation ? canCombine : canGroup)) return;
    const chosen = siblings.filter(layer => frameLayers.includes(layer.id));
    const bounds = groupBounds(chosen);
    if (chosen.some(layer => layer.x - bounds.x > 100000 || layer.y - bounds.y > 100000)) return;
    const combined: LayoutLayer = { ...bounds, id: crypto.randomUUID(), kind: operation ? 'boolean' : 'group',
      ...(operation ? { operation } : {}), fill: '#ffffff', text: '',
      children: chosen.map(layer => ({ ...layer, x: layer.x - bounds.x, y: layer.y - bounds.y })) };
    const last = chosen.at(-1)?.id;
    const grouped = siblings.flatMap(layer => layer.id === last ? [combined] : frameLayers.includes(layer.id) ? [] : [layer]);
    changeFrame(frame.id, { items: updateLayers(frame.items, parent, () => grouped) });
    select(frame.id, [combined.id]);
  }
  function ungroup() {
    if (!canUngroup || !focused) return;
    const group = focused.layer;
    const moved = releaseChildren(group);
    changeFrame(frame.id, { items: updateLayers(frame.items, parent, values => values.flatMap(layer => layer.id === group.id ? moved : [layer])) });
    select(frame.id, moved.map(layer => layer.id));
  }

  function boardAt(x: number, y: number) {
    return [...boards].reverse().find(board => x >= board.x && y >= board.y && x <= board.x + board.width && y <= board.y + board.height)?.id ?? layoutCanvasId;
  }

  function duplicate(targets: LayoutTarget[], delta?: LayoutPoint, destination?: string) {
    if (disabled) return;
    const roots = new Set(targets.filter(target => !target.layerId).map(target => target.frameId));
    const next = [...frames];
    const copies: LayoutTarget[] = [];
    const names = new Set(boards.map(board => board.name.trim().toLowerCase()));
    function replace(board: LayoutFrame) { next[next.findIndex(value => value.id === board.id)] = board; }
    for (const board of frames) {
      if (roots.has(board.id)) {
        if (board.id === layoutCanvasId || next.length - 1 >= frameLimit) continue;
        let suffix = ' copy';
        let number = 2;
        while (names.has((board.name.slice(0, 100 - suffix.length) + suffix).toLowerCase())) suffix = ` copy ${number++}`;
        const name = board.name.slice(0, 100 - suffix.length) + suffix;
        names.add(name.toLowerCase());
        const copy = { ...board, id: crypto.randomUUID(), name, items: board.items.map(cloneLayer),
          x: limit(board.x + (delta?.x ?? board.width + 40), -100000, 100000), y: limit(board.y + (delta?.y ?? 0), -100000, 100000) };
        next.splice(next.findIndex(value => value.id === board.id) + 1, 0, copy);
        copies.push({ frameId: copy.id });
        continue;
      }
      for (const layer of selectionRoots(board, targets)) {
        const location = locateLayer(board.items, layer.id)!;
        if (location.parent && locateLayer(board.items, location.parent)?.layer.kind === 'boolean') continue;
        const targetId = delta && !location.parent && layer.kind !== 'adjustment' && !layer.mask
          ? boardAt(board.x + layer.x + delta.x + layer.width / 2, board.y + layer.y + delta.y + layer.height / 2)
          : destination ?? board.id;
        const target = next.find(value => value.id === targetId) ?? board;
        if (flattenLayers(target.items).length + flattenLayers([layer]).length > layerLimit) continue;
        const parentId = target.id === board.id ? location.parent : null;
        const offset = delta ? { x: board.x - target.x, y: board.y - target.y } : { x: 0, y: 0 };
        const copy = { ...cloneLayer(layer), name: displayName(layer).slice(0, 95) + ' copy',
          x: limit(layer.x + (delta?.x ?? (target.id === board.id ? 20 : 0)) + (parentId ? 0 : location.x) + offset.x, -100000, 100000),
          y: limit(layer.y + (delta?.y ?? (target.id === board.id ? 20 : 0)) + (parentId ? 0 : location.y) + offset.y, -100000, 100000) };
        replace({ ...target, items: updateLayers(target.items, parentId, siblings => [...siblings, copy]) });
        copies.push({ frameId: target.id, layerId: copy.id });
      }
    }
    if (!copies.length) return;
    setFrames(next);
    for (const copy of copies) setCollapsed(current => {
      if (!current.has(copy.frameId)) return current;
      const expanded = new Set(current);
      expanded.delete(copy.frameId);
      return expanded;
    });
    applySelection(copies);
  }

  function reparent(moved: { frameId: string; layerId: string; x: number; y: number }[]) {
    const transfers = new Map<string, string>();
    const counts = new Map(frames.map(board => [board.id, flattenLayers(board.items).length]));
    for (const move of moved) {
      const origin = frames.find(board => board.id === move.frameId);
      const layer = origin?.items.find(item => item.id === move.layerId);
      if (!origin || !layer || layer.kind === 'adjustment' || layer.mask) continue;
      const x = origin.x + move.x + layer.width / 2;
      const y = origin.y + move.y + layer.height / 2;
      const destination = boardAt(x, y);
      const size = flattenLayers([layer]).length;
      if (origin.id === destination || (counts.get(destination) ?? 0) + size > layerLimit) continue;
      transfers.set(layer.id, destination);
      counts.set(origin.id, (counts.get(origin.id) ?? 0) - size);
      counts.set(destination, (counts.get(destination) ?? 0) + size);
    }
    if (!transfers.size) return;
    setFrames(current => {
      const incoming = new Map<string, LayoutLayer[]>();
      for (const origin of current) for (const layer of origin.items) {
        const destination = current.find(board => board.id === transfers.get(layer.id));
        if (!destination) continue;
        incoming.set(destination.id, [...(incoming.get(destination.id) ?? []), { ...layer,
          x: limit(origin.x + layer.x - destination.x, -100000, 100000),
          y: limit(origin.y + layer.y - destination.y, -100000, 100000) }]);
      }
      return current.map(board => ({ ...board, items: [...board.items.filter(layer => !transfers.has(layer.id)), ...(incoming.get(board.id) ?? [])] }));
    });
    applySelection(selected.map(target => ({ ...target, frameId: (target.layerId && transfers.get(target.layerId)) || target.frameId })));
  }
  function remove() {
    if (!removable) return;
    const boards = new Set(selected.filter(target => !target.layerId).map(target => target.frameId));
    boards.delete(layoutCanvasId);
    const remaining = frames.filter(board => !boards.has(board.id)).map(board => {
      const roots = new Set(selectionRoots(board, selected).map(layer => layer.id));
      if (!roots.size) return board;
      function prune(items: LayoutLayer[]): LayoutLayer[] {
        return items.flatMap(layer => {
          if (roots.has(layer.id)) return [];
          if (!layer.children) return [layer];
          const children = prune(layer.children);
          return layer.kind === 'boolean' && children.length < 2 ? releaseChildren(layer, children) : [{ ...layer, children }];
        });
      }
      return { ...board, items: prune(board.items) };
    });
    setFrames(remaining);
    applySelection([], (remaining.find(board => board.id === frame.id) ?? remaining[0]).id);
    treeAnchor.current = undefined;
  }
  const deleteSelection = useEffectEvent((event: KeyboardEvent) => {
    const backspace = event.key === 'Backspace' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    if ((event.key !== 'Delete' && !backspace) || event.defaultPrevented || event.isComposing || !visible || !removable ||
      !(event.target instanceof Element) || event.target.closest('input, select, textarea, [contenteditable], [role=menu], [role=dialog], [data-layout-guide], .layout-export-manager, .layout-import-manager')) return;
    if (!event.target.closest('.plain-workbench:has(.layout-plain)') && event.target !== document.body) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) remove();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => deleteSelection(event);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, []);
  function saveLatest() {
    if (pendingSave.current) return pendingSave.current;
    const snapshot = latestDraft.current;
    setSaving(true);
    const write = Promise.resolve().then(async () => {
      for (const board of snapshot.frames) validateLayoutFrame(board);
      const success = await snapshot.onSave({ ...snapshot.config, ...snapshot.workspace });
      if (!success) throw new Error('Could not autosave Framework.');
      lastSaved.current = snapshot.savedState;
      hasSaved.current = true;
      setSaved(snapshot.savedState);
      setFailure(undefined);
      latestDraft.current.onDirty(latestDraft.current.savedState !== snapshot.savedState);
      return true;
    }).catch(error => {
      setFailure({ state: snapshot.savedState, message: error instanceof Error ? error.message : 'Could not autosave Framework.' });
      return false;
    }).finally(() => {
      pendingSave.current = undefined;
      setSaving(false);
    });
    pendingSave.current = write;
    return write;
  }

  async function flush(ensureSaved = false) {
    while (pendingSave.current || latestDraft.current.savedState !== lastSaved.current || (ensureSaved && !hasSaved.current)) {
      if (!await saveLatest()) return false;
    }
    return true;
  }

  async function runExport(request: LayoutExportRequest) {
    setRenderRequested(true);
    try {
      if (await flush(true)) await onRun(request);
    } finally { setRenderRequested(false); }
  }

  function nameControl(target: LayoutTarget, name: string, Icon: typeof Frame, mask = false) {
    const key = targetKey(target);
    if (rename && targetKey(rename.target) === key) {
      return <div className="layout-rename">
        <Icon size={14}/>
        <input ref={renameInput} type="text" aria-label="Rename element" maxLength={100} value={rename.value}
          onChange={event => setRename({ ...rename, value: event.currentTarget.value })} onBlur={() => finishRename(true)}
          onKeyDown={event => {
            if (event.key !== 'Enter' && event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            finishRename(event.key === 'Enter', true);
          }}/>
      </div>;
    }
    return <button type="button" className="layout-layer-pick" aria-pressed={selectedKeys.has(key)}
      onClick={event => selectFromTree(target, event)} onDoubleClick={() => startRename(target)}>
      <Icon size={14}/><span>{name}</span>{mask && <small>Mask</small>}
    </button>;
  }

  function rows(board: LayoutFrame, items: LayoutLayer[], depth: number, ancestorLocked = false) {
    return [...items].reverse().map(layer => {
      const Icon = icons[layer.kind];
      const closed = collapsed.has(layer.id);
      const name = displayName(layer);
      const target = { frameId: board.id, layerId: layer.id };
      const attributes = { 'data-selected': selectedKeys.has(targetKey(target)), 'data-hidden': !!layer.hidden };
      return <li key={layer.id}>
        <div className="layout-layer-row" data-layout-frame={board.id} data-layout-layer={layer.id}
          style={{ paddingInlineStart: 8 + depth * 13 }} {...attributes}>
          {layer.children ? <button className="layout-icon-button" type="button" aria-expanded={!closed} aria-label={`${closed ? 'Expand' : 'Collapse'} ${name}`}
            onClick={() => toggle(layer.id)}>{closed ? <ChevronRight size={13}/> : <ChevronDown size={13}/>}</button> : <span className="layout-indent"/>}
          {nameControl(target, name, Icon, layer.mask)}
          <button className="layout-icon-button layer-visibility" type="button" disabled={disabled || ancestorLocked}
            aria-label={`${layer.hidden ? 'Show' : 'Hide'} ${name}`} title={layer.hidden ? 'Show layer' : 'Hide layer'}
            onClick={() => changeLayers(board.id, new Map([[layer.id, { hidden: !layer.hidden }]]))}>{layer.hidden ? <EyeOff size={14}/> : <Eye size={14}/>}</button>
          <button className="layout-icon-button layer-lock" type="button" disabled={disabled || ancestorLocked}
            aria-label={`${layer.locked ? 'Unlock' : 'Lock'} ${name}`} title={layer.locked ? 'Unlock layer' : 'Lock layer'}
            onClick={() => changeLayers(board.id, new Map([[layer.id, { locked: !layer.locked }]]))}>{layer.locked ? <Lock size={13}/> : <Unlock size={13}/>}</button>
        </div>
        {!closed && layer.children && <ul>{rows(board, layer.children, depth + 1, ancestorLocked || !!layer.locked)}</ul>}
      </li>;
    });
  }

  const layerPanel = <LayoutDockPanel {...panelProps('layers')} className="layout-layers" actions={<button type="button" title="Add frame" aria-label="Add frame"
      className="layout-icon-button" disabled={disabled || boards.length >= frameLimit} onClick={() => addFrame()}><Plus size={16}/></button>}>
      <div className="layout-layer-actions" role="group" aria-label="Layer order and groups">
        <button type="button" title="Raise layer" aria-label="Raise layer" disabled={!editable || index < 0 || index === siblings.length - 1} onClick={() => reorder(1)}><ArrowUp size={15}/></button>
        <button type="button" title="Lower layer" aria-label="Lower layer" disabled={!editable || index < 1} onClick={() => reorder(-1)}><ArrowDown size={15}/></button>
        <button type="button" title="Group selected layers" disabled={!canGroup} onClick={() => group()}>Group</button>
        <button type="button" title={focused?.layer.kind === 'boolean' ? 'Release Boolean operands' : 'Ungroup'}
          aria-label={focused?.layer.kind === 'boolean' ? 'Release Boolean operands' : undefined}
          disabled={!canUngroup} onClick={ungroup}>Ungroup</button>
        <button type="button" title="Delete selection (Delete or Backspace)" aria-label="Delete selection" disabled={!removable} onClick={remove}><Trash2 size={15}/></button>
      </div>
      <ul ref={treeList} className="layout-frame-list" aria-label="Framework elements" tabIndex={-1}
        onPointerDown={event => {
          suppressClick.current = false;
          const target = event.target as Element;
          treeDrag.current = undefined;
          if (!event.isPrimary || event.button !== 0 || target.closest('input, button:not(.layout-layer-pick)')) return;
          const row = target.closest<HTMLElement>('[data-layout-frame]');
          const hit = row && rowTarget(row);
          const copy = event.ctrlKey && hit ? selectedKeys.has(targetKey(hit)) ? selected : [hit] : undefined;
          treeDrag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY,
            previous: selected, mode: selectionMode(event), dragging: false, copy };
        }}
        onPointerMove={event => { if (event.buttons & 1) dragTree(event); }}
        onPointerUp={event => {
          const drag = treeDrag.current;
          if (drag?.dragging && drag.copy) {
            const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-layout-frame]');
            if (row && event.currentTarget.contains(row)) duplicate(drag.copy, undefined, row.dataset.layoutFrame);
          } else if (drag?.dragging) dragTree(event);
          treeDrag.current = undefined;
        }}
        onPointerCancel={() => { treeDrag.current = undefined; }}
        onLostPointerCapture={() => { treeDrag.current = undefined; }}
        onClickCapture={event => {
          if (!suppressClick.current || event.detail === 0) return;
          suppressClick.current = false;
          event.preventDefault();
          event.stopPropagation();
        }}
        onClick={event => {
          if (!(event.target instanceof Element) || event.target.closest('[data-layout-frame]') || selectionMode(event) !== 'replace') return;
          treeAnchor.current = undefined;
          applySelection([]);
        }}>
        {frames.filter(board => board.id !== layoutCanvasId || board.items.length > 0).map(board => <li key={board.id}>
          <div className="layout-frame-row" data-layout-frame={board.id}
            data-selected={selectedKeys.has(targetKey({ frameId: board.id }))}>
            <button type="button" className="layout-icon-button" aria-label={`${collapsed.has(board.id) ? 'Expand' : 'Collapse'} ${board.name || 'Frame'}`}
              aria-expanded={!collapsed.has(board.id)} onClick={() => toggle(board.id)}>{collapsed.has(board.id) ? <ChevronRight size={14}/> : <ChevronDown size={14}/>}</button>
            {board.id === layoutCanvasId ? <span className="layout-canvas-layer-label">Canvas</span> : nameControl({ frameId: board.id }, board.name || 'Frame', Frame)}
          </div>
          {!collapsed.has(board.id) && <ul>{rows(board, board.items, 1)}</ul>}
        </li>)}
      </ul>
    </LayoutDockPanel>;

  return <section className="layout-plain" aria-label="Framework" tabIndex={-1} data-rulers={showRulers} style={{
      '--layout-left-count': openDocks.left.length, '--layout-right-count': openDocks.right.length,
      '--layout-canvas': paintColor(canvasColor), '--layout-canvas-ink': workspaceInk(paintColor(canvasColor)),
      '--layout-panel': paintColor(panels), '--layout-panel-ink': workspaceInk(paintColor(panels)),
      '--layout-canvas-surface': paintBackground(canvasColor), '--layout-panel-surface': paintBackground(panels),
      '--layout-accent': paintBackground(accent), '--layout-accent-ink': workspaceInk(paintColor(accent)),
      '--layout-panel-border': panelBorder ? paintBackground(panelBorder) : undefined,
    } as CSSProperties}>
    <LayoutStage frames={frames} frame={frame} selected={selected} images={images} tool={tool} canDrawMedia={!!linked} blocked={disabled}
      stageRef={stage} dropTarget={visible && !disabled ? nodeId : undefined}
      onDuplicate={duplicate} onReparent={reparent} showRulers={showRulers} guides={guides} onGuides={setGuides} snapping={snapping}
      navigationEnabled={visible} onSelect={applySelection} onRename={startRename} onFrame={changeFrame} onLayers={changeLayers}
      onDraw={draw} onPath={drawPath} onDrawingTool={setTool} top={<>
        <div className="layout-panel-toggles">{panelToggles('left')}</div>
        <div className="layout-topbar-end">
          <div className="layout-publish">
            <LayoutQuickExport projectId={projectId} disabled={disabled} included={included} selected={selectedFrames} run={runExport}/>
            {saving && <output className="workflow-status" data-state="running">Saving Framework…</output>}
            {saveError && <output className="workflow-status" data-state="error" role="alert">{saveError}</output>}
            {status && <output className="workflow-status" data-state={status.state}>{status.detail ?? status.state}</output>}
          </div>
          <div className="layout-panel-toggles">{panelToggles('right')}</div>
        </div>
      </>} tools={stopHand => <>
        {tools.map(([id, label, Icon]) => <button type="button" key={id} title={label} aria-label={label} aria-pressed={tool === id}
          disabled={id !== 'select' && id !== 'area' && (disabled || (id === 'frame' && boards.length >= frameLimit))}
          onClick={() => { stopHand(); setTool(id); }}><Icon size={16}/></button>)}
        <LayoutToolMenu label="Drawing" icon={<PenTool size={15}/>} disabled={disabled} value={tool}
          options={[{ id: 'pen', label: 'Pen', icon: <PenTool size={15}/>, shortcut: 'P' },
            { id: 'pencil', label: 'Pencil', icon: <Pencil size={15}/>, shortcut: 'Shift+P' }]}
          onSelect={id => { stopHand(); setTool(id as DrawingTool); }}/>
        <LayoutToolMenu label="Primitives" icon={<Shapes size={15}/>} disabled={disabled} value={tool}
          options={primitives.map(([id, label]) => {
            const Icon = icons[id];
            return { id, label, icon: <Icon size={15}/>, disabled: id === 'image' && !linked };
          })} onSelect={id => { stopHand(); setTool(id as LayoutTool); }}/>
        <button type="button" title="Add Adjustment Layer" aria-label="Add Adjustment Layer"
          disabled={disabled || !!focused?.locked || container?.kind === 'boolean' || flattenLayers(frame.items).length >= layerLimit}
          onClick={() => { stopHand(); addAdjustment(); }}><SlidersHorizontal size={16}/></button>
        {canCombine && <select aria-label="Combine selected layers" value="" onChange={event => {
          const operation = event.currentTarget.value as LayoutBoolean;
          if (Object.hasOwn(booleanOperations, operation)) {
            event.currentTarget.closest<HTMLElement>('.layout-frame-view')?.focus({ preventScroll: true });
            stopHand();
            group(operation);
          }
        }}>
          <option value="">Combine…</option>
          {Object.entries(booleanOperations).map(([operation, label]) => <option key={operation} value={operation}>{label}</option>)}
        </select>}
        <LayoutToolMenu label="Linked media" icon={<ImagePlus size={15}/>} value={linked || undefined}
          disabled={disabled || sources.length === 0} onSelect={setSource}
          options={[{ id: '', label: 'Clear selection', icon: <Minus size={15}/>, disabled: !linked },
            ...sources.map(({ id, asset }) => ({ id, label: asset.name,
              icon: videoFormat(asset.format) ? <Video size={15}/> : <ImagePlus size={15}/> }))]}/>
        {(focused?.layer.kind === 'image' || focused?.layer.kind === 'video') &&
          <button type="button" title="Crop media" aria-label="Toggle media crop" aria-pressed={!!focused.layer.crop}
          disabled={!editable} onClick={() => changeLayers(frame.id, new Map([[focused.layer.id, { crop: focused.layer.crop ? undefined : { ...emptyCrop } }]]))}>
          <Crop size={16}/></button>}
      </>}>
    {layerPanel}
    <LayoutDockPanel {...panelProps('workspace')} className="layout-properties">
      <div className="layout-property-scroll">
        <div className="layout-workspace-colors">
          <fieldset disabled={disabled}>
            <LayoutPaintPicker label="Canvas color" paint={canvasColor} onChange={setCanvasColor}/>
            <label className="layout-link-color"><input type="checkbox" checked={!panelColor}
              onChange={event => setPanelColor(event.currentTarget.checked ? undefined : canvasColor)}/> Match panels to canvas</label>
            <LayoutPaintPicker label="Panel color" paint={panels} disabled={!panelColor} onChange={setPanelColor}/>
            <LayoutPaintPicker label="Accent color" paint={accent} onChange={setAccent} solidOnly/>
            <LayoutPaintPicker label="Panel border color" paint={panelBorder ?? '#c8c8c2'} onChange={setPanelBorder} solidOnly/>
            {panelBorder && <button type="button" className="layout-border-reset" onClick={() => setPanelBorder(undefined)}>Reset panel border</button>}
            <label><input type="checkbox" checked={showRulers} onChange={event => setShowRulers(event.currentTarget.checked)}/> Show rulers and guides</label>
            <label><input type="checkbox" checked={snapping} onChange={event => setSnapping(event.currentTarget.checked)}/> Snap to objects and guides</label>
          </fieldset>
        </div>
      </div>
    </LayoutDockPanel>
    <LayoutDockPanel {...panelProps('properties')} className="layout-properties">
      <div className="layout-property-scroll">
        {selected.length > 1 ? <p className="layout-selection-count">{selected.length} elements selected</p> :
          (frame.id !== layoutCanvasId || focused) && <LayoutInspector frame={frame} layer={focused?.layer} offset={focused ?? { x: 0, y: 0 }} disabled={disabled || !!focused?.locked}
            booleanOperand={container?.kind === 'boolean'}
            changeFrame={change => changeFrame(frame.id, change)} changeLayer={change => {
              if (focused) changeLayers(frame.id, new Map([[focused.layer.id, change]]));
            }}/>}
      </div>
    </LayoutDockPanel>
    <LayoutDockPanel {...panelProps('export')} className="layout-export-manager">
      <LayoutExportManager projectId={projectId} jobs={jobs ?? []} frames={boards}
        disabled={disabled} status={status} onJobs={setJobs} run={runExport}/>
    </LayoutDockPanel>
    <LayoutDockPanel {...panelProps('import')} className="layout-import-manager">
      <LayoutImportPanel disabled={disabled} catalog={sources} issues={sourceIssues}
        loading={loadingSources} importing={importing} selected={linked}
        masking={masking} maskStatus={maskStatus} onMask={item => void maskImage(item)}
        onImport={() => void importMedia()} onPlace={id => { setSource(id); setTool('image'); }}/>
    </LayoutDockPanel>
    </LayoutStage>
  </section>;
}
