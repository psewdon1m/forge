import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, SelectionMode, applyNodeChanges, getViewportForBounds,
  useReactFlow, useStore, useUpdateNodeInternals, type Connection, type Edge, type Node, type NodeChange, type NodeProps } from '@xyflow/react';
import { Activity, AlignJustify, AudioLines, ChartNoAxesColumn, ArrowDownToLine, ArrowRight, ArrowUpRight, Circle, CircleDot, ClipboardPaste, Combine, Contrast, Copy, Crop as CropIcon, Crosshair, Diamond, Droplets, FileText, Frame, Grid2X2, Hand, Image as ImageIcon, Save,
  Layers2, ListChecks, Maximize, Move, Network, PaintBucket, Palette, Plus, RotateCcw, RotateCw, Scissors, SlidersHorizontal, Spline, Split, Square, SunMoon, Trash2, Type } from 'lucide-react';
import { AgentViewport, type Preview } from '../../ui/src/agent-viewport';
import { cloneSchemeGraph, schematicClipboardPrefix as prefix, spaceToSchematic } from '../../ui/src/canvas-clipboard';
import { decodeSpaceClipboard } from '../../ui/src/space-clipboard';
import { CanvasStatusBar } from '../../ui/src/canvas-status-bar';
import { CanvasTextCard, InlineEditingContext, SpacePort, CanvasPreviewContext } from '../../ui/src/canvas-text-card';
import { CanvasCopyPreview, useCanvasCopyDrag } from '../../ui/src/canvas-copy-drag';
import { resizeDimension, useCardResize } from '../../ui/src/card-resize';
import type { Command } from '../../ui/src/project-chrome';
import type { PipelineTemplates } from '../../ui/src/templates';
import { defaultGradeSettings, defaultProcessingControls, defaultRawDevelop, GradeInspector, ProcessingInspector, RawInspector, type GradeKind } from '../../ui/src/pipeline-inspectors';
import type { PipelineComponentId, PipelineComponentSettings, PipelineInverseMatrix, PipelineSourceInfo, AssetRef, AssetSelection, ChecklistItem, EditorCrop, EditorFrame, EditorInputPort, EditorMaskKind, EditorRgbaMask, EditorText,
  ProjectGroup, ProjectGroupFrame, ProjectNodeSize, ProjectPosition, ProjectViewport, SchemeConnection, SchemeDocument, SchemeElement, SchemeGraph, SpaceColor } from '../../ui/src/project-api';
import { SpaceProjectResources } from '../../ui/src/project-resources';
import { useDesktopPreferences } from '../../ui/src/use-settings';
import { pipelineNodeHelp } from '../../ui/src/documentation-application';
import { ArrowDraft, ArrowPath, EditableArrowPath, arrowInstruction, completeArrow, finishArrow, type ArrowDrawing, type ArrowKind, type ArrowPointEdit } from '../../ui/src/space-arrows';
import { arrowBox, arrowPoints, center, FigureGeometry, isFigure, noteValues, rotate, schemeBounds, schemeLabels } from '../../ui/src/scheme-canvas';
import { SpaceCommandMenu, SpaceMinimap, spaceColors } from '../../ui/src/space-navigation';
import { enclosingGroupFrame, offsetGroup, SpaceGroupDraw } from '../../ui/src/space-groups';
import { reconcileGroupMembers } from '../../ui/src/group-membership';
import { useCanvasSpaceKey } from '../../ui/src/canvas-space-key';
import { useSpacePreviewVisibility } from '../../ui/src/space-preview-visibility';
import { CanvasFilePreview } from '../../ui/src/canvas-file-preview';
import { compatibleJunctions, defaultFrame, downstreamImageNodes, editorCanvasSources, editorEndpointSize, editorImportSize, editorRenderRevisions,
  editorImageOutput, editorInputPort, editorInputPorts, editorInspectorMinimum, editorInspectorSize, editorViewMinimum,
  editorViewSize, hasInitialEditorView, pipelineChannelHandles, pipelineColorChannel, pipelineColorChannels, pipelineJunctionLabels,
  pipelineMediaPort, pipelineMediaPorts, pipelinePortTypes, pipelineSourceType,
  resolvedPipelineLinks, type EditorCanvasPath, type EditorImages, type EditorImageSource } from '../../ui/src/editor-graph';
import { EditorLivePreview } from '../../ui/src/editor-live-preview';
import { acquireEditorAsset, usePipelineView } from '../../ui/src/pipeline-view';
import { BackgroundInspector, FrameInspector, defaultBackground } from '../../ui/src/editor-inspector';
import { TransformHandle, TransformInspector, defaultTransform } from '../../ui/src/editor-transform';
import { MergeInspector, defaultMerge } from '../../ui/src/editor-merge';
import { TextInspector, defaultEditorText } from '../../ui/src/editor-text';
import { CorrectorInspector, defaultCorrector } from '../../ui/src/editor-corrector';
import { CurvesInspector, defaultCurves } from '../../ui/src/editor-curves';
import { ContrastInspector, defaultContrast } from '../../ui/src/editor-contrast';
import { BlurInspector, defaultBlur } from '../../ui/src/editor-blur';
import { defaultLens, LensGrid, LensInspector, type EditorLens } from '../../ui/src/editor-lens';
import { ShapeMaskInspector, defaultShapeMask, maskIcons, maskKinds, maskNames } from '../../ui/src/editor-shape-mask';
import { EditorRgbaChannels } from '../../ui/src/editor-rgba-channels';
import { comparisonSource, scopeKind, type ScopeKind } from '../../ui/src/data-links';
import { loadScopePixels, type ScopeBufferSource } from '../../ui/src/scope-media';
import { SpaceScope } from '../../ui/src/space-scopes';
import { SpaceAudioScope, audioScopeKind, type AudioScopeKind } from '../../ui/src/space-audio-scopes';
import { audioScopeFormat } from '../../ui/src/audio-scope-media';
import { ComponentInspector, componentIds, defaultComponent } from '../../ui/src/pipeline-component-inspector';
import { PipelineViewer, type PipelineViewerInput } from '../../ui/src/pipeline-viewer';
import { EditorMediaFrame } from '../../ui/src/live-editor-framing';
import type { MediaAdjustments } from '../../ui/src/live-editor';
import { videoFormat } from '../../ui/src/video-player';
import { FileViewer } from '../../ui/src/file-viewer';
import { formatBytes } from '../../ui/src/byte-size';
import { imageFormat } from '../../ui/src/data-links';

type Figure = 'rectangle' | 'ellipse' | 'diamond';
type SingletonImageKind = 'import' | 'export' | 'frame';
type EditorImageKind = SingletonImageKind | ScopeKind | AudioScopeKind | 'view' | 'crop' | 'background' | 'transform' | 'merge' | 'editorText' | 'corrector' | 'curves' | 'contrast' | 'blur' | 'lens' | 'shapeMask' | 'channels' | 'inverseMatrix' | 'invert' | GradeKind | 'processingControls' | 'rawDevelop' | 'exrSlicer' | 'autoMask' | 'selectObject' | 'parallax' | 'junction';
type InspectorSettings = Pick<SchemeElement, 'background' | 'frame' | 'transform' | 'crop' | 'merge' | 'corrector' | 'curves' | 'contrast' | 'blur' | 'lens' | 'shapeMask' | 'channels' | 'chroma' | 'premultipliedAlpha' | 'inverseMatrix' | 'grade' | 'controls' | 'rawDevelop' | 'delivery' | 'component' | 'exposure'> & { editorText?: Partial<EditorText> };
type ImageDisplay = { src?: string; error?: string };
type CanvasArrow = ArrowDrawing & { from?: string; to?: string; pointer: ProjectPosition };
type Drawing = { kind: Figure } | CanvasArrow;
type ShapeNode = Node<{ element: SchemeElement; arrow?: ArrowDrawing; points?: ProjectPosition[]; group?: ProjectGroup }, 'schemeShape'>;
type DropPort = { nodeId: string; handle: string; direction: 'source' | 'target' };
type Popup = { screen: ProjectPosition; mode: 'context' | 'objects' | 'selection' | 'link'; id?: string }
  | { screen: ProjectPosition; mode: 'color'; selectionIds: string[]; id?: never }
  | { screen: ProjectPosition; mode: 'compatible'; port: DropPort; id?: never }
  | { screen: ProjectPosition; mode: 'arrowTarget'; arrow: CanvasArrow; points: ProjectPosition[]; id?: never };
type Gesture = { pointer: number; start: ProjectPosition } & (
  { kind: 'draw'; shape: Figure } | { kind: 'resize' | 'rotate'; element: SchemeElement }
);
type Props = {
  document: SchemeDocument; projectId: string; canvasId: string; busy: boolean; actions: HTMLElement | null;
  inspectorBusy?: boolean;
  agentPreview?: Preview;
  templates?: PipelineTemplates;
  editorId?: string;
  diagramName?: 'Scheme' | 'Schematic';
  onRunBatch?: () => void;
  onOpenComponent?: (id: PipelineComponentId) => void;
  snap: boolean; toggleSnap?: () => void;
  matchHotkey: (event: KeyboardEvent) => string | undefined;
  onMenuOpen: (open: boolean) => void;
  onSave: (document: SchemeDocument, pastedFromSpace?: true, templateId?: string) => Promise<SchemeDocument | undefined>;
  onImportFiles?: (position: ProjectPosition) => void;
  onSaveCanvas?: () => Promise<string | undefined>;
  onExportPdf?: (document: SchemeDocument) => Promise<string | undefined>;
  imageEditor?: EditorImages;
  portable?: boolean;
  savePortableViewport?: (viewport: ProjectViewport) => void;
};

const origin = { x: 0, y: 0, zoom: 1 };
const editorPrefix = 'FORGE-EDITOR/1\n';
const fullChannels: EditorRgbaMask = [true, true, true, true];
const imagePort = { id: 'image', types: ['ImageCollection' as const], label: 'Image' };
const mediaPort = { id: 'audio', types: ['FileCollection' as const], label: 'Audio' };
const defaultCrop: EditorCrop = { top: 0, right: 0, bottom: 0, left: 0, rotation: 0 };
const editorPortLabels: Record<EditorInputPort, string> = {
  image: 'Image in', reference: 'Reference', background: 'Background', foreground: 'Foreground', mask: 'Mask', depth: 'Depth', controls: 'Controls', audio: 'Audio',
  luma: 'Y′ (BT.709)', blueDifference: 'Cb / U', redDifference: 'Cr / V', alpha: 'Alpha',
};
const defaultInverseMatrix: PipelineInverseMatrix = 'ycbcr709';
const inverseMatrixOperations = {
  ycbcr709: { label: 'YCbCr · BT.709', blue: 'Cb', red: 'Cr' },
  yuv601: { label: 'YUV · BT.601', blue: 'U', red: 'V' },
} satisfies Record<PipelineInverseMatrix, { label: string; blue: string; red: string }>;
const singletonImageNode = (kind: SchemeElement['kind']): kind is SingletonImageKind =>
  kind === 'import' || kind === 'export' || kind === 'frame';
const imageNode = (kind: SchemeElement['kind']): kind is EditorImageKind =>
  singletonImageNode(kind) || kind === 'view' || kind === 'crop' || kind === 'invert' || kind === 'junction' || scopeKind(kind) || audioScopeKind(kind) || inspectorNode(kind);
const inspectorNode = (kind: SchemeElement['kind']) => kind === 'background' || kind === 'frame' || kind === 'transform' ||
  kind === 'merge' || kind === 'editorText' || kind === 'corrector' || kind === 'curves' || kind === 'contrast' || kind === 'blur' || kind === 'lens' ||
  kind === 'shapeMask' || kind === 'channels' || kind === 'inverseMatrix' || kind === 'processingControls' || kind === 'rawDevelop' || kind === 'exrSlicer' || kind === 'autoMask' || kind === 'selectObject' || kind === 'parallax' || gradeKind(kind);
const gradeKind = (kind: SchemeElement['kind']): kind is GradeKind => kind === 'tonalAdjustment' || kind === 'chromaticAdjustment' || kind === 'statisticalAdjustment';
const imageIcons = { import: ArrowDownToLine, export: ArrowRight, view: ImageIcon, crop: CropIcon,
  vectorscope: CircleDot, histogram: ChartNoAxesColumn, rgbParade: AudioLines, waveform: Activity, wavelength: Spline, falseColor: Palette, stopZone: Layers2, zebra: AlignJustify, background: PaintBucket, frame: Frame,
  frequencySpectrum: ChartNoAxesColumn, spectrogram: Grid2X2, audioWaveform: AudioLines, oscilloscope: Activity,
  transform: Move, merge: Layers2, editorText: Type, corrector: SlidersHorizontal, curves: Spline, contrast: Contrast, blur: Droplets, lens: Circle,
  shapeMask: Square, channels: Split, inverseMatrix: Combine, invert: SunMoon, tonalAdjustment: Contrast, chromaticAdjustment: Droplets, statisticalAdjustment: Spline,
  processingControls: SlidersHorizontal, rawDevelop: ImageIcon, autoMask: Scissors, selectObject: Crosshair, parallax: Layers2, exrSlicer: Layers2, junction: Network };
export const pipelineKinds = ['import', 'export', 'view', 'crop', 'vectorscope', 'histogram', 'rgbParade', 'waveform', 'wavelength', 'falseColor', 'stopZone', 'zebra',
  'frequencySpectrum', 'spectrogram', 'audioWaveform', 'oscilloscope', 'background', 'frame',
  'transform', 'merge', 'editorText', 'tonalAdjustment', 'chromaticAdjustment', 'statisticalAdjustment', 'processingControls',
  'rawDevelop', 'exrSlicer', 'autoMask', 'selectObject', 'parallax', 'curves', 'blur', 'lens', 'invert', 'channels', 'inverseMatrix'] as const;
const figureKinds = [
  { kind: 'rectangle', icon: Square }, { kind: 'ellipse', icon: Circle }, { kind: 'diamond', icon: Diamond },
] as const;
const nodeLabel = (item: SchemeElement) => item.asset?.name ?? (item.shapeMask ? maskNames[item.shapeMask.geometry.kind] : schemeLabels[item.kind]);
const directions: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};
const textBytes = (text: string) => new TextEncoder().encode(text).length;
const clean = (text: string) => text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '');
const noteKind = (item: SchemeElement) => item.kind === 'note' || item.kind === 'text';
const clampSize = (value: number) => Math.max(16, Math.min(2048, Math.round(value)));
const channelGroups = [
  { label: 'Color components', channels: ['r', 'g', 'b'] },
  { label: 'Color difference', channels: ['cr', 'cb', 'v', 'u'] },
  { label: 'Achromatic', channels: ['y', 'a'] },
] as const;

export function createPipelineNode(kind: EditorImageKind, position: ProjectPosition, maskKind: EditorMaskKind = 'rectangle'): SchemeElement {
  const size = kind === 'junction' ? { width: 36, height: 24 } : scopeKind(kind) || audioScopeKind(kind) ? { width: 520, height: 416 }
    : kind === 'crop' ? { width: 430, height: 360 }
    : kind === 'view' ? editorViewSize : kind === 'editorText' ? { width: 384, height: 576 }
    : kind === 'corrector' ? { width: 384, height: 672 }
    : kind === 'curves' ? { width: 352, height: 416 }
    : kind === 'contrast' ? { width: 352, height: 440 }
    : kind === 'lens' ? { ...editorInspectorSize, height: 330 }
    : kind === 'blur' ? { ...editorInspectorSize, height: 304 }
    : kind === 'shapeMask' ? { width: 352, height: 456 }
    : kind === 'tonalAdjustment' ? { width: 352, height: 440 }
    : kind === 'processingControls' ? { width: 320, height: 320 }
    : kind === 'channels' || kind === 'inverseMatrix' ? imageMinimum(kind)
    : kind === 'transform' || kind === 'merge' ? { ...editorInspectorSize, height: 328 }
    : inspectorNode(kind) ? editorInspectorSize : imageMinimum(kind);
  const item: SchemeElement = { id: crypto.randomUUID(), kind, position, ...size, text: '' };
  if (kind === 'frame') item.frame = defaultFrame;
  if (kind === 'background') item.background = defaultBackground;
  if (kind === 'transform') item.transform = defaultTransform;
  if (kind === 'crop') item.crop = defaultCrop;
  if (kind === 'merge') item.merge = defaultMerge;
  if (kind === 'editorText') item.editorText = defaultEditorText;
  if (kind === 'corrector') item.corrector = defaultCorrector;
  if (kind === 'curves') item.curves = defaultCurves;
  if (kind === 'contrast') item.contrast = defaultContrast;
  if (kind === 'blur') item.blur = defaultBlur;
  if (kind === 'lens') item.lens = defaultLens;
  if (kind === 'shapeMask') item.shapeMask = defaultShapeMask(maskKind);
  if (kind === 'channels') item.channels = fullChannels;
  if (kind === 'inverseMatrix') item.inverseMatrix = defaultInverseMatrix;
  if (gradeKind(kind)) item.grade = defaultGradeSettings;
  if (kind === 'processingControls') item.controls = defaultProcessingControls;
  if (kind === 'rawDevelop') item.rawDevelop = defaultRawDevelop;
  if (kind === 'autoMask' || kind === 'selectObject' || kind === 'parallax') item.component = defaultComponent(kind);
  return item;
}

function imageMinimum(kind: SchemeElement['kind']) {
  if (kind === 'import') return editorImportSize;
  if (kind === 'channels') return { ...editorInspectorMinimum, height: 420 };
  if (kind === 'inverseMatrix') return { ...editorInspectorMinimum, height: 168 };
  if (kind === 'invert') return { width: 176, height: 56 };
  if (kind === 'wavelength') return { width: 352, height: 420 };
  return scopeKind(kind) || audioScopeKind(kind) ? { width: 352, height: 320 }
    : kind === 'crop' ? { width: 300, height: 236 } : kind === 'view' ? editorViewMinimum : inspectorNode(kind) ? editorInspectorMinimum : editorEndpointSize;
}

function resizeImageNode(item: SchemeElement, dx: number, dy: number, snapGrid?: number) {
  const minimum = imageMinimum(item.kind);
  function dimension(size: number, offset: number, min: number, start: number) {
    if (!offset) return size;
    const limit = snapGrid ? Math.floor((start + 2048) / snapGrid) * snapGrid - start : 2048;
    return clampSize(Math.min(limit, resizeDimension(size + offset, min, start, snapGrid)));
  }
  return { ...item, width: dimension(item.width, dx, minimum.width, item.position.x),
    height: dimension(item.height, dy, minimum.height, item.position.y) };
}

function useEditorImage(projectId: string, asset?: EditorImageSource): ImageDisplay | undefined {
  const nodeId = asset?.nodeId;
  const versionId = asset?.asset.versionId;
  const request = useMemo(() => nodeId && versionId ? { projectId, nodeId, versionId } : undefined, [projectId, nodeId, versionId]);
  const [image, setImage] = useState<ImageDisplay & { request: typeof request }>();
  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !request) return;
    let current = true;
    const lease = acquireEditorAsset(api, request);
    void lease.pending.then(reply => {
      if (!current) return;
      setImage(reply.ok ? { request, src: reply.value.src } : { request, error: reply.error.message });
    }).catch(() => {
      if (current) setImage({ request, error: 'Could not open the original image.' });
    });
    return () => { current = false; lease.release(); };
  }, [request]);
  return request && image?.request === request ? image : undefined;
}

function useInputFrame(projectId: string, asset?: EditorImageSource) {
  const nodeId = asset?.nodeId;
  const versionId = asset?.asset.versionId;
  const request = useMemo(() => nodeId && versionId ? { projectId, nodeId, versionId } : undefined, [projectId, nodeId, versionId]);
  const [result, setResult] = useState<{ request: typeof request; frame: EditorFrame }>();
  useEffect(() => {
    if (!request) return;
    let active = true;
    void window.forge?.project.editorImageDimensions(request).then(reply => {
      if (active && reply.ok) setResult({ request, frame: { width: reply.value[0], height: reply.value[1] } });
    }).catch(() => {});
    return () => { active = false; };
  }, [request]);
  return result?.request === request ? result?.frame : undefined;
}

const Editing = createContext<{
  id?: string; locked: boolean; inspectorLocked: boolean;
  text: (id: string, text: string, height: number) => void;
  resizeCard: (id: string, size: ProjectNodeSize) => Promise<boolean>;
  grid?: number;
  draftNoteId?: string;
  linkedValues: ReadonlyMap<string, string[]>;
  editingGroup?: string;
  renameGroup: (id: string, name?: string) => void;
  resizeGroup: (id: string, frame: ProjectGroupFrame) => Promise<boolean>;
  imageEditor?: Props['imageEditor'];
  canvasSources?: ReadonlyMap<string, EditorCanvasPath>;
  pipelineRoutes: ReadonlyMap<string, SchemeConnection>;
  junctionLabels: ReadonlyMap<string, string>;
  sourceInfo?: PipelineSourceInfo;
  sourceInfoError?: string;
  editorId?: string;
  diagramName?: 'Scheme' | 'Schematic';
  onOpenComponent?: (id: PipelineComponentId) => void;
  renderRevisions: ReadonlyMap<string, string>;
  previewRevisions: ReadonlyMap<string, string>;
  previewDocument?: SchemeDocument;
  committedDocument?: SchemeDocument;
  frame?: EditorFrame;
  inputFrame?: EditorFrame;
  selection: ReadonlySet<string>;
  projectId: string;
  schemeId?: string;
  openAsset?: (asset: AssetRef) => void;
  setInspector: (id: string, settings: InspectorSettings) => void;
  originalImage?: ImageDisplay;
  begin: (e: PointerEvent, kind: 'resize' | 'rotate', element: SchemeElement) => void;
  editArrow: (id: string, ...edit: Parameters<ArrowPointEdit>) => void;
}>(null!);

function TextEditor({ item, ready }: { item: SchemeElement; ready: boolean }) {
  const edit = useContext(Editing);
  const field = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(item.text);
  useEffect(() => { if (ready) field.current?.focus({ preventScroll: true }); }, [ready]);
  useLayoutEffect(() => {
    if (!field.current) return;
    field.current.style.height = '0px';
    field.current.style.height = field.current.scrollHeight + 'px';
  }, [value]);
  return <textarea ref={field} className="scheme-text-editor nodrag nopan nokey"
    aria-label={schemeLabels[item.kind] + ' text'} autoFocus value={value}
    onChange={event => setValue(event.currentTarget.value)}
    onBlur={event => edit.text(item.id, value, event.currentTarget.scrollHeight)}
    onKeyDown={event => {
      if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.blur();
      }
    }} />;
}

type ShapeProps = Pick<NodeProps<ShapeNode>, 'id' | 'data' | 'selected' | 'width' | 'height' | 'positionAbsoluteX' | 'positionAbsoluteY'>;
function SchemeTextCard({ id, data: { element }, selected, width, height, positionAbsoluteX, positionAbsoluteY }: ShapeProps) {
  const editing = useContext(Editing);
  const { getZoom } = useReactFlow();
  const note = noteKind(element);
  const title = element.label ?? (note ? 'Untitled note' : element.text || 'Checklist');
  const resize = useCardResize(note ? 152 : 224, getZoom, size => editing.resizeCard(id, size),
    note, editing.grid, positionAbsoluteX, positionAbsoluteY);
  const size = resize.preview ?? { width: element.width === 232 ? undefined : element.width, height: element.height };
  return <CanvasTextCard id={id} title={title} text={element.text} checklist={note ? undefined : { items: element.items ?? [], groups: element.checklistGroups }}
    selected={selected ?? false} ready={!!(width && height)} cardRef={resize.card}
    textOutputOnly hidePorts={Boolean(editing.imageEditor)} spaceColor={element.color}
    size={{ width: size.width, minHeight: note ? undefined : size.height }}
    connectable={!editing.locked && id !== editing.draftNoteId}
    resizeHandle={id !== editing.draftNoteId && <button type="button" className="card-resize nodrag nopan nokey"
      aria-label={'Resize ' + title} disabled={editing.locked || resize.saving} {...resize.handle} />}
    noteValues={note && editing.linkedValues.get(id)?.map((text, index) =>
      <span key={index} className="note-linked-value" data-final-line={text.endsWith('\n') || undefined}>{text}</span>)}
    legacyHandles={editing.imageEditor ? undefined : <LegacyHandles />} />;
}

function LegacyHandles() {
  const preview = useContext(CanvasPreviewContext);
  if (preview) return null;
  return <>
    <Handle id="legacy" className="scheme-legacy-handle" type="target" position={Position.Left} isConnectable={false} />
    <Handle id="legacy" className="scheme-legacy-handle" type="source" position={Position.Right} isConnectable={false} />
  </>;
}

const previewPresets = {
  fast: { draft: [256, 512], settled: [768, 1536], detail: 1 },
  balanced: { draft: [384, 768], settled: [1024, 2304], detail: 1.5 },
  detail: { draft: [512, 1024], settled: [1536, 2304], detail: 2 },
};

function EditorView({ id, path, width, height, lens }: { id: string; path?: EditorCanvasPath; width: number; height: number; lens?: EditorLens }) {
  const zoomTier = useStore(state => Math.max(.5, Math.ceil(state.transform[2] * 2) / 2));
  const displaySize = Math.max(width, height) * zoomTier * devicePixelRatio;
  const { previewQuality } = useDesktopPreferences();
  const { draft: [draftMin, draftMax], settled: [viewMin, viewMax], detail } = previewPresets[previewQuality];
  const draftEdge = Math.max(draftMin, Math.min(draftMax, Math.ceil(displaySize / 128) * 128));
  const edge = Math.max(viewMin, Math.min(viewMax, Math.ceil(displaySize * detail / 256) * 256));
  const visibility = useSpacePreviewVisibility(true);
  const editing = useContext(Editing);
  const imported = path?.source.kind === 'import' ? editing.imageEditor?.input : undefined;
  const processed = path && (path.merged || path.filtered || path.transforms.length || path.source.kind !== 'import');
  const hasBasis = imported || path?.source.frame ||
    ((path?.source.kind === 'background' || path?.source.kind === 'editorText' || path?.source.kind === 'shapeMask') &&
      (editing.imageEditor?.input || editing.frame));
  const filename = path?.merged ? 'Merged image' : path?.transforms.length ? 'Transform.png' :
    path?.filtered ? schemeLabels[path.filtered] + ' image' : path?.source.kind === 'background' ? 'Background.png' : path?.source.kind === 'frame' ? 'Frame.png' :
    path?.source.kind === 'editorText' ? 'Text.png' : path?.source.kind === 'shapeMask' ? nodeLabel(path.source) + '.png' : imported?.asset.name ?? '';
  const versionId = editing.imageEditor?.input?.asset.versionId;
  const family = JSON.stringify([editing.projectId, id, path?.source.id, versionId]);
  const revision = editing.previewRevisions.get(id);
  const draft = revision !== editing.renderRevisions.get(id) ? editing.previewDocument : undefined;
  const source = hasBasis && processed && editing.editorId ? {
    key: JSON.stringify([family, revision, draft ? draftEdge : edge]), family, name: filename, previewEdge: edge, draftEdge,
    projectId: editing.projectId, targetId: editing.editorId, viewId: id, draft, initialDraft: editing.previewDocument,
  } : imported ? {
    key: family, family, name: filename,
    selection: { projectId: editing.projectId, nodeId: imported.nodeId, versionId: imported.asset.versionId },
  } : undefined;
  const image = usePipelineView(source, visibility.near);
  const lastTransform = path?.transforms.at(-1);
  const frame = path?.source.frame ?? (editing.imageEditor?.input ? editing.inputFrame : editing.frame);
  return <div className={'editor-view-body' + (lens ? ' editor-lens-preview' : '')} ref={visibility.observe}
    style={lens && image.aspect ? { '--editor-image-aspect': image.aspect } as CSSProperties : undefined}>
    <div ref={image.output} className="editor-view-frame" />
    {lens && image.aspect && <LensGrid lens={lens} />}
    {image.error && <span role="status">{image.error}</span>}
    {image.ready && frame && lastTransform && editing.selection.has(lastTransform.id) && !editing.inspectorLocked &&
      <TransformHandle value={lastTransform.transform} frame={frame}
        onChange={transform => editing.setInspector(lastTransform.id, { transform })} />}
  </div>;
}

function EditorScope({ item, kind, path }: { item: SchemeElement; kind: ScopeKind; path?: EditorCanvasPath }) {
  const id = item.id;
  const visibility = useSpacePreviewVisibility(true);
  const { projectId, editorId, imageEditor, frame, renderRevisions, committedDocument } = useContext(Editing);
  const editing = useContext(Editing);
  const route = editing.pipelineRoutes.get(id + ':image');
  const media = route && pipelineMediaPort(route.sourcePort)
    ? imageEditor?.media?.[route.sourcePort] : undefined;
  const source = media && comparisonSource('asset', media.asset.format, 'files') ? {
    projectId, nodeId: media.nodeId, versionId: media.asset.versionId, asset: media.asset, viewer: true,
  } : undefined;
  const upstream = path?.source;
  const imported = imageEditor?.input?.asset;
  const hasImage = upstream && (upstream.kind === 'import' ? !!imported
    : upstream.kind === 'frame' || Boolean(imported || frame));
  const revision = renderRevisions.get(id);
  const family = JSON.stringify(['pipeline', projectId, editorId, upstream?.id, imported?.versionId]);
  const name = upstream?.kind === 'import' ? imported?.name : upstream && nodeLabel(upstream);
  const buffer = useMemo<ScopeBufferSource | undefined>(() => {
    if (!hasImage || !editorId || !revision || !name) return undefined;
    return {
      key: JSON.stringify([family, revision]), family, name,
      read: async () => {
        const api = window.forge?.project;
        if (!api) throw new Error('Pipeline source unavailable.');
        return loadScopePixels(api.pipelineScopePixels({ projectId, targetId: editorId, scopeId: id, draft: committedDocument }));
      },
      readFull: async () => {
        const api = window.forge?.project;
        if (!api) throw new Error('Pipeline source unavailable.');
        return loadScopePixels(api.pipelineScopePixels({ projectId, targetId: editorId, scopeId: id, draft: committedDocument, sampleMode: 'fullDisplay' }));
      },
      readExposure: sample => {
        const api = window.forge?.project;
        if (!api) throw new Error('Pipeline source unavailable.');
        return loadScopePixels(api.pipelineScopePixels({ projectId, targetId: editorId, scopeId: id, draft: committedDocument, sampleMode: sample === 'analysis' ? 'exposure' : 'native' }));
      },
    };
  }, [editorId, family, hasImage, id, name, projectId, revision, committedDocument]);
  return <div className="editor-scope-body nodrag nopan nokey nowheel" ref={visibility.observe}>
    <SpaceScope id={id} projectId={projectId} kind={kind} buffer={source ? undefined : buffer} source={source} exposure={item.exposure}
      onExposureChange={editing.inspectorLocked ? undefined : exposure => editing.setInspector(id, { exposure })}
      emptyMessage="Connect an image or media" active={visibility.near} expanded />
  </div>;
}

function pipelineInputPreview(editing: React.ContextType<typeof Editing>, id: string, port: 'image' | 'reference',
  path: EditorCanvasPath | undefined, pixels: number, requireFrame = false): Extract<PipelineViewerInput, { preview: unknown }> | undefined {
  const document = editing.previewDocument;
  const targetId = editing.editorId;
  if (!path || !document || !targetId) return undefined;
  const imported = path.source.kind === 'import' ? editing.imageEditor?.input : undefined;
  if (path.source.kind === 'import' && !imported) return undefined;
  const name = path.filtered ? schemeLabels[path.filtered] : path.transforms.length ? 'Transform.png'
    : imported?.asset.name ?? nodeLabel(path.source);
  const family = JSON.stringify([editing.projectId, targetId, id, port, path.source.id, imported?.asset.versionId]);
  if (imported && (imported.asset.format === 'png' || imported.asset.format === 'jpeg') &&
      !requireFrame && !path.filtered && !path.merged && !path.transforms.length) {
    return { key: family, kind: 'image', name, preview: { key: family, family, name,
      selection: { projectId: editing.projectId, nodeId: imported.nodeId, versionId: imported.asset.versionId } } };
  }
  const previewEdge = Math.max(512, Math.min(2304, pixels));
  const revision = editing.previewRevisions.get(id + ':' + port);
  const draft = revision !== editing.renderRevisions.get(id + ':' + port) ? document : undefined;
  return { key: family, kind: 'image', name, preview: {
    key: JSON.stringify([family, revision, previewEdge]), family, name, projectId: editing.projectId,
    targetId, viewId: id, inputPort: port, previewEdge, draftEdge: Math.min(640, previewEdge), draft, initialDraft: document,
  } };
}

function PipelineViewerCard({ item }: { item: SchemeElement }) {
  const editing = useContext(Editing);
  const visibility = useSpacePreviewVisibility(true);
  const zoom = useStore(state => Math.max(0.5, Math.ceil(state.transform[2] * 2) / 2));
  const { previewQuality } = useDesktopPreferences();
  const multiplier = previewQuality === 'fast' ? 1 : previewQuality === 'detail' ? 2 : 1.5;
  const pixels = Math.ceil(Math.max(item.width, item.height) * zoom * devicePixelRatio * multiplier / 128) * 128;
  const primary = editing.pipelineRoutes.get(item.id + ':image');
  const primaryPath = primary && editing.canvasSources?.get(primary.from);
  const transform = primaryPath?.transforms.at(-1);
  const showHandles = transform && editing.selection.has(transform.id) && !editing.inspectorLocked;
  function input(port: 'image' | 'reference'): PipelineViewerInput | undefined {
    const route = editing.pipelineRoutes.get(item.id + ':' + port);
    if (!route) return undefined;
    if (pipelineMediaPort(route.sourcePort)) {
      const linked = editing.imageEditor?.media?.[route.sourcePort];
      if (!linked || !comparisonSource('asset', linked.asset.format, 'files')) return undefined;
      const asset = { projectId: editing.projectId, nodeId: linked.nodeId, versionId: linked.asset.versionId };
      const { format, name, versionId: key } = linked.asset;
      return videoFormat(format) ? { kind: 'video', name, key, asset: { ...asset, format } } :
        { kind: 'image', name, key, asset: { ...asset, format } };
    }
    return pipelineInputPreview(editing, item.id, port, editing.canvasSources?.get(route.from), pixels);
  }
  return <div className="pipeline-monitor-body" ref={visibility.observe}>
    <PipelineViewer storageId={JSON.stringify(['pipeline-viewer', editing.projectId, editing.editorId, item.id])}
      inputs={[input('image'), input('reference')]} active={visibility.near}
      transformPreview={showHandles && <EditorView id={item.id} path={primaryPath} width={item.width} height={item.height} />} />
  </div>;
}

function PipelineAudioScope({ id, kind }: { id: string; kind: AudioScopeKind }) {
  const visibility = useSpacePreviewVisibility(true);
  const editing = useContext(Editing);
  const route = editing.pipelineRoutes.get(id + ':audio');
  const media = route && pipelineMediaPort(route.sourcePort) ? editing.imageEditor?.media?.[route.sourcePort] : undefined;
  return <div className="pipeline-audio-body nodrag nopan nokey nowheel" ref={visibility.observe}>
    <SpaceAudioScope kind={kind} expanded active={visibility.near} source={media && audioScopeFormat(media.asset.format) ? {
      projectId: editing.projectId, nodeId: media.nodeId, versionId: media.asset.versionId, name: media.asset.name,
    } : undefined} />
  </div>;
}

function PipelineCrop({ item, path }: { item: SchemeElement; path?: EditorCanvasPath }) {
  const editing = useContext(Editing);
  const visibility = useSpacePreviewVisibility(true);
  const [framing, setFraming] = useState(false);
  const [draft, setDraft] = useState<EditorCrop>();
  const settings = draft ?? item.crop ?? defaultCrop;
  const source = pipelineInputPreview(editing, item.id, 'image', path, 1024, true);
  const image = usePipelineView(source?.preview, visibility.near);
  function update(edit: MediaAdjustments) {
    setDraft({ ...defaultCrop, top: edit.top ?? 0, right: edit.right ?? 0, bottom: edit.bottom ?? 0,
      left: edit.left ?? 0, rotation: edit.rotation ?? 0 });
  }
  function apply() {
    editing.setInspector(item.id, { crop: settings });
    setFraming(false);
    setDraft(undefined);
  }
  return <div className="pipeline-crop-body nodrag nopan nokey nowheel" ref={visibility.observe}>
    <div className="pipeline-viewer-tools">
      {framing ? <>
        <button type="button" onClick={apply} disabled={editing.inspectorLocked}>Apply crop</button>
        <button type="button" onClick={() => { setDraft(undefined); setFraming(false); }}>Cancel</button>
      </> : <button type="button" disabled={!image.frame || editing.inspectorLocked} onClick={() => setFraming(true)}>Crop &amp; rotate</button>}
      <button type="button" disabled={editing.inspectorLocked || !image.frame} onClick={() => {
        if (framing) setDraft(defaultCrop);
        else editing.setInspector(item.id, { crop: defaultCrop });
      }}>Reset crop</button>
    </div>
    <div ref={image.output} hidden />
    {!source || image.error ? <p className="pipeline-node-empty" role="status">{image.error ?? 'Connect an image'}</p> :
      <EditorMediaFrame embedded source={image.frame} draft={settings} framing={framing && !editing.inspectorLocked}
        onDraft={update} onCommit={() => {}} onApply={apply}>
        {image.src && <img src={image.src} alt="Crop source" draggable={false} />}
      </EditorMediaFrame>}
  </div>;
}

function PipelineComponentCard({ item, settings }: { item: SchemeElement; settings: PipelineComponentSettings }) {
  const editing = useContext(Editing);
  const visibility = useSpacePreviewVisibility(true);
  type Preview = NonNullable<Parameters<typeof usePipelineView>[0]>;
  const [request, setRequest] = useState<Preview>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const route = editing.pipelineRoutes.get(item.id + ':image');
  const path = route && editing.canvasSources?.get(route.from);
  const sourcePreview = pipelineInputPreview(editing, item.id, 'image', path, 640, true)?.preview;
  const input = usePipelineView(sourcePreview && { ...sourcePreview, pixelReadable: true }, visibility.near);
  const result = usePipelineView(request, visibility.near);
  const revision = editing.previewRevisions.get(item.id);
  useEffect(() => { setRequest(undefined); setError(undefined); }, [revision]);

  async function run() {
    const api = window.forge?.project;
    const document = editing.previewDocument;
    if (!api || !document || !editing.editorId || checking) return;
    setChecking(true);
    setError(undefined);
    try {
      if (settings.kind !== 'parallax' || !editing.pipelineRoutes.has(item.id + ':depth')) {
        const id = componentIds[settings.kind];
        const status = await api.pipelineComponentsStatus();
        if (!status.ok) { setError(status.error.message); return; }
        const component = status.value.find(entry => entry.id === id);
        if (component?.state !== 'installed') {
          if (id === 'sam3') editing.onOpenComponent?.(id);
          else setError(component?.message ?? 'Repair Forge to restore this built-in component.');
          return;
        }
      }
      const family = JSON.stringify([editing.projectId, editing.editorId, item.id]);
      setRequest({ key: JSON.stringify([family, revision, crypto.randomUUID()]), family, name: nodeLabel(item),
        projectId: editing.projectId, targetId: editing.editorId, viewId: item.id, initialDraft: document,
        inputPort: settings.kind === 'parallax' ? 'depth' : undefined, previewEdge: 640, draftEdge: 640, pixelReadable: true });
    } catch {
      setError('Could not check this Pipeline component.');
    } finally { setChecking(false); }
  }

  return <div className="pipeline-component" ref={visibility.observe}>
    <div ref={input.output} hidden /><div ref={result.output} hidden />
    <ComponentInspector settings={settings} inputSrc={input.src}
      outputSrc={settings.kind === 'parallax' || !request ? undefined : result.src}
      depthSrc={settings.kind === 'parallax' && request ? result.src : undefined}
      error={error ?? (request ? result.error : undefined) ?? input.error}
      working={checking || Boolean(request && !result.ready && !result.error)} locked={editing.inspectorLocked}
      run={() => { void run(); }} onChange={component => editing.setInspector(item.id, { component })} />
  </div>;
}

function EditorPorts({ item, kind, connectable }: { item: SchemeElement; kind: EditorImageKind; connectable: boolean }) {
  const editing = useContext(Editing);
  const source = editing.canvasSources?.get(item.id);
  const layers = kind === 'exrSlicer' && source?.source.kind === 'import' ? editing.sourceInfo?.exr?.passes : undefined;
  const update = useUpdateNodeInternals();
  const layerIds = layers?.map(layer => layer.id).join(',');
  useLayoutEffect(() => { update(item.id); }, [item.id, layerIds, update]);
  const inputs = editorInputPorts(kind);
  const output = kind === 'shapeMask' ? 'Mask out' : 'Image out';
  const matrix = inverseMatrixOperations[item.inverseMatrix ?? defaultInverseMatrix];
  return <div className="editor-ports">
    <div className="editor-port-inputs">
      {inputs.map(id => {
        const label = kind === 'view' ? id === 'image' ? 'A' : 'B'
          : id === 'blueDifference' ? matrix.blue : id === 'redDifference' ? matrix.red : editorPortLabels[id];
        const name = kind === 'view' ? id === 'image' ? 'Image in' : 'Viewer B input' : label + (id === 'image' ? '' : ' input');
        return <span className="editor-port" data-port={id} key={id}>
          <SpacePort type="target" port={{ ...(id === 'audio' ? mediaPort : imagePort), id }} name={name} connectable={connectable} />
          {label}
        </span>;
      })}
    </div>
    {kind === 'processingControls' && <span className="editor-port editor-port-output" data-port="controls">Controls out
      <SpacePort type="source" port={{ ...imagePort, id: 'controls' }} name="Controls out" connectable={connectable} />
    </span>}
    {layers?.length ? <div className="exr-ports">{layers.map(layer => <span className="editor-port editor-port-output" key={layer.id}
      title={layer.channels.join(', ')} data-port={layer.color ? 'image' : 'exr-data'}>{layer.label}
      <SpacePort type="source" port={{ ...imagePort, id: 'layer:' + layer.id }} name={layer.label} connectable={connectable} />
    </span>)}</div> : null}
    {editorImageOutput(kind) && <div className="editor-import-outputs">
      <span className="editor-port editor-port-output" data-port={kind === 'shapeMask' ? 'mask' : undefined}>
        {output}<SpacePort type="source" port={imagePort} name={output} connectable={connectable} />
      </span>
      {(kind === 'autoMask' || kind === 'selectObject' || kind === 'parallax') && (() => {
        const id = kind === 'parallax' ? 'depth' : 'mask';
        const label = id === 'depth' ? 'Depth out' : 'Mask out';
        return <span className="editor-port editor-port-output" data-port={id}>{label}
          <SpacePort type="source" port={{ ...imagePort, id }} name={label} connectable={connectable} />
        </span>;
      })()}
      {kind === 'import' && pipelineMediaPorts.map((id, index) => <span className="editor-port editor-port-output" key={id}>
        Media {index === 0 ? 'A' : 'B'}<SpacePort type="source" port={{ ...mediaPort, id }}
          name={index === 0 ? 'Media A output' : 'Media B output'} connectable={connectable} />
      </span>)}
      {kind === 'channels' && channelGroups.map(group => <div className="editor-channel-group" role="group" aria-label={group.label} key={group.label}>
        <span className="editor-channel-group-label">{group.label}</span>
        {group.channels.map(channel => {
          const id = 'channel:' + channel;
          const label = pipelineColorChannels[channel];
          return <span className="editor-port editor-port-output" key={id}>{label}
            <SpacePort type="source" port={{ ...imagePort, id }} name={label + ' output'} connectable={connectable} />
          </span>;
        })}
      </div>)}
    </div>}
  </div>;
}

function EditorImageCard({ item, kind, selected }: { item: SchemeElement; kind: EditorImageKind; selected?: boolean }) {
  const editing = useContext(Editing);
  const Icon = item.shapeMask ? maskIcons[item.shapeMask.geometry.kind] : imageIcons[kind];
  const title = nodeLabel(item);
  const path = editing.canvasSources?.get(item.id);
  const filename = kind === 'export' ? editing.imageEditor?.output?.asset.name : editing.imageEditor?.input?.asset.name;
  const endpoint = kind === 'import' || kind === 'export';
  return <article className={`card editor-image-node ${endpoint ? 'editor-endpoint' : 'editor-' + kind}${selected ? ' selected' : ''}`}>
    <div className="card-head"><Icon size={15} aria-hidden /><strong>{title}</strong></div>
    {kind === 'export' ? <>
      <fieldset disabled={editing.inspectorLocked} className="editor-inspector nodrag nopan nokey">
        <label className="editor-inspector-row">Format
          <select value={item.delivery ?? 'auto'}
            data-help="Linear OpenEXR preserves values above white and below black. Connect RAW Develop or another scene-linear source."
            onChange={event => editing.setInspector(item.id, { delivery: event.currentTarget.value as SchemeElement['delivery'] })}>
            <option value="auto">Auto</option>
            <option value="sdrPng">SDR PNG</option>
            <option value="linearExr">Linear OpenEXR</option>
          </select>
        </label>
      </fieldset>
      {filename && <div className="card-body" title={filename}>{filename}</div>}
    </> : item.component ? <PipelineComponentCard item={item} settings={item.component} />
      : kind === 'view' ? <PipelineViewerCard item={item} />
      : kind === 'crop' ? <PipelineCrop item={item} path={path} />
      : audioScopeKind(kind) ? <PipelineAudioScope id={item.id} kind={kind} />
      : scopeKind(kind) ? <EditorScope item={item} kind={kind} path={path} /> : kind === 'background' ?
      <BackgroundInspector value={item.background ?? defaultBackground} locked={editing.inspectorLocked}
        onChange={background => editing.setInspector(item.id, { background })} /> : kind === 'frame' ?
      <FrameInspector value={item.frame ?? defaultFrame} locked={editing.inspectorLocked} onChange={frame => editing.setInspector(item.id, { frame })} /> :
      kind === 'transform' ? <TransformInspector value={item.transform ?? defaultTransform}
        frame={path?.source.frame ?? (editing.imageEditor?.input ? editing.inputFrame : editing.frame)} locked={editing.inspectorLocked}
        onChange={transform => editing.setInspector(item.id, { transform })} /> :
      kind === 'merge' ? <MergeInspector value={item.merge ?? defaultMerge} locked={editing.inspectorLocked}
        onChange={merge => editing.setInspector(item.id, { merge })} /> :
      kind === 'editorText' ? <TextInspector value={item.editorText ?? defaultEditorText} projectId={editing.projectId} locked={editing.inspectorLocked}
        onChange={editorText => editing.setInspector(item.id, { editorText })} /> :
      kind === 'corrector' ? <CorrectorInspector value={item.corrector ?? defaultCorrector} locked={editing.inspectorLocked}
        projectId={editing.projectId} targetId={editing.editorId} correctorId={item.id} revision={editing.renderRevisions.get(item.id) ?? ''}
        onChange={corrector => editing.setInspector(item.id, { corrector })} /> :
      kind === 'curves' ? <CurvesInspector value={item.curves ?? defaultCurves} locked={editing.inspectorLocked}
        projectId={editing.projectId} targetId={editing.editorId} curvesId={item.id}
        onChange={curves => editing.setInspector(item.id, { curves })} /> :
      kind === 'contrast' ? <ContrastInspector value={item.contrast ?? defaultContrast} locked={editing.inspectorLocked}
        onChange={contrast => editing.setInspector(item.id, { contrast })} /> :
      kind === 'blur' ? <BlurInspector value={item.blur ?? defaultBlur} locked={editing.inspectorLocked}
        onChange={blur => editing.setInspector(item.id, { blur })} /> :
      kind === 'lens' ? <>
        <LensInspector value={item.lens ?? defaultLens} locked={editing.inspectorLocked}
          onChange={lens => editing.setInspector(item.id, { lens })} />
        {path && <EditorView id={item.id} path={path} width={item.width} height={item.height}
          lens={editing.previewDocument?.elements.find(node => node.id === item.id)?.lens ?? item.lens ?? defaultLens} />}
      </> :
      kind === 'shapeMask' && item.shapeMask ? <ShapeMaskInspector value={item.shapeMask} locked={editing.inspectorLocked}
        frame={editing.imageEditor?.input ? editing.inputFrame : editing.frame} image={editing.originalImage?.src}
        onChange={shapeMask => editing.setInspector(item.id, { shapeMask })} /> :
      kind === 'channels' ? <fieldset disabled={editing.inspectorLocked} className="editor-inspector nodrag nopan nokey nowheel">
        <label className="editor-inspector-row">
          Chroma
          <select value={item.chroma ?? 'constantLuma'} onChange={event => {
            const chroma = event.currentTarget.value === 'complementary' ? 'complementary' : 'constantLuma';
            editing.setInspector(item.id, { chroma });
          }}>
            <option value="constantLuma">Constant Luma</option>
            <option value="complementary">Complementary</option>
          </select>
        </label>
        <label className="editor-inspector-row">
          Input alpha
          <select value={item.premultipliedAlpha ? 'premultiplied' : 'straight'} onChange={event =>
            editing.setInspector(item.id, { premultipliedAlpha: event.currentTarget.value === 'premultiplied' })}>
            <option value="straight">Straight</option>
            <option value="premultiplied">Premultiplied</option>
          </select>
        </label>
        <EditorRgbaChannels label="Image out channels" caption="Image out" value={item.channels ?? fullChannels} initial={fullChannels}
          onChange={channels => editing.setInspector(item.id, { channels })} />
      </fieldset> :
      kind === 'inverseMatrix' ? <fieldset disabled={editing.inspectorLocked} className="editor-inspector nodrag nopan nokey nowheel">
        <label className="editor-inspector-row">
          Operation
          <select value={item.inverseMatrix ?? defaultInverseMatrix}
            data-help="Choose the matrix matching the connected Cb and Cr or U and V. Connect Y′ and both chroma outputs. Alpha is optional." onChange={event =>
            editing.setInspector(item.id, { inverseMatrix: event.currentTarget.value as PipelineInverseMatrix })}>
            {Object.entries(inverseMatrixOperations).map(([id, operation]) => <option key={id} value={id}>{operation.label}</option>)}
          </select>
        </label>
      </fieldset> :
      gradeKind(kind) ? <GradeInspector kind={kind} value={item.grade ?? defaultGradeSettings} locked={editing.inspectorLocked}
        onChange={grade => editing.setInspector(item.id, { grade })} /> :
      kind === 'processingControls' ? <ProcessingInspector value={item.controls ?? defaultProcessingControls} locked={editing.inspectorLocked}
        onChange={controls => editing.setInspector(item.id, { controls })} /> :
      kind === 'rawDevelop' ? <RawInspector value={item.rawDevelop ?? defaultRawDevelop} locked={editing.inspectorLocked}
        profile={path?.source.kind === 'import' ? editing.sourceInfo?.raw : undefined} onChange={rawDevelop => editing.setInspector(item.id, { rawDevelop })} /> :
      kind === 'exrSlicer' ? <div className="pipeline-profile">{path?.source.kind === 'import' && editing.sourceInfo?.exr
        ? <span>{editing.sourceInfo.exr.passes.length} flat outputs{editing.sourceInfo.exr.deepParts ? ' · Deep parts require flattening' : ''}</span>
        : <span>{editing.sourceInfoError || 'Connect an OpenEXR source.'}</span>}</div> :
      filename && <div className="card-body" title={filename}>{filename}</div>}
    <EditorPorts item={item} kind={kind} connectable={!editing.locked} />
    <button type="button" className="card-resize nodrag nopan nokey" aria-label={'Resize ' + title}
      disabled={editing.locked} onPointerDown={event => editing.begin(event, 'resize', item)}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onKeyDown={event => {
        const direction = directions[event.key];
        if (!direction) return;
        const step = event.shiftKey ? 32 : editing.grid ?? 8;
        event.preventDefault();
        event.stopPropagation();
        const size = resizeImageNode(item, step * direction[0], step * direction[1], editing.grid);
        if (size.width !== item.width || size.height !== item.height) void editing.resizeCard(item.id, size);
      }} />
  </article>;
}

function GroupOutline({ group, selected, x, y }: { group: ProjectGroup; selected?: boolean; x: number; y: number }) {
  const { getZoom } = useReactFlow();
  const editing = useContext(Editing);
  const resize = useCardResize(24, getZoom, size => editing.resizeGroup(group.id, { size, position: { x, y } }),
    false, editing.grid, x, y);
  return <article className="space-group" ref={resize.card} data-selected={selected} style={resize.preview ?? group.frame?.size} data-space-color={group.color}
    aria-label={group.label || 'Untitled group'}>
    {['top', 'right', 'bottom', 'left'].map(side => <span className={'space-group-handle space-group-' + side} key={side} />)}
    {editing.editingGroup === group.id ? <input className="space-group-name nodrag nopan nokey" aria-label="Group name"
      defaultValue={group.label} maxLength={240} autoFocus onFocus={event => event.currentTarget.select()}
      onBlur={event => editing.renameGroup(group.id, event.currentTarget.value)}
      onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === 'Escape') { event.stopPropagation(); editing.renameGroup(group.id); }
      }} /> : group.label && <span className="space-group-name space-group-handle">{group.label}</span>}
    {selected && <button type="button" className="card-resize space-group-resize nodrag nopan nokey" aria-label="Resize group"
      disabled={editing.locked || resize.saving} {...resize.handle} />}
  </article>;
}

function SchemeAssetCard({ asset, label, selected, width, height, color }: {
  asset: AssetRef; label?: string; selected?: boolean; width: number; height: number; color?: SpaceColor;
}) {
  const { projectId, schemeId, openAsset, locked } = useContext(Editing);
  const visibility = useSpacePreviewVisibility(Boolean(schemeId));
  return <div ref={visibility.observe} className={'card scheme-file-card' + (selected ? ' selected' : '')}
    style={{ width, minHeight: height }} data-space-color={color}>
    <div className="card-head"><FileText size={14} /><span className="card-title">{label ?? asset.name}</span>
      <button type="button" aria-label={'Open ' + asset.name} className="scheme-file-open nodrag" onClick={() => openAsset?.(asset)}><ArrowUpRight size={14} /></button>
    </div>
    <div className="card-body">
      <span>{asset.format.toUpperCase()} · {formatBytes(asset.bytes)}</span>
      {schemeId && <CanvasFilePreview key={asset.versionId} projectId={projectId} nodeId={schemeId} asset={asset}
        active={visibility.visited} player={{ visible: true, near: visibility.near }} />}
    </div>
    {schemeTextAsset(asset) && <div className="card-output-list"><div className="card-output-row">
      <span className="card-output-label">Text</span>
      <SpacePort type="source" port={{ id: 'text', types: ['TextContent'] }} connectable={!locked} />
    </div></div>}
  </div>;
}

const schemeTextAsset = (asset?: AssetRef) => asset?.format === 'txt' || asset?.format === 'md';

function Shape(props: ShapeProps) {
  const { data, selected, width, height } = props;
  const { element: item, points } = data;
  const editing = useContext(Editing);
  const ready = Boolean(width && height);
  if (data.group) return <GroupOutline group={data.group} selected={selected} x={props.positionAbsoluteX} y={props.positionAbsoluteY} />;
  if (item.asset) return <SchemeAssetCard asset={item.asset} label={item.label} selected={selected} width={item.width} height={item.height} color={item.color} />;
  if (item.kind === 'junction') {
    const label = editing.imageEditor ? editing.junctionLabels.get(item.id) ?? 'Unconnected' : 'TextContent';
    const port = { id: 'junction', types: editing.imageEditor ? imagePort.types : ['TextContent' as const] };
    return <article className={'card junction-card' + (selected ? ' selected' : '')} aria-label={'Junction · ' + label}
      style={{ width: item.width, height: item.height }} data-space-color={item.color}>
      <SpacePort type="target" port={port} name="Junction in" connectable={!editing.locked} />
      <span className="junction-label">{label}</span>
      <SpacePort type="source" port={port} name="Junction out" connectable={!editing.locked} />
    </article>;
  }
  if (imageNode(item.kind)) return <EditorImageCard item={item} kind={item.kind} selected={selected} />;
  if (noteKind(item) || item.kind === 'checklist') return <SchemeTextCard {...props} />;
  if (points) return <svg className="scheme-arrow" data-space-color={item.color} aria-label={data.arrow?.kind === 'bezier' ? 'Bézier arrow' : 'Straight arrow'}>
    {selected && !editing.locked ? <EditableArrowPath points={points} onEdit={(...args) => editing.editArrow(item.id, ...args)} />
      : <ArrowPath points={points} interactive />}
  </svg>;
  return <>
    <div className="scheme-shape" data-kind={item.kind} data-edited={editing.id === item.id || undefined} data-space-color={item.color}
      style={item.angle ? { rotate: item.angle + 'deg' } : undefined}>
      {isFigure(item) && <svg aria-hidden className="scheme-figure"><FigureGeometry {...item} /></svg>}
      {editing.id === item.id ? <TextEditor item={item} ready={ready} /> :
        <span className="scheme-element-text">{item.text}</span>}
      {selected && !editing.locked && editing.id !== item.id && <>
        <button type="button" className="scheme-size-grip nodrag nopan" aria-label={'Resize ' + schemeLabels[item.kind]}
          onPointerDown={event => editing.begin(event, 'resize', item)} />
        {isFigure(item) && <button type="button" className="scheme-rotation-grip nodrag nopan" aria-label={'Rotate ' + schemeLabels[item.kind]}
          onPointerDown={event => editing.begin(event, 'rotate', item)}><RotateCw size={14} /></button>}
      </>}
    </div>
    {item.kind !== 'line' && <LegacyHandles />}
  </>;
}
const nodeTypes = { schemeShape: Shape };
function nodeStyle(item: SchemeElement): ShapeNode['style'] {
  if (noteKind(item) || item.kind === 'checklist' || item.kind === 'junction' || item.asset) return undefined;
  return item.arrow ? { pointerEvents: 'none' } : { width: item.width,
    height: item.kind === 'import' ? Math.max(item.height, imageMinimum('import').height) : item.height };
}

function nodeFor(item: SchemeElement, selected = false): ShapeNode {
  if (imageNode(item.kind) && item.kind !== 'junction') {
    const minimum = imageMinimum(item.kind);
    item = { ...item, width: Math.max(item.width, minimum.width), height: Math.max(item.height, minimum.height) };
  }
  return { id: item.id, type: 'schemeShape', position: item.position, selected, ariaLabel: nodeLabel(item),
    style: nodeStyle(item),
    ...(item.arrow ? { width: item.width, height: item.height } : {}),
    data: { element: item } };
}

function canvasNodes(graph: SchemeGraph, selected = new Set<string>()): ShapeNode[] {
  const groups = (graph.groups ?? []).flatMap(group => group.frame ? [{
    ...nodeFor({ id: group.id, kind: 'rectangle', text: '', position: group.frame.position, ...group.frame.size }, selected.has(group.id)),
    className: 'space-group-node', zIndex: -1, dragHandle: '.space-group-handle', ariaLabel: group.label || 'Untitled group',
    data: { group, element: { id: group.id, kind: 'rectangle' as const, text: '', position: group.frame.position, ...group.frame.size } },
  }] : []);
  return [...groups, ...graph.elements.map(item => nodeFor(item, selected.has(item.id)))];
}


function remove(graph: SchemeGraph, ids: Set<string>, edge?: string): SchemeGraph {
  const positions = new Map(graph.elements.map(item => [item.id, item]));
  return {
    elements: graph.elements.filter(item => !ids.has(item.id)).map(item => {
      const arrow = item.arrow;
      if (!arrow || !(ids.has(arrow.from ?? '') || ids.has(arrow.to ?? ''))) return item;
      const path = arrowPoints(item, positions);
      if (arrow.from && !ids.has(arrow.from)) path[0] = center(positions.get(arrow.from)!);
      if (arrow.to && !ids.has(arrow.to)) path[path.length - 1] = center(positions.get(arrow.to)!);
      const { points, ...box } = arrowBox(path);
      return { ...item, ...box, arrow: { ...arrow, points,
        from: ids.has(arrow.from ?? '') ? undefined : arrow.from,
        to: ids.has(arrow.to ?? '') ? undefined : arrow.to } };
    }),
    lines: graph.lines.filter(line => edge !== line.id && !ids.has(line.from) && !ids.has(line.to)),
    groups: graph.groups?.filter(group => !ids.has(group.id)).map(group => ({ ...group, members: group.members.filter(id => !ids.has(id)) })),
  };
}

function Editor({ document, projectId, canvasId, busy, inspectorBusy, actions, snap, toggleSnap, matchHotkey, onMenuOpen, onSave, imageEditor, editorId, onRunBatch,
  onImportFiles, onSaveCanvas, onExportPdf, portable, savePortableViewport, onOpenComponent, templates, agentPreview, diagramName = 'Scheme' }: Props) {
  const { gridStep: grid, minimap, resourceIndicators } = useDesktopPreferences();
  const [graph, setGraph] = useState<SchemeGraph>(document);
  const [liveNode, setLiveNode] = useState<SchemeElement>();
  const previewing = useRef(false);
  const [nodes, setNodes] = useState(() => canvasNodes(document));
  const [viewport, setViewport] = useState(document.viewport);
  const [drawing, setDrawing] = useState<Drawing>();
  const [ghost, setGhost] = useState<SchemeElement>();
  const [menu, setMenu] = useState<Popup>();
  const [editing, setEditing] = useState<string>();
  const [drawingGroup, setDrawingGroup] = useState(false);
  const [editingGroup, setEditingGroup] = useState<string>();
  const [viewer, setViewer] = useState<AssetRef>();
  const [assetTexts, setAssetTexts] = useState<Map<string, string>>(new Map());
  const [noteDrafts, setNoteDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const noteDraftsRef = useRef(noteDrafts);
  const [taskDrafts, setTaskDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const taskDraftsRef = useRef(taskDrafts);
  const [line, setLine] = useState<string>();
  const [fileBusy, setFileBusy] = useState(false);
  const [extendSelection, setExtendSelection] = useState(false);
  const [notice, setNotice] = useState('');
  const canvas = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture>(undefined);
  const marquee = useRef<Set<string>>(undefined);
  const pointer = useRef<ProjectPosition>(undefined);
  const cameraTouched = useRef(false);
  const savedCamera = useRef<ProjectViewport>(undefined);
  const pendingCamera = useRef<{ timer: number; viewport: ProjectViewport }>(undefined);
  const pending = useRef(0);
  const latest = useRef<SchemeGraph>(document);
  const persisted = useRef<SchemeDocument>(document);
  const draftNote = useRef<SchemeElement>(undefined);
  const { getViewport, screenToFlowPosition, flowToScreenPosition, zoomIn, zoomOut } = useReactFlow<ShapeNode>();
  const copyDrag = useCanvasCopyDrag(screenToFlowPosition, snap ? grid : undefined);
  const locked = busy || fileBusy;
  const inspectorLocked = (inspectorBusy ?? busy) || fileBusy;
  const isImageEditor = Boolean(imageEditor);
  const canvasName = isImageEditor ? 'Pipeline' : diagramName;
  const canvasSources = useMemo(() => isImageEditor ? editorCanvasSources(graph) : undefined, [isImageEditor, graph]);
  const pipelineRoutes = useMemo(() => new Map(isImageEditor
    ? resolvedPipelineLinks(graph).map(line => [line.to + ':' + (line.targetPort ?? 'image'), line]) : []), [graph, isImageEditor]);
  const junctionLabels = useMemo(() => pipelineJunctionLabels(graph), [graph]);
  const inputVersion = imageEditor?.input?.asset.versionId;
  const inputNode = imageEditor?.input?.nodeId;
  const inputFormat = imageEditor?.input?.asset.format;
  const [sourceState, setSourceState] = useState<{ version: string; info?: PipelineSourceInfo; error?: string }>();
  useEffect(() => {
    if (!inputVersion || !inputNode || !['raw', 'exr'].includes(inputFormat ?? '')) return;
    let current = true;
    void window.forge?.project.pipelineSourceInfo({ projectId, nodeId: inputNode, versionId: inputVersion }).then(reply => {
      if (current) setSourceState(reply.ok ? { version: inputVersion, info: reply.value }
        : { version: inputVersion, error: reply.error.message });
    }).catch(() => { if (current) setSourceState({ version: inputVersion, error: 'Could not read the source header.' }); });
    return () => { current = false; };
  }, [inputFormat, inputNode, inputVersion, projectId]);
  const sourceInfo = sourceState?.version === inputVersion ? sourceState?.info : undefined;
  const renderRevisions = useMemo(() => editorId ? editorRenderRevisions(document, inputVersion) : new Map<string, string>(),
    [editorId, inputVersion, document]);
  const previewDocument = useMemo(() => editorId ? { ...graph, viewport: document.viewport,
    elements: liveNode ? graph.elements.map(item => item.id === liveNode.id ? liveNode : item) : graph.elements,
  } : undefined, [editorId, graph, liveNode, document.viewport]);
  const previewRevisions = useMemo(() => previewDocument &&
    (previewDocument.elements !== document.elements || previewDocument.lines !== document.lines)
    ? editorRenderRevisions(previewDocument, inputVersion) : renderRevisions,
    [previewDocument, document.elements, document.lines, inputVersion, renderRevisions]);
  const frame = graph.elements.find(item => item.kind === 'frame')?.frame;
  const hasMasks = graph.elements.some(item => item.kind === 'shapeMask');
  const originalImage = useEditorImage(projectId, hasMasks ? imageEditor?.input : undefined);
  const needsDimensions = hasMasks || graph.elements.some(item => item.kind === 'transform');
  const inputFrame = useInputFrame(projectId, needsDimensions ? imageEditor?.input : undefined);
  const selection = nodes.filter(node => node.selected);
  const ids = new Set(selection.map(item => item.id));
  const canPan = !menu && !drawing && !drawingGroup && !editing && !editingGroup && !viewer;
  const spaceKey = useCanvasSpaceKey(canvas, canPan, fitAll);
  const closeMenu = useCallback((focus: boolean) => {
    setMenu(undefined);
    if (focus) canvas.current?.focus({ preventScroll: true });
  }, []);

  function show(next: SchemeGraph, chosen?: string[]) {
    latest.current = next;
    setGraph(next);
    setNodes(previous => {
      const selection = new Set(chosen ?? previous.filter(node => node.selected).map(node => node.id));
      const elements = draftNote.current ? [...next.elements, draftNote.current] : next.elements;
      // Keep live measurements for existing cards. An unchanged DOM box may not trigger
      // ResizeObserver again after a graph update, leaving the card and ports hidden.
      const measured = new Map(previous.map(node => [node.id, node.measured]));
      return canvasNodes({ ...next, elements }, selection).map(node => {
        const size = measured.get(node.id);
        return size && !node.data.element.arrow ? { ...node, measured: size } : node;
      });
    });
  }
  useEffect(() => {
    if (pending.current || (latest.current.elements === document.elements && latest.current.lines === document.lines &&
      latest.current.groups === document.groups)) return;
    persisted.current = document;
    show(document);
  }, [document]);
  const menuOpen = Boolean(menu);
  useEffect(() => {
    if (!menuOpen) return;
    onMenuOpen(true);
    return () => onMenuOpen(false);
  }, [menuOpen, onMenuOpen]);
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    let mounted = true;
    void window.forge?.project.plainViewport({ projectId, nodeId: canvasId }).then(reply => {
      if (!mounted || cameraTouched.current) return;
      if (reply.ok && reply.value) {
        savedCamera.current = reply.value;
        setViewport(reply.value);
      } else if (imageEditor && hasInitialEditorView(document)) {
        const bounds = schemeBounds(document);
        if (bounds && element.clientWidth && element.clientHeight) {
          setViewport(getViewportForBounds(bounds, element.clientWidth, element.clientHeight, .05, 1, .15));
        }
      }
    }).catch(() => {});
    return () => {
      mounted = false;
      if (pendingCamera.current) saveCamera(pendingCamera.current.viewport);
    };
  }, []);

  function save(next: SchemeGraph, chosen?: string[], pastedFromSpace?: true, templateId?: string) {
    if (next.groups?.length) next = { ...next, groups: groupsFor(next) };
    const payload = { elements: next.elements, lines: next.lines, groups: next.groups, viewport: persisted.current.viewport };
    if (portable && next.elements.some(item => !['rectangle', 'ellipse', 'diamond', 'line', 'text', 'note', 'arrow', 'checklist'].includes(item.kind))) {
      setNotice('The selection contains materials available only in Forge.');
      return Promise.resolve(false);
    }
    if (textBytes(JSON.stringify(payload)) > 512 * 1024) {
      setNotice('The ' + canvasName + ' exceeds the 512 KiB limit.');
      show(latest.current);
      return Promise.resolve(false);
    }
    setNotice('');
    show(next, chosen);
    pending.current++;
    return onSave(payload, pastedFromSpace, templateId).then(saved => {
      pending.current--;
      if (saved) {
        persisted.current = saved;
        if (latest.current === next) show(saved);
      } else if (latest.current === next) show(persisted.current);
      return !!saved;
    });
  }

  function updateText(id: string, text: string, height: number) {
    setEditing(current => current === id ? undefined : current);
    const graph = latest.current;
    const draft = draftNote.current?.id === id ? draftNote.current : undefined;
    const item = draft ?? graph.elements.find(current => current.id === id);
    if (!item) return;
    if (draft) draftNote.current = undefined;
    const value = clean(text);
    if (textBytes(value) > (noteKind(item) ? 256 * 1024 : 4096)) {
      if (draft) show(graph);
      setNotice(noteKind(item) ? 'A note can contain up to 256 KiB of UTF-8 text.' : 'A label can contain up to 4,096 UTF-8 bytes.');
      return;
    }
    if (!value.trim() && item.kind === 'note' && (draft || !graph.lines.some(link => link.sourcePort && (link.from === id || link.to === id)))) {
      if (draft) show(graph); else save(remove(graph, new Set([id])), []);
      return;
    }
    if (!draft && value === item.text) return;
    const next = { ...item, text: value, height: noteKind(item) ? clampSize(height) : item.height };
    save({ ...graph, elements: draft ? [...graph.elements, next] :
      graph.elements.map(other => other.id === id ? next : other) }, [id]);
  }

  function updateTasks(id: string, items: ChecklistItem[], afterSave?: () => void) {
    const graph = latest.current;
    void save({ ...graph, elements: graph.elements.map(item => item.id === id ? { ...item, items } : item) })
      .then(saved => { if (saved) afterSave?.(); });
  }

  function updateNoteDraft(id: string, saved: string, text: string) {
    const next = new Map(noteDraftsRef.current);
    if (text === saved) next.delete(id); else next.set(id, text);
    noteDraftsRef.current = next;
    setNoteDrafts(next);
  }

  function updateTaskDraft(id: string, text: string) {
    const next = new Map(taskDraftsRef.current);
    if (text) next.set(id, text); else next.delete(id);
    taskDraftsRef.current = next;
    setTaskDrafts(next);
  }

  function addTask(id: string, checklist: { items: ChecklistItem[] }) {
    const draft = taskDraftsRef.current.get(id);
    if (!draft || !clean(draft).trim() || checklist.items.length >= 100) return;
    updateTasks(id, [...checklist.items, { id: crypto.randomUUID(), label: clean(draft).trim(), done: false }], () => {
      if (taskDraftsRef.current.get(id) === draft) updateTaskDraft(id, '');
    });
  }

  function finishEditor(id: string, focus = false) {
    const item = draftNote.current?.id === id ? draftNote.current : latest.current.elements.find(other => other.id === id);
    if (item && noteKind(item)) {
      const text = noteDraftsRef.current.get(id) ?? item.text;
      updateNoteDraft(id, text, text);
      updateText(id, text, noteHeight(text, item.width));
    } else setEditing(current => current === id ? undefined : current);
    if (focus) canvas.current?.focus({ preventScroll: true });
  }

  function editItem(id?: string) {
    if (editing && editing !== id) finishEditor(editing);
    setEditing(id);
  }

  function resizeCard(id: string, size: ProjectNodeSize) {
    const graph = latest.current;
    return save({ ...graph, elements: graph.elements.map(item => item.id === id ? {
      ...item, width: clampSize(size.width), height: clampSize(noteKind(item) ? noteHeight(item.text, clampSize(size.width)) : size.height),
    } : item) });
  }

  function updateLivePreview(change?: () => void) {
    if (!change) { setLiveNode(undefined); return; }
    previewing.current = true;
    try { change(); } finally { previewing.current = false; }
  }

  function setInspector(id: string, settings: InspectorSettings) {
    const graph = latest.current;
    const node = graph.elements.find(item => item.id === id);
    if (inspectorLocked || !node) return;
    const { editorText, ...rest } = settings;
    const next = { ...node, ...rest };
    if (editorText && node.editorText) next.editorText = { ...node.editorText, ...editorText };
    if (previewing.current) {
      setLiveNode(next);
      return;
    }
    setLiveNode(undefined);
    if (JSON.stringify(next) === JSON.stringify(node)) return;
    void save({ ...graph, elements: graph.elements.map(item => item.id === id ? next : item) });
  }

  const at = (screen: ProjectPosition, snapPoint = snap) => screenToFlowPosition(screen, { snapToGrid: snapPoint, snapGrid: [grid, grid] });
  const point = (event: PointerEvent, snapPoint = snap) => at({ x: event.clientX, y: event.clientY }, snapPoint);
  function screenCenter() {
    const box = canvas.current?.getBoundingClientRect();
    return box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : { x: 240, y: 160 };
  }
  const cursor = () => pointer.current ?? screenCenter();

  function saveCamera(next: ProjectViewport) {
    window.clearTimeout(pendingCamera.current?.timer);
    pendingCamera.current = undefined;
    cameraTouched.current = true;
    const prior = savedCamera.current;
    if (prior && prior.x === next.x && prior.y === next.y && prior.zoom === next.zoom) return;
    savedCamera.current = next;
    if (savePortableViewport) { savePortableViewport(next); return; }
    void window.forge?.project.saveViewport({ projectId, nodeId: canvasId, viewport: next }).then(reply => {
      if (!reply.ok && savedCamera.current === next) savedCamera.current = undefined;
    }).catch(() => { if (savedCamera.current === next) savedCamera.current = undefined; });
  }

  function changeCamera(next: ProjectViewport) {
    setViewport(next);
    saveCamera(next);
  }

  function navigateMap(point: ProjectPosition) {
    const element = canvas.current;
    if (!element) return;
    const next = { x: element.clientWidth / 2 - point.x * viewport.zoom,
      y: element.clientHeight / 2 - point.y * viewport.zoom, zoom: viewport.zoom };
    cameraTouched.current = true;
    setViewport(next);
    window.clearTimeout(pendingCamera.current?.timer);
    pendingCamera.current = { viewport: next, timer: window.setTimeout(() => saveCamera(next), 160) };
  }

  function zoomCamera(action: () => Promise<boolean>) {
    cameraTouched.current = true;
    void action().then(changed => { if (changed) saveCamera(getViewport()); });
  }
  function noteHeight(text: string, width: number) {
    const parent = canvas.current;
    if (!parent) return 25;
    const label = parent.ownerDocument.createElement('article');
    label.className = 'card note-card scheme-note-measure';
    label.style.width = width + 'px';
    const body = parent.ownerDocument.createElement('div');
    body.className = 'card-body';
    const content = parent.ownerDocument.createElement('span');
    content.textContent = text;
    if (text.endsWith('\n')) content.dataset.finalLine = 'true';
    const output = parent.ownerDocument.createElement('span');
    output.className = 'card-output-label note-output-label';
    output.textContent = 'Text';
    body.append(content);
    label.append(body);
    if (!imageEditor) label.append(output);
    parent.append(label);
    const height = clampSize(label.offsetHeight);
    label.remove();
    return height;
  }

  function fitAll() {
    const box = canvas.current?.getBoundingClientRect();
    const bounds = schemeBounds({ ...latest.current, elements: latest.current.elements.map(item => view.get(item.id) ?? item) });
    if (box && bounds) changeCamera(getViewportForBounds(bounds, box.width, box.height, .05, 8, .15));
  }

  function groupsFor(graph: SchemeGraph) {
    if (!graph.groups?.length) return graph.groups;
    const displayed = new Map(nodes.map(node => [node.id, node]));
    const elements = new Map(graph.elements.map(element => {
      const item = nodeFor(element).data.element;
      const actual = displayed.get(item.id);
      const natural = noteKind(item) || item.kind === 'checklist' || item.kind === 'junction' || item.asset;
      const measured = natural && actual?.data.element.width === item.width && actual.data.element.height === item.height
        ? actual.measured : undefined;
      return [item.id, { ...item, width: measured?.width ?? item.width, height: measured?.height ?? item.height }] as const;
    }));
    return reconcileGroupMembers(graph.groups, [...elements.values()].map(item => {
      const bounds = item.arrow ? arrowBox(arrowPoints(item, elements)) : item;
      return { id: item.id, position: bounds.position, size: { width: bounds.width, height: bounds.height } };
    }));
  }

  function groupableNodes() {
    const owners = new Map((groupsFor(latest.current) ?? []).flatMap(group => group.members.map(id => [id, group.id] as const)));
    return nodes.filter(node => !node.data.group).map(node => {
      const item = view.get(node.id) ?? node.data.element;
      const box = item.arrow ? arrowBox(arrowPoints(item, view)) : item;
      return { ...node, position: box.position, measured: item.arrow ? undefined : node.measured,
        width: box.width, height: box.height,
        data: { kind: item.kind, groupId: owners.get(node.id), provisional: node.id === draftNote.current?.id } };
    });
  }

  function createGroup(frame: ProjectGroupFrame, members: string[]) {
    setDrawingGroup(false);
    const graph = latest.current;
    if (graph.elements.length + (graph.groups?.length ?? 0) >= 500) return;
    const group: ProjectGroup = { id: crypto.randomUUID(), frame, members };
    void save({ ...graph, groups: [...(graph.groups ?? []), group] }, [group.id]);
  }

  function updateGroup(id: string, update: Partial<ProjectGroup>) {
    const graph = latest.current;
    return save({ ...graph, groups: graph.groups?.map(group => group.id === id ? { ...group, ...update } : group) }, [id]);
  }

  function renameGroup(id: string, value?: string) {
    setEditingGroup(undefined);
    const label = value?.trim() || undefined;
    if (value !== undefined && label !== latest.current.groups?.find(group => group.id === id)?.label) {
      void updateGroup(id, { label });
    }
  }

  function newTextNode(kind: 'note' | 'checklist', screen: ProjectPosition, dropped = false): SchemeElement {
    return { id: crypto.randomUUID(), kind, position: at(screen, snap && !dropped), width: 232, height: kind === 'note' ? 23 : 92, text: '' };
  }

  function add(kind: 'note' | 'checklist', screen: ProjectPosition, dropped = false) {
    const graph = latest.current;
    if (locked || graph.elements.length >= 500) return;
    if (editing) finishEditor(editing);
    setLine(undefined);
    const item = newTextNode(kind, screen, dropped);
    if (kind === 'note') {
      draftNote.current = item;
      show(latest.current, [item.id]);
    } else void save({ ...latest.current, elements: [...latest.current.elements, item] }, [item.id]);
    setEditing(item.id);
  }

  function newImageNode(kind: EditorImageKind, screen: ProjectPosition, maskKind?: EditorMaskKind, dropped = false) {
    return createPipelineNode(kind, at(screen, snap && !dropped), maskKind);
  }

  function addImageNode(kind: EditorImageKind, screen: ProjectPosition, maskKind?: EditorMaskKind, wire?: { port: DropPort; handle: string }, dropped = false) {
    const graph = latest.current;
    if (locked || graph.elements.length + (graph.groups?.length ?? 0) >= 500 ||
      (singletonImageNode(kind) && graph.elements.some(item => item.kind === kind))) return;
    if (editing) finishEditor(editing);
    const item = newImageNode(kind, screen, maskKind, dropped);
    setLine(undefined);
    const current = latest.current;
    const next = { ...current, elements: [...current.elements, item] };
    if (wire) {
      const links = pipelineConnection(next, wiring(wire.port, item.id, wire.handle));
      if (!links) return;
      next.lines = links;
    }
    void save(next, [item.id]);
  }

  function begin(event: PointerEvent, kind: 'rotate' | 'resize', element: SchemeElement) {
    if (locked || event.button !== 0 || !canvas.current) return;
    event.preventDefault();
    event.stopPropagation();
    canvas.current.setPointerCapture(event.pointerId);
    gesture.current = { kind, element, start: point(event, kind === 'resize' && snap && !imageNode(element.kind)), pointer: event.pointerId };
  }

  function transform(current: Gesture, event: PointerEvent): SchemeElement {
    const imageResize = current.kind === 'resize' && imageNode(current.element.kind);
    const next = point(event, current.kind !== 'rotate' && snap && !imageResize);
    const dx = next.x - current.start.x;
    const dy = next.y - current.start.y;
    if (current.kind === 'draw') {
      let width = clampSize(Math.abs(dx));
      let height = clampSize(Math.abs(dy));
      if (event.shiftKey) width = height = Math.max(width, height);
      return { id: 'draft', kind: current.shape, text: '', width, height,
        position: { x: current.start.x - (dx < 0 ? width : 0), y: current.start.y - (dy < 0 ? height : 0) } };
    }
    const item = current.element;
    if (imageResize) return resizeImageNode(item, dx, dy, snap ? grid : undefined);
    const origin = center(item);
    const angle = item.angle ?? 0;
    if (current.kind === 'rotate') {
      const bearing = (p: ProjectPosition) => Math.atan2(p.y - origin.y, p.x - origin.x) * 180 / Math.PI;
      return { ...item, angle: (Math.round(angle + bearing(next) - bearing(current.start)) % 360 + 360) % 360 };
    }
    const local = rotate({ x: dx, y: dy }, -angle);
    let width = clampSize(item.width + local.x);
    let height = noteKind(item) ? item.height : clampSize(item.height + local.y);
    if (event.shiftKey && isFigure(item)) width = height = Math.max(width, height);
    const shift = rotate({ x: (width - item.width) / 2, y: (height - item.height) / 2 }, angle);
    return { ...item, width, height, position: { x: origin.x + shift.x - width / 2, y: origin.y + shift.y - height / 2 } };
  }

  function endpoint(target: EventTarget | null) {
    const id = target instanceof Element ? target.closest<HTMLElement>('.react-flow__node')?.dataset.id : undefined;
    return latest.current.elements.find(item => item.id === id && !item.arrow && item.kind !== 'line');
  }
  function editArrow(id: string, index: number, delta: ProjectPosition, screen?: ProjectPosition) {
    if (locked) return;
    const graph = latest.current;
    const elements = new Map(graph.elements.map(element => [element.id, element]));
    const item = elements.get(id);
    if (!item?.arrow) return;
    const arrow = { ...item.arrow };
    const points = arrowPoints(item, elements);
    const first = index === 0;
    const last = index === points.length - 1;
    const target = (first || last) && screen ? documentElementAt(screen) : undefined;
    if (first) arrow.from = target?.id;
    if (last) arrow.to = target?.id;
    const moved = { x: points[index].x + delta.x, y: points[index].y + delta.y };
    const from = arrow.from && elements.get(arrow.from);
    const to = arrow.to && elements.get(arrow.to);
    points[index] = moved;
    if (from) points[0] = center(from);
    if (to) points[points.length - 1] = center(to);
    if (points.every(point => point.x === points[0].x && point.y === points[0].y)) return;
    const { points: normalized, ...box } = arrowBox(points);
    save({ ...graph, elements: graph.elements.map(element => element.id === id
      ? { ...item, ...box, arrow: { ...arrow, points: normalized } } : element) });
  }

  function documentElementAt(screen: ProjectPosition) {
    // Ignore the dragged arrow and its captured handle while looking for a new attachment.
    return window.document.elementsFromPoint(screen.x, screen.y).map(endpoint).find(Boolean);
  }

  function startArrow(kind: ArrowKind, screen: ProjectPosition, from?: string, dropped = false) {
    const item = latest.current.elements.find(item => item.id === from && !item.arrow && item.kind !== 'line');
    const start = item ? center(item) : at(screen, snap && !dropped);
    setDrawing({ kind, points: [start], pointer: start, from: item?.id });
  }
  function placeArrow(draft: CanvasArrow, points: ProjectPosition[], target?: SchemeElement, create = false) {
    const graph = latest.current;
    setDrawing(undefined);
    if (graph.elements.length + (graph.groups?.length ?? 0) + Number(create) >= 500 ||
      points.every(p => p.x === points[0].x && p.y === points[0].y)) return;
    if (target) points = [...points.slice(0, -1), center(target)];
    const { points: normalized, ...box } = arrowBox(points);
    const item: SchemeElement = { id: crypto.randomUUID(), kind: 'arrow', text: '', ...box,
      arrow: { kind: draft.kind, points: normalized, from: draft.from, to: target?.id } };
    save({ ...graph, elements: [...graph.elements, ...(create && target ? [target] : []), item] }, [create && target ? target.id : item.id]);
  }

  function offerArrowTarget(arrow: CanvasArrow, points: ProjectPosition[], screen: ProjectPosition) {
    setDrawing(undefined);
    setMenu({ mode: 'arrowTarget', arrow, points, screen });
  }
  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    spaceKey.cancelTaps();
    if (spaceKey.panning) return;
    copyDrag.capture(event, !locked && !drawing);
    if (!drawing && event.button === 0 && event.shiftKey && event.target instanceof Element &&
      event.target.matches('.react-flow__pane')) marquee.current = ids;
    if (!drawing || locked || event.button !== 0 || !(event.target instanceof Element) ||
      !event.target.closest('.react-flow') || event.target.closest('button,input,textarea')) return;
    event.preventDefault();
    event.stopPropagation();
    const position = point(event);
    if ('points' in drawing) {
      const next = [...drawing.points, position];
      const to = completeArrow(next, drawing.kind) ? endpoint(event.target) : undefined;
      if (finishArrow(next, drawing.kind, event.shiftKey)) {
        if (!to && drawing.from && event.target instanceof Element && event.target.matches('.react-flow__pane')) {
          offerArrowTarget(drawing, next, { x: event.clientX, y: event.clientY });
        } else placeArrow(drawing, next, to);
      } else setDrawing({ ...drawing, points: next, pointer: position, to: to?.id });
    } else {
      event.currentTarget.setPointerCapture(event.pointerId);
      gesture.current = { kind: 'draw', shape: drawing.kind, start: position, pointer: event.pointerId };
      setGhost(transform(gesture.current, event));
    }
  }
  function pointerMove(event: PointerEvent) {
    pointer.current = { x: event.clientX, y: event.clientY };
    const current = gesture.current;
    if (current?.pointer === event.pointerId) setGhost(transform(current, event));
    else if (drawing && 'points' in drawing) setDrawing({ ...drawing, pointer: point(event) });
  }
  function finishGesture(event: PointerEvent, cancel = false) {
    const selection = marquee.current;
    if (selection) queueMicrotask(() => { if (marquee.current === selection) marquee.current = undefined; });
    const current = gesture.current;
    if (current?.pointer !== event.pointerId) return;
    gesture.current = undefined;
    setGhost(undefined);
    if (cancel) return;
    const item = transform(current, event);
    if (noteKind(item)) item.height = noteHeight(item.text, item.width);
    const graph = latest.current;
    if (current.kind === 'draw') {
      setDrawing(undefined);
      if (graph.elements.length >= 500) return;
      const created = { ...item, id: crypto.randomUUID() };
      save({ ...graph, elements: [...graph.elements, created] }, [created.id]);
    } else if (JSON.stringify(item) !== JSON.stringify(current.element)) {
      save({ ...graph, elements: graph.elements.map(other => other.id === item.id ? item : other) });
    }
  }


  const view = useMemo(() => new Map(nodes.map(node => {
    const item = node.data.element;
    const natural = noteKind(item) || item.kind === 'checklist' || item.kind === 'junction' || item.asset;
    return [node.id, ghost?.id === node.id ? ghost : { ...item, position: node.position,
      width: natural ? node.measured?.width ?? item.width : item.width,
      height: natural ? node.measured?.height ?? item.height : item.height }];
  })), [nodes, ghost]);
  useEffect(() => {
    const api = window.forge?.project;
    if (!api || isImageEditor) return;
    let active = true;
    const assets = graph.elements.filter(item => item.asset && schemeTextAsset(item.asset) &&
      graph.lines.some(line => line.from === item.id && line.sourcePort === 'text'));
    void Promise.all(assets.map(async item => {
      const versionId = item.asset!.versionId;
      const result = await api.readAssetText({ projectId, nodeId: canvasId, versionId }).catch(() => undefined);
      return [versionId, result?.ok ? result.value : ''] as const;
    })).then(values => { if (active) setAssetTexts(new Map(values)); });
    return () => { active = false; };
  }, [graph, projectId, canvasId, isImageEditor]);
  const linkedValues = useMemo(() => isImageEditor ? new Map<string, string[]>() : noteValues(graph, assetTexts), [graph, assetTexts, isImageEditor]);
  const display = useMemo<ShapeNode[]>(() => nodes.map(node => {
    const item = view.get(node.id)!;
    if (!item.arrow) return { ...node, position: item.position,
      style: nodeStyle(item), data: { ...node.data, element: noteKind(item) || item.kind === 'checklist' || item.kind === 'junction' ? node.data.element : item } };
    const points = arrowPoints(item, view).map(point => ({ x: point.x - node.position.x, y: point.y - node.position.y }));
    return { ...node, className: 'scheme-arrow-node', zIndex: 2, data: { element: item, arrow: item.arrow, points } };
  }), [nodes, view]);
  const edges = useMemo<Edge[]>(() => graph.lines.map(item => ({
    id: item.id, source: item.from, target: item.to, type: item.route === 'straight' ? 'straight' : 'step',
    sourceHandle: typeof item.sourcePort === 'object'
      ? 'channel' in item.sourcePort ? 'channel:' + item.sourcePort.channel : 'layer:' + item.sourcePort.layer
      : item.sourcePort === 'routed' ? 'junction' : item.sourcePort ?? 'legacy',
    targetHandle: view.get(item.to)?.kind === 'junction' ? 'junction' :
      item.targetPort ?? (item.sourcePort ? isImageEditor ? 'image' : 'text' : 'legacy'),
    label: !isImageEditor && item.sourcePort ? 'TextContent' : item.sourcePort ? undefined : item.text,
    selected: line === item.id, interactionWidth: 9, markerEnd: { type: MarkerType.ArrowClosed },
  })), [graph.lines, isImageEditor, line, view]);

  function wiring(port: DropPort, nodeId: string, handle: string): Connection {
    return port.direction === 'source'
      ? { source: port.nodeId, sourceHandle: port.handle, target: nodeId, targetHandle: handle }
      : { source: nodeId, sourceHandle: handle, target: port.nodeId, targetHandle: port.handle };
  }

  function pipelineConnection(graph: SchemeGraph, { source, target, sourceHandle, targetHandle }: Connection): SchemeGraph['lines'] | undefined {
    if (source === target || downstreamImageNodes(graph, target).has(source)) return;
    const from = graph.elements.find(item => item.id === source)?.kind;
    const to = graph.elements.find(item => item.id === target)?.kind;
    if (to === 'junction' ? targetHandle !== 'junction' : !editorInputPort(to, targetHandle)) return;
    const channel = from === 'channels' ? pipelineColorChannel(sourceHandle) : undefined;
    let sourcePort: SchemeConnection['sourcePort'];
    if (from === 'junction' && sourceHandle === 'junction') sourcePort = 'routed';
    else if (from === 'processingControls' && sourceHandle === 'controls') sourcePort = 'controls';
    else if (from === 'import' && pipelineMediaPort(sourceHandle)) sourcePort = sourceHandle;
    else if (channel) sourcePort = { channel };
    else if (sourceHandle === 'mask' && (from === 'autoMask' || from === 'selectObject')) sourcePort = 'mask';
    else if (sourceHandle === 'depth' && from === 'parallax') sourcePort = 'depth';
    else if (editorImageOutput(from) && sourceHandle === 'image') sourcePort = 'image';
    else if (from === 'exrSlicer' && sourceInfo?.exr?.passes.some(layer => sourceHandle === 'layer:' + layer.id)) {
      sourcePort = { layer: sourceHandle!.slice(6) };
    }
    if (!sourcePort || (to !== 'junction' && sourcePort !== 'routed' &&
      !(pipelinePortTypes(to, targetHandle) & pipelineSourceType(sourcePort)))) return;
    const targetPort = editorInputPort(to, targetHandle) && targetHandle !== 'image' ? targetHandle : undefined;
    const existing = graph.lines.find(link => link.to === target && (link.targetPort ?? 'image') === (targetPort ?? 'image'));
    if ((graph.lines.length >= 1000 && !existing) || (existing?.from === source &&
      JSON.stringify(existing.sourcePort) === JSON.stringify(sourcePort))) return;
    const lines: SchemeGraph['lines'] = [...graph.lines.filter(link => link !== existing),
      { id: crypto.randomUUID(), from: source, to: target, route: 'orthogonal', text: '', sourcePort, targetPort }];
    if (compatibleJunctions({ ...graph, lines })) return lines;
  }

  function schemeConnection(graph: SchemeGraph, { source, target, sourceHandle, targetHandle }: Connection): SchemeGraph['lines'] | undefined {
    if (source === target) return;
    const from = graph.elements.find(item => item.id === source);
    const to = graph.elements.find(item => item.id === target);
    if (!from || !to) return;
    const sourcePort = from.kind === 'junction' && sourceHandle === 'junction' ? 'routed'
      : (noteKind(from) || from.kind === 'checklist' || schemeTextAsset(from.asset)) && sourceHandle === 'text' ? 'text' : undefined;
    if (!sourcePort || !(to.kind === 'junction' ? targetHandle === 'junction' : noteKind(to) && targetHandle === 'text')) return;
    if (graph.lines.some(line => (line.from === source && line.to === target) || (line.from === target && line.to === source)) ||
      (to.kind !== 'junction' && graph.lines.filter(line => line.sourcePort && line.to === target).length >= 8)) return;
    const lines = to.kind === 'junction' ? graph.lines.filter(line => line.to !== target) : graph.lines;
    if (lines.length >= 1000) return;
    const visited = new Set<string>();
    const next = [target];
    while (next.length) {
      const id = next.pop()!;
      if (id === source) return;
      if (visited.has(id)) continue;
      visited.add(id);
      for (const line of lines) if (line.sourcePort && line.from === id) next.push(line.to);
    }
    return [...lines, { id: crypto.randomUUID(), from: source, to: target, route: 'orthogonal', text: '', sourcePort }];
  }

  function canConnect({ source, target, sourceHandle, targetHandle }: {
    source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null;
  }) {
    if (locked || drawing) return false;
    const connection = { source, target, sourceHandle: sourceHandle ?? null, targetHandle: targetHandle ?? null };
    return Boolean((imageEditor ? pipelineConnection : schemeConnection)(latest.current, connection));
  }

  function connect(connection: Connection) {
    if (locked || drawing) return;
    const graph = latest.current;
    const lines = (imageEditor ? pipelineConnection : schemeConnection)(graph, connection);
    if (lines) void save({ ...graph, lines });
  }

  function moveArrow(item: SchemeElement, all: ReadonlyMap<string, SchemeElement>, position: ProjectPosition, moving: ReadonlySet<string>) {
    const arrow = item.arrow!;
    if ([arrow.from, arrow.to].every(id => !id || moving.has(id))) return { ...item, position };
    const dx = position.x - item.position.x;
    const dy = position.y - item.position.y;
    const { points, ...box } = arrowBox(arrowPoints(item, all).map(p => ({ x: p.x + dx, y: p.y + dy })));
    return { ...item, ...box, arrow: { ...arrow, points, from: moving.has(arrow.from ?? '') ? arrow.from : undefined,
      to: moving.has(arrow.to ?? '') ? arrow.to : undefined } };
  }

  function changeNodes(changes: NodeChange<ShapeNode>[]) {
    changes = changes.filter(copyDrag.keep);
    const kept = marquee.current;
    if (kept) changes = changes.filter(change => change.type !== 'select' || change.selected || !kept.has(change.id));
    if (!changes.length) return;
    const graph = latest.current;
    const groups = changes.some(change => change.type === 'position') ? groupsFor(graph) : undefined;
    const explicit = new Set(changes.flatMap(change => change.type === 'position' ? [change.id] : []));
    for (const change of [...changes]) {
      if (change.type !== 'position' || !change.position) continue;
      const group = groups?.find(item => item.id === change.id);
      if (!group?.frame) continue;
      const dx = change.position.x - group.frame.position.x;
      const dy = change.position.y - group.frame.position.y;
      for (const item of graph.elements) if (group.members.includes(item.id) && !explicit.has(item.id)) {
        changes.push({ type: 'position', id: item.id, dragging: change.dragging,
          position: { x: item.position.x + dx, y: item.position.y + dy } });
      }
    }
    const moves = new Map(changes.flatMap(change => change.type === 'position' && !change.dragging && change.position ?
      [[change.id, change.position] as const] : []));
    setNodes(previous => applyNodeChanges(changes, previous));
    moveNodes(moves);
  }

  function moveNodes(moves: Map<string, ProjectPosition>) {
    if (locked || !moves.size) return;
    const graph = latest.current;
    const all = new Map(graph.elements.map(item => [item.id, item]));
    const groups = groupsFor(graph)?.map(group => {
      const position = moves.get(group.id);
      if (!group.frame || !position || (position.x === group.frame.position.x && position.y === group.frame.position.y)) return group;
      for (const id of group.members) {
        const item = all.get(id);
        if (item && !moves.has(id)) moves.set(id, { x: item.position.x + position.x - group.frame.position.x,
          y: item.position.y + position.y - group.frame.position.y });
      }
      return { ...group, frame: { ...group.frame, position } };
    });
    const moving = new Set(moves.keys());
    const elements = graph.elements.map(item => {
      const position = moves.get(item.id);
      if (!position || (position.x === item.position.x && position.y === item.position.y)) return item;
      return item.arrow ? moveArrow(item, all, position, moving) : { ...item, position };
    });
    if (elements.some((item, index) => item !== graph.elements[index]) || groups?.some((group, index) => group !== graph.groups?.[index])) {
      save({ ...graph, elements, groups });
    }
  }

  function expandedSelection(graph: SchemeGraph, selection: ReadonlySet<string>) {
    return new Set([...selection, ...(groupsFor(graph) ?? []).flatMap(group => selection.has(group.id) ? group.members : [])]);
  }

  function copyGraph(graph: SchemeGraph, selection: ReadonlySet<string>) {
    const expanded = expandedSelection(graph, selection);
    const excluded = new Set(graph.elements.filter(item => !expanded.has(item.id)).map(item => item.id));
    const copy = remove({ ...graph, groups: groupsFor(graph) }, excluded);
    return { ...copy, elements: copy.elements.map(item => {
      const draft = noteDraftsRef.current.get(item.id);
      return noteKind(item) && draft !== undefined
        ? { ...item, text: draft, height: noteHeight(draft, item.width) } : item;
    }), groups: copy.groups?.filter(group => selection.has(group.id)) };
  }

  function erase(selection: Set<string>, edge?: string) {
    if (locked || (!selection.size && !edge)) return;
    selection = expandedSelection(latest.current, selection);
    if (editing && selection.has(editing)) setEditing(undefined);
    if (draftNote.current && selection.has(draftNote.current.id)) draftNote.current = undefined;
    for (const id of selection) {
      if (noteDraftsRef.current.has(id)) updateNoteDraft(id, '', '');
      if (taskDraftsRef.current.has(id)) updateTaskDraft(id, '');
    }
    setLine(undefined);
    save(remove(latest.current, selection, edge), []);
  }

  async function copy(cut: boolean, selection = ids) {
    const api = window.forge?.project;
    if (locked || !selection.size || !api) return;
    const graph = latest.current;
    const copied = copyGraph(graph, selection);
    try {
      const reply = await api.clipboardWrite(projectId, (imageEditor ? editorPrefix : prefix) + JSON.stringify({ ...copied, sourceProjectId: projectId }));
      if (!reply.ok) setNotice(reply.error.message);
      else if (cut) erase(selection);
    } catch { setNotice('Could not copy the selection.'); }
  }

  function duplicateScheme(ids: ReadonlySet<string>, offset: ProjectPosition) {
    if (locked || (!offset.x && !offset.y)) return;
    const graph = latest.current;
    merge(copyGraph(graph, ids), offset);
  }

  function savePipelineTemplate(group: ProjectGroup) {
    const current = latest.current;
    const snapshot = copyGraph(current, new Set([group.id]));
    const members = new Map(snapshot.elements.map(item => [item.id, nodeLabel(item)]));
    if (!members.size) {
      setNotice('Select a group with at least one node.');
      return;
    }
    const inputs = current.lines.flatMap(line => {
      if (members.has(line.from) === members.has(line.to)) return [];
      return members.has(line.to) ? [members.get(line.to) + ' · ' + editorPortLabels[line.targetPort ?? 'image'] + ' (input)']
        : [members.get(line.from) + ' · Output'];
    });
    if (snapshot.elements.some(item => item.kind === 'import')) inputs.push('Import · Connect media in Space');
    templates?.save(snapshot, inputs);
  }

  async function insertPipelineTemplate(id: string, incoming?: SchemeGraph, point?: ProjectPosition) {
    if (!incoming || locked || pending.current) return false;
    const frame = incoming.groups?.[0]?.frame;
    const position = at(point ?? screen, snap && !point);
    const x = frame?.position.x ?? Math.min(...incoming.elements.map(item => item.position.x));
    const y = frame?.position.y ?? Math.min(...incoming.elements.map(item => item.position.y));
    return !!(await merge(incoming, { x: position.x - x, y: position.y - y }, undefined, id));
  }

  function merge(incoming: SchemeGraph, delta: ProjectPosition = origin, pastedFromSpace?: true, templateId?: string) {
    let graph = latest.current;
    if (imageEditor) {
      // A new Pipeline starts with a pass-through pair. Let a complete template supply its own endpoints.
      if (templateId && hasInitialEditorView({ ...graph, viewport: origin }) && !graph.groups?.length &&
        graph.lines.length === 1 && graph.elements.every(item => !item.delivery && !item.color && !item.label &&
          item.width === editorEndpointSize.width && item.height === (item.kind === 'import' ? editorImportSize.height : editorEndpointSize.height))) {
        const defaults = new Set(graph.elements.filter(item => incoming.elements.some(node => node.kind === item.kind)).map(item => item.id));
        if (defaults.size) graph = remove(graph, defaults);
      }
      const occupied = new Set(graph.elements.filter(item => singletonImageNode(item.kind)).map(item => item.kind));
      const elements = incoming.elements.filter(item => {
        if (!singletonImageNode(item.kind)) return item.kind === 'note' || imageNode(item.kind);
        if (occupied.has(item.kind)) return false;
        occupied.add(item.kind);
        return true;
      });
      if (templateId && elements.length !== incoming.elements.length) {
        setNotice('This Pipeline already has an Import, Export or Frame required by the template. Remove the conflicting node before inserting.');
        return;
      }
      const kept = new Set(elements.map(item => item.id));
      incoming = { ...incoming, elements, lines: incoming.lines.filter(line => kept.has(line.from) && kept.has(line.to)) };
    }
    if (!incoming.elements.length && !incoming.groups?.length) return;
    if (incoming.elements.length + graph.elements.length + (incoming.groups?.length ?? 0) + (graph.groups?.length ?? 0) > 500 ||
      incoming.lines.length + graph.lines.length > 1000) {
      setNotice('The ' + canvasName + ' supports up to 500 objects and 1,000 connections.');
      return;
    }
    const { elements, lines, groups } = cloneSchemeGraph(incoming, delta);
    const grouped = new Set(groups.flatMap(group => group.members));
    return save({ elements: [...graph.elements, ...elements], lines: [...graph.lines, ...lines], groups: [...(graph.groups ?? []), ...groups] },
      [...groups.map(group => group.id), ...elements.filter(item => !grouped.has(item.id)).map(item => item.id)], pastedFromSpace, templateId);
  }

  async function paste(screen: ProjectPosition) {
    const api = window.forge?.project;
    if (!api || locked) return;
    try {
      const reply = await api.clipboardRead(projectId);
      if (!reply.ok) { setNotice(reply.error.message); return; }
      if (!reply.value) return;
      if (reply.value.kind !== 'text') { setNotice('Paste text or copied canvas objects.'); return; }
      const { text } = reply.value;
      if (!text.trim()) return;
      const position = at(screen);
      const pasteGraph = (graph: SchemeGraph, pastedFromSpace?: true) => {
        const origins = [...graph.elements.map(item => item.position), ...(graph.groups ?? []).map(group => group.frame!.position)];
        if (origins.length) return merge(graph, { x: position.x - Math.min(...origins.map(item => item.x)),
          y: position.y - Math.min(...origins.map(item => item.y)) }, pastedFromSpace);
      };
      const space = !imageEditor && decodeSpaceClipboard(text);
      if (space) {
        const { graph, skipped } = spaceToSchematic(space, projectId);
        if (!graph.elements.length && !graph.groups.length) {
          setNotice('This selection has no objects that Schematic supports.');
        } else if (await pasteGraph(graph, true) && skipped) {
          setNotice(skipped === 1 ? 'One unsupported object or connection was skipped.' : skipped + ' unsupported objects or connections were skipped.');
        }
        return;
      }
      const header = /^\s*(?:```[^\r\n]*\r?\n)?\s*FORGE-(SCHEME|EDITOR)\/1\r?\n/.exec(text);
      if (header) {
        const payload = text.slice(header[0].length).trimEnd().replace(/(?:\r?\n)```$/, '');
        if (textBytes(payload) > 512 * 1024) {
          setNotice('The selection exceeds the clipboard size limit.');
          return;
        }
        const input = JSON.parse(payload) as SchemeGraph | null;
        if (!input || !Array.isArray(input.elements) || !Array.isArray(input.lines) || input.elements.length > 500 ||
          (input.groups !== undefined && (!Array.isArray(input.groups) || input.groups.length > 500 || input.groups.some(group =>
            !group || typeof group.id !== 'string' || !Array.isArray(group.members) || !group.frame?.position || !group.frame?.size ||
            ![group.frame.position.x, group.frame.position.y, group.frame.size.width, group.frame.size.height].every(Number.isFinite)))) ||
          input.lines.length > 1000 || new Set(input.elements.map(item => item?.id)).size !== input.elements.length ||
          input.elements.some(item =>
          !item || !Object.hasOwn(schemeLabels, item.kind) || (!imageEditor && imageNode(item.kind) && item.kind !== 'junction') ||
          (imageEditor && item.kind !== 'note' && !imageNode(item.kind)) ||
          typeof item.id !== 'string' || typeof item.text !== 'string' ||
          !item.position || ![item.position.x, item.position.y, item.width, item.height].every(Number.isFinite) ||
          (item.items !== undefined && (!Array.isArray(item.items) || item.items.some(task => !task || typeof task.label !== 'string'))) ||
          (item.arrow !== undefined && item.kind !== 'arrow') || (item.kind === 'arrow' && (!item.arrow || !['straight', 'bezier'].includes(item.arrow.kind) ||
            !Array.isArray(item.arrow.points) || !completeArrow(item.arrow.points, item.arrow.kind) ||
            item.arrow.points.some(p => ![p?.x, p?.y].every(Number.isFinite)))))) {
          setNotice('The clipboard does not contain a valid ' + canvasName + ' selection.');
          return;
        }
        pasteGraph(input);
      } else {
        const value = clean(text);
        if (!value.trim()) return;
        if (textBytes(value) > 256 * 1024) { setNotice('A note can contain up to 256 KiB of UTF-8 text.'); return; }
        const height = noteHeight(value, 232);
        merge({ lines: [], elements: [{ id: crypto.randomUUID(), kind: 'note', position, width: 232, height, text: value }] });
      }
    } catch { setNotice('Could not paste the selection.'); }
  }

  async function importScheme() {
    const api = window.forge?.project;
    if (!api || locked) return;
    setFileBusy(true);
    try {
      const reply = await api.schemeRead({ projectId });
      if (!reply.ok) setNotice(reply.error.message);
      else if (reply.value) { merge(reply.value.document); fitAll(); }
    } catch { setNotice('Could not import the ' + canvasName + ' file.'); }
    finally { setFileBusy(false); }
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target;
    if (!(target instanceof Element) || target.closest('[role="menu"]')) return;
    if (event.key === 'Escape' && (drawing || drawingGroup || editing || editingGroup || gesture.current)) {
      event.preventDefault();
      event.stopPropagation();
      setDrawing(undefined);
      setDrawingGroup(false);
      setEditingGroup(undefined);
      setGhost(undefined);
      gesture.current = undefined;
      if (editing) {
        if (target instanceof HTMLElement && target.matches('.scheme-text-editor')) target.blur();
        finishEditor(editing, true);
      }
      return;
    }
    const action = matchHotkey(event);
    if (action === 'saveProject' || action === 'saveCopy') {
      if (editing) finishEditor(editing);
      for (const item of latest.current.elements) {
        if (item.kind === 'checklist' && taskDraftsRef.current.has(item.id)) addTask(item.id, { items: item.items ?? [] });
      }
      return;
    }
    if (target.closest('input,textarea,select,[contenteditable=true],button,.space-minimap,.inline-checklist,.editor-inspector')) return;
    const direction = !action && !event.ctrlKey && !event.metaKey && !event.altKey ? directions[event.key] : undefined;
    if (direction && selection.length) {
      event.preventDefault();
      event.stopPropagation();
      const step = snap ? grid : event.shiftKey ? 4 : 1;
      moveNodes(new Map(selection.map(node => [node.id, {
        x: node.position.x + step * direction[0], y: node.position.y + step * direction[1],
      }])));
      return;
    }
    const tabAddsObject = (imageEditor || (portable && canPan)) && event.key === 'Tab' &&
      !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.nativeEvent.isComposing;
    const run = action === 'addObject' || tabAddsObject
      ? () => setMenu({ screen: cursor(), mode: 'objects' }) :
      action === 'delete' ? () => {
        erase(ids, line);
        canvas.current?.focus({ preventScroll: true });
      } : action === 'copy' ? () => void copy(false) :
      action === 'cut' ? () => void copy(true) : action === 'paste' ? () => void paste(cursor()) :
      event.key === 'Enter' && selection.length === 1 && selection[0].data.group ? () => setEditingGroup(selection[0].id) :
      event.key === 'Enter' && selection.length === 1 && selection[0].data.element.asset ?
        () => setViewer(selection[0].data.element.asset) :
      event.key === 'Enter' && selection.length === 1 && !selection[0].data.element.arrow && !imageNode(selection[0].data.element.kind) ?
        () => editItem(selection[0].id) : undefined;
    if (run && !event.repeat) {
      event.preventDefault();
      event.stopPropagation();
      if (!locked) run();
    }
  }

  function previewNode(item: SchemeElement) {
    const node = nodeFor(item);
    return <Editing.Provider value={{
      locked: true, inspectorLocked: true, projectId: '', imageEditor: imageEditor && {},
      selection: new Set(), linkedValues: new Map(), pipelineRoutes: new Map(), junctionLabels: new Map(),
      renderRevisions: new Map(), previewRevisions: new Map(), text: () => {}, renameGroup: () => {},
      resizeCard: async () => false, resizeGroup: async () => false, setInspector: () => {}, begin: () => {}, editArrow: () => {},
    }}>
      <div style={node.style}>
        <Shape id={node.id} data={node.data} selected={false} positionAbsoluteX={0} positionAbsoluteY={0} />
      </div>
    </Editing.Provider>;
  }

  function objects(screen?: ProjectPosition): Command[] {
    const disabled = locked || graph.elements.length + (graph.groups?.length ?? 0) >= 500;
    if (imageEditor) return [
      ...pipelineKinds.map(kind => {
        const Icon = imageIcons[kind];
        return {
          key: kind, label: schemeLabels[kind], help: pipelineNodeHelp.get(schemeLabels[kind]), icon: <Icon size={15} />,
          disabled: disabled || (singletonImageNode(kind) && graph.elements.some(item => item.kind === kind)),
          dragPreview: () => previewNode(createPipelineNode(kind, origin)),
          run: (point?: ProjectPosition) => addImageNode(kind, point ?? screen ?? screenCenter(), undefined, undefined, !!point),
        };
      }),
      ...maskKinds.map(kind => {
        const Icon = maskIcons[kind];
        return { key: 'mask:' + kind, label: maskNames[kind], help: 'Generate a mask for Merge based on this shape.', icon: <Icon size={15} />, disabled,
          dragPreview: () => previewNode(createPipelineNode('shapeMask', origin, kind)),
          run: (point?: ProjectPosition) => addImageNode('shapeMask', point ?? screen ?? screenCenter(), kind, undefined, !!point) };
      }),
      { key: 'note', label: 'Note', icon: <FileText size={15} />, disabled, dragPreview: () => previewNode(newTextNode('note', origin, true)),
        run: (point?: ProjectPosition) => add('note', point ?? screen ?? screenCenter(), !!point) },
    ];
    return [
      { label: 'Note', icon: <FileText size={15} />, disabled, dragPreview: () => previewNode(newTextNode('note', origin, true)),
        run: (point?: ProjectPosition) => add('note', point ?? screen ?? screenCenter(), !!point) },
      { label: 'Checklist', icon: <ListChecks size={15} />, disabled, dragPreview: () => previewNode(newTextNode('checklist', origin, true)),
        run: (point?: ProjectPosition) => add('checklist', point ?? screen ?? screenCenter(), !!point) },
    ];
  }

  function compatibleCommands(menu: Extract<Popup, { mode: 'compatible' }>): Command[] {
    const graph = latest.current;
    if (graph.elements.length + (graph.groups?.length ?? 0) >= 500) return [];
    if (!imageEditor) {
      const junction: SchemeElement = { id: crypto.randomUUID(), kind: 'junction', position: at(menu.screen), width: 96, height: 24, text: '' };
      const candidates = [
        { item: junction, handle: 'junction', label: 'Junction', icon: <CircleDot size={15} /> },
        { item: newTextNode('note', menu.screen), handle: 'text', label: 'Note', icon: <FileText size={15} /> },
        { item: newTextNode('checklist', menu.screen), handle: 'text', label: 'Checklist', icon: <ListChecks size={15} /> },
      ];
      return candidates.flatMap(({ item, handle, label, icon }) => {
        const connection = wiring(menu.port, item.id, handle);
        if (!schemeConnection({ ...graph, elements: [...graph.elements, item] }, connection)) return [];
        return [{ label, icon, disabled: locked, run: () => {
          const current = latest.current;
          if (locked || current.elements.length + (current.groups?.length ?? 0) >= 500) return;
          const next = { ...current, elements: [...current.elements, item] };
          const lines = schemeConnection(next, connection);
          if (!lines) return;
          void save({ ...next, lines }, [item.id]);
          if (item.kind !== 'junction' && menu.port.direction === 'target') setEditing(item.id);
        } }];
      });
    }
    const candidates = [...(['junction', ...pipelineKinds] as const).map(kind => ({ kind, label: schemeLabels[kind], icon: imageIcons[kind] })),
      ...maskKinds.map(maskKind => ({ kind: 'shapeMask' as const, maskKind, label: maskNames[maskKind], icon: maskIcons[maskKind] }))];
    return candidates.flatMap(candidate => {
      const { kind, label, icon: Icon } = candidate;
      if (singletonImageNode(kind) && graph.elements.some(item => item.kind === kind)) return [];
      const ports = kind === 'junction' ? ['junction'] : menu.port.direction === 'source' ? editorInputPorts(kind)
        : kind === 'import' ? ['image', ...pipelineMediaPorts] : kind === 'processingControls' ? ['controls']
        : kind === 'channels' ? ['image', ...pipelineChannelHandles]
        : kind === 'autoMask' || kind === 'selectObject' ? ['image', 'mask'] : kind === 'parallax' ? ['image', 'depth']
        : editorImageOutput(kind) ? ['image']
        : kind === 'exrSlicer' ? (sourceInfo?.exr?.passes ?? []).map(pass => 'layer:' + pass.id) : [];
      const sample = { ...newImageNode(kind, menu.screen), id: 'candidate' };
      const proposed = { ...graph, elements: [...graph.elements, sample] };
      return ports.filter(handle => pipelineConnection(proposed, wiring(menu.port, sample.id, handle))).map(handle => {
        const channel = pipelineColorChannel(handle);
        const portName = handle.startsWith('layer:') ? sourceInfo?.exr?.passes.find(pass => pass.id === handle.slice(6))?.label :
          channel ? pipelineColorChannels[channel] : kind === 'channels' && menu.port.direction === 'target' ? 'Image out' :
          kind === 'view' ? (handle === 'image' ? 'A' : 'B') :
          kind === 'import' ? (handle === 'image' ? 'Image out' : handle === 'mediaA' ? 'Media A' : 'Media B') :
          menu.port.direction === 'source' ? editorPortLabels[handle as EditorInputPort] : undefined;
        return { label: portName && (ports.length > 1 || handle.startsWith('layer:')) ? label + ' · ' + portName : label,
          help: kind === 'junction' ? 'Route this wire to one or more compatible inputs.'
            : kind === 'shapeMask' ? 'Generate a mask for Merge based on this shape.' : pipelineNodeHelp.get(label),
          icon: <Icon size={15} />, disabled: locked,
          run: () => addImageNode(kind, menu.screen, 'maskKind' in candidate ? candidate.maskKind : undefined, { port: menu.port, handle }) };
      });
    });
  }
  const screen = menu?.screen ?? screenCenter();
  const menuIds = menu?.mode === 'color' ? new Set(menu.selectionIds)
    : menu?.id && !ids.has(menu.id) ? new Set([menu.id]) : ids;
  const previewArrow = (kind: ArrowKind) => <svg width={144} height={80} overflow="visible">
    <ArrowPath points={kind === 'straight' ? [origin, { x: 144, y: 80 }]
      : [origin, { x: 90, y: 0 }, { x: 54, y: 80 }, { x: 144, y: 80 }]} />
  </svg>;
  const arrows = (from?: string): Command[] => [
    { label: 'Straight arrow', icon: <ArrowRight size={15} />, disabled: locked, dragPreview: () => previewArrow('straight'),
      run: point => startArrow('straight', point ?? screen, from, !!point) },
    { label: 'Bézier arrow', icon: <Spline size={15} />, disabled: locked, dragPreview: () => previewArrow('bezier'),
      run: point => startArrow('bezier', point ?? screen, from, !!point) },
  ];
  const newFigure = (kind: typeof figureKinds[number]['kind'], position: ProjectPosition): SchemeElement =>
    ({ id: crypto.randomUUID(), kind, position, text: '', width: 144, height: 80 });
  const figures: Command[] = figureKinds.map(({ kind, icon: Icon }) => ({ label: schemeLabels[kind], icon: <Icon size={15} />,
    disabled: locked, dragPreview: () => previewNode(newFigure(kind, origin)), run: point => {
      if (!point) {
        setDrawing({ kind });
        return;
      }
      const current = latest.current;
      if (current.elements.length + (current.groups?.length ?? 0) >= 500) return;
      const item = newFigure(kind, at(point, false));
      void save({ ...current, elements: [...current.elements, item] }, [item.id]);
    } }));
  const selectedGroup = menuIds.size === 1 ? graph.groups?.find(group => menuIds.has(group.id)) : undefined;
  const colorTargets = menu?.mode === 'selection' || menu?.mode === 'color'
    ? imageEditor ? (selectedGroup ? [selectedGroup] : []) : [
      ...graph.elements.filter(item => menuIds.has(item.id)),
      ...(graph.groups?.filter(group => menuIds.has(group.id)) ?? []),
    ]
    : [];
  function setCanvasColor(color?: SpaceColor) {
    if (locked || !colorTargets.some(item => item.color !== color)) return;
    const targets = new Set(colorTargets.map(item => item.id));
    const current = latest.current;
    void save({
      ...current,
      elements: current.elements.map(item => targets.has(item.id) ? { ...item, color } : item),
      groups: current.groups?.map(group => targets.has(group.id) ? { ...group, color } : group),
    }, [...menuIds]);
  }
  const memberNodes = menu?.mode === 'selection' ? groupableNodes().filter(node => menuIds.has(node.id) && !node.data.groupId && !node.data.provisional) : [];
  const canGroup = memberNodes.length >= 2 && memberNodes.length === menuIds.size;
  const commands: Command[] = menu?.mode === 'color' ? (colorTargets.length ? spaceColors.map(color => ({
    label: color[0].toUpperCase() + color.slice(1),
    icon: <span className="space-color-swatch" data-space-color={color} />,
    checked: colorTargets.every(item => item.color === color),
    disabled: locked,
    run: () => setCanvasColor(color),
  })) : []) : menu?.mode === 'compatible' ? compatibleCommands(menu) : menu?.mode === 'arrowTarget' ? [
    ...figureKinds.map(({ kind, icon: Icon }) => ({ label: schemeLabels[kind], icon: <Icon size={15} />, disabled: locked,
      run: () => placeArrow(menu.arrow, menu.points, { id: crypto.randomUUID(), kind, text: '', position: at(menu.screen), width: 144, height: 80 }, true) })),
    { label: 'Finish arrow', icon: <ArrowRight size={15} />, disabled: locked, run: () => placeArrow(menu.arrow, menu.points) },
  ] : menu?.mode === 'link' ? [
    { label: 'Delete link', icon: <Trash2 size={15} />, disabled: locked, run: () => erase(new Set(), menu.id) },
  ] : menu?.mode === 'selection' ? [
    ...(colorTargets.length ? [
      { label: 'Color', icon: <Palette size={15} />, disabled: locked,
        run: () => setMenu({ mode: 'color', screen, selectionIds: colorTargets.map(item => item.id) }) },
      ...(colorTargets.some(item => item.color) ? [{ label: 'Reset color', icon: <RotateCcw size={15} />, disabled: locked, run: () => setCanvasColor() }] : []),
    ] : []),
    ...(canGroup ? [{ label: 'Group selection', icon: <Square size={15} />, disabled: locked,
      run: () => createGroup(enclosingGroupFrame(memberNodes, snap ? grid : undefined), memberNodes.map(node => node.id)) }] : []),
    ...(selectedGroup ? [
      ...(imageEditor && templates ? [{ label: 'Save as template', icon: <Layers2 size={15} />, disabled: locked,
        run: () => savePipelineTemplate(selectedGroup) }] : []),
      { label: 'Rename group', icon: <FileText size={15} />, disabled: locked, run: () => setEditingGroup(selectedGroup.id) },
      { label: 'Ungroup', icon: <Square size={15} />, disabled: locked, run: () => {
        const current = latest.current;
        void save({ ...current, groups: current.groups?.filter(group => group.id !== selectedGroup.id) }, selectedGroup.members);
      } },
    ] : []),
    { label: 'Copy', icon: <Copy size={15} />, disabled: locked, run: () => void copy(false, menuIds) },
    { label: 'Cut', icon: <Scissors size={15} />, disabled: locked, run: () => void copy(true, menuIds) },
    { label: 'Delete', icon: <Trash2 size={15} />, disabled: locked, run: () => erase(menuIds) },
    ...(imageEditor || selectedGroup ? [] : arrows(menu.id)),
  ] : [...(!imageEditor || menu?.mode === 'objects' ? objects(screen) : []),
    ...(!imageEditor ? [...arrows(), ...figures] : []),
    ...(menu?.mode === 'objects' ? [] : [
    { label: 'Group', icon: <Square size={15} />, disabled: locked, run: () => { editItem(undefined); setDrawingGroup(true); } },
    { label: 'Paste', icon: <ClipboardPaste size={15} />, disabled: locked, run: () => void paste(screen) }])];


  const mapNodes = useMemo(() => display.map(node => {
    const item = node.data.element;
    const group = node.data.group;
    const data = { ...node.data, color: group ? group.color : item.color, kind: group ? 'group' : undefined };
    if (!node.data.points || !item.arrow) return { ...node, width: item.width, height: item.height,
      data };
    const { points, ...box } = arrowBox(node.data.points.map(p => ({ x: node.position.x + p.x, y: node.position.y + p.y })));
    return { ...node, ...box, measured: undefined, data: { ...data, arrow: { kind: item.arrow.kind, points } } };
  }), [display]);
  const connected = graph.elements.filter(item => item.arrow?.from && item.arrow.to).length;
  const nodePicker = <button type="button" aria-haspopup="menu" aria-expanded={menu?.mode === 'objects'} disabled={locked}
    onClick={() => setMenu({ mode: 'objects', screen: screenCenter() })}>New node</button>;
  const toolbar = imageEditor ? <>
    <button type="button" disabled={locked || !imageEditor.input || !onRunBatch} onClick={onRunBatch}><ArrowRight size={15} /> Run batch</button>
    {nodePicker}
  </> : <>
    {!portable && <button type="button" disabled={locked} onClick={() => void importScheme()} title="Import canvas from JSON"><ArrowDownToLine size={15} /> Import canvas</button>}
    {!portable && <button type="button" disabled={locked} onClick={() => void onSaveCanvas?.().then(message => message && setNotice(message))} title="Save canvas as JSON"><Save size={15} /> Save canvas</button>}
    {onExportPdf && <button type="button" disabled={locked} onClick={() => {
      const graph = latest.current;
      void onExportPdf({ ...graph, viewport, elements: graph.elements.map(item => view.get(item.id) ?? item) })
        .then(message => message && setNotice(message));
    }}><Save size={15} /> Export PDF</button>}
    <button disabled={locked} onClick={() => add('note', screenCenter())}><Plus size={15} /> Note</button>
    {nodePicker}
    {!portable && <button type="button" disabled={locked} onClick={() => onImportFiles?.(at(screenCenter()))}><ArrowDownToLine size={15} /> Import files</button>}
  </>;
  return <section className="scheme-panel" aria-label={isImageEditor ? canvasName : canvasName + ' editor'}>
    {actions && createPortal(toolbar, actions)}
    <div ref={canvas} className="canvas scheme-canvas" aria-label={canvasName + ' canvas'} tabIndex={0}
      aria-keyshortcuts={portable ? 'Tab' : undefined}
      data-forge-file-drop={!imageEditor && !locked ? canvasId : undefined}
      data-forge-scheme-drop={!imageEditor && !locked || undefined}
      data-drawing-arrow={Boolean(drawing) || undefined} data-extend-selection={extendSelection || undefined}
      data-space-pan={spaceKey.panning || undefined}
      data-group-selected={selection.some(node => node.data.group) || undefined}
      onPointerDownCapture={pointerDown} onPointerMove={pointerMove}
      onDoubleClickCapture={event => {
        if (event.button !== 0 || locked || !canPan || spaceKey.panning || portable ||
          !(event.target instanceof Element) || !event.target.matches('.react-flow__pane')) return;
        setMenu({ mode: 'objects', screen: { x: event.clientX, y: event.clientY } });
      }}
      onWheelCapture={spaceKey.cancelTaps}
      onPointerLeave={() => { pointer.current = undefined; }}
      onPointerUp={event => finishGesture(event)} onPointerCancel={event => finishGesture(event, true)}
      onLostPointerCapture={event => finishGesture(event, true)}
      onBlur={event => {
        if (!(event.relatedTarget instanceof HTMLElement) || !event.currentTarget.contains(event.relatedTarget))
          setExtendSelection(false);
      }}
      onKeyDownCapture={event => { if (event.key === 'Shift') setExtendSelection(true); keyDown(event); }}
      onKeyUp={event => {
        if (event.key === 'Shift' && !event.shiftKey) setExtendSelection(false);
        if (event.key !== 'Shift' || event.shiftKey || locked || !drawing || !('points' in drawing) || !completeArrow(drawing.points, drawing.kind)) return;
        const to = latest.current.elements.find(item => item.id === drawing.to);
        const points = drawing.points.slice();
        if (to) points[points.length - 1] = center(to);
        if (!to && drawing.from) {
          const area = canvas.current?.getBoundingClientRect();
          const end = points[points.length - 1];
          offerArrowTarget(drawing, points, area ? { x: area.x + viewport.x + end.x * viewport.zoom,
            y: area.y + viewport.y + end.y * viewport.zoom } : cursor());
        } else placeArrow(drawing, points, to);
      }}
      onContextMenuCapture={event => {
        if (!(event.target instanceof Element) || !event.target.closest('.react-flow')) return;
        event.preventDefault();
        event.stopPropagation();
        const screen = { x: event.clientX, y: event.clientY };
        if (drawing && 'points' in drawing && event.target.matches('.react-flow__pane')) {
          const points = completeArrow(drawing.points, drawing.kind) ? drawing.points : [...drawing.points, at(screen)];
          if (completeArrow(points, drawing.kind)) { offerArrowTarget(drawing, points, screen); return; }
        }
        setDrawing(undefined);
        const edge = event.target.closest('.react-flow__edge')?.getAttribute('data-id');
        const node = event.target.closest('.react-flow__node')?.getAttribute('data-id');
        if (edge) setMenu({ mode: 'link', id: edge, screen });
        else if (node || event.target.closest('.react-flow__nodesselection-rect')) {
          setLine(undefined);
          if (node && !ids.has(node)) setNodes(previous => previous.map(item => ({ ...item, selected: item.id === node })));
          setMenu({ mode: 'selection', id: node ?? undefined, screen });
        } else setMenu({ mode: 'context', screen });
      }}>
      <Editing.Provider value={{ id: editing, text: updateText, resizeCard, grid: snap ? grid : undefined,
        editingGroup, renameGroup, resizeGroup: (id, frame) => updateGroup(id, { frame }),
        draftNoteId: draftNote.current?.id, linkedValues, begin, editArrow, locked, inspectorLocked, imageEditor, canvasSources, pipelineRoutes, junctionLabels, originalImage, frame, inputFrame,
        selection: ids, projectId, schemeId: canvasId, openAsset: setViewer, setInspector, editorId, onOpenComponent, renderRevisions, previewRevisions, previewDocument, committedDocument: document, sourceInfo,
        sourceInfoError: sourceState?.version === inputVersion ? sourceState?.error : undefined }}>
      <EditorLivePreview.Provider value={updateLivePreview}>
      <InlineEditingContext.Provider value={{ active: editing, notes: noteDrafts, checklists: taskDrafts, busy: locked,
        updateNote: updateNoteDraft, updateChecklistDraft: updateTaskDraft, saveChecklistDraft: addTask, updateChecklist: updateTasks,
        finish: id => finishEditor(id, true),
        blurNote: (id, destination) => {
          if (editing === id && !(destination instanceof Element && destination.closest('.inline-note-draft'))) finishEditor(id);
        } }}>
        <ReactFlow<ShapeNode> nodes={display} edges={edges} nodeTypes={nodeTypes}
          viewport={viewport} onViewportChange={setViewport} onNodesChange={changeNodes}
          onMoveStart={event => { if (event) cameraTouched.current = true; }}
          onMoveEnd={(event, next) => { if (event) saveCamera(next); }}
          onNodeDragStart={(event, node, dragged) => copyDrag.start(event, () => (dragged.length ? dragged : [node])
            .flatMap(({ id }) => {
              const item = view.get(id);
              if (!item || id === draftNote.current?.id) return [];
              const { position, width, height } = item;
              const points = item.arrow ? arrowPoints(item, view).map(p => ({ x: p.x - position.x, y: p.y - position.y })) : undefined;
              return [{ id, position, width, height, points, hidden: Boolean(imageEditor && singletonImageNode(item.kind)) }];
            }))}
          onNodeDrag={copyDrag.move}
          onNodeDragStop={event => {
            const copy = copyDrag.finish(event);
            if (copy) duplicateScheme(copy.ids, copy.offset);
          }}
          onNodeDoubleClick={(_, node) => {
            if (locked) return;
            if (node.data.group) setEditingGroup(node.id);
            else if (node.data.element.asset) setViewer(node.data.element.asset);
            else if (!node.data.element.arrow && !imageNode(node.data.element.kind)) editItem(node.id);
          }}
          onNodeClick={(event, node) => {
            setLine(undefined);
            if (editing !== node.id) editItem(undefined);
            if (event.ctrlKey && node.data.element.arrow) erase(new Set([node.id]));
          }}
          onEdgeClick={(event, edge) => { if (event.ctrlKey) erase(new Set(), edge.id); else setLine(edge.id); }}
          onPaneClick={() => { setLine(undefined); editItem(undefined); canvas.current?.focus({ preventScroll: true }); }}
          onConnect={connect} isValidConnection={canConnect}
          onConnectEnd={(event, connection) => {
            if (locked || drawing || drawingGroup || connection.isValid === true || !connection.fromNode || !connection.fromHandle?.id) return;
            const point = 'changedTouches' in event ? event.changedTouches[0] : event;
            if (!point || !canvas.current?.ownerDocument.elementFromPoint(point.clientX, point.clientY)?.classList.contains('react-flow__pane')) return;
            setMenu({ mode: 'compatible', screen: { x: point.clientX, y: point.clientY },
              port: { nodeId: connection.fromNode.id, handle: connection.fromHandle.id, direction: connection.fromHandle.type } });
          }}
          nodesConnectable={!locked && !drawing && !drawingGroup && !spaceKey.panning} nodesDraggable={!locked && !drawing && !drawingGroup && !spaceKey.panning}
          zoomOnDoubleClick={false} panActivationKeyCode={null} panOnDrag={spaceKey.panning ? [0, 1, 2] : [1, 2]}
          panOnScroll={spaceKey.panning} panOnScrollSpeed={1}
          selectionOnDrag={!drawing && !drawingGroup && !spaceKey.panning}
          selectionMode={SelectionMode.Full} selectionKeyCode={null} multiSelectionKeyCode="Shift" deleteKeyCode={null}
          nodeDragThreshold={0} snapToGrid={snap} snapGrid={[grid, grid]} minZoom={.05} maxZoom={8} proOptions={{ hideAttribution: true }}>
          {agentPreview?.plan.canvasId === canvasId && <AgentViewport preview={agentPreview} />}
        </ReactFlow>
        {drawing && 'points' in drawing && <ArrowDraft points={[...drawing.points, drawing.pointer]} />}
        {copyDrag.preview && <CanvasCopyPreview preview={copyDrag.preview} />}
        {ghost?.id === 'draft' && <svg className="scheme-creation" aria-hidden>
          <g className="scheme-figure" transform={`translate(${viewport.x + ghost.position.x * viewport.zoom} ${viewport.y + ghost.position.y * viewport.zoom})`}>
            <FigureGeometry kind={ghost.kind} width={ghost.width * viewport.zoom} height={ghost.height * viewport.zoom} />
          </g>
        </svg>}
      </InlineEditingContext.Provider>
      </EditorLivePreview.Provider>
      </Editing.Provider>
      {resourceIndicators && imageEditor && projectId && <SpaceProjectResources key={projectId} projectId={projectId} />}
      {minimap && <SpaceMinimap nodes={mapNodes} edges={edges} navigate={navigateMap}
        label={canvasName + ' minimap'} />}
      {drawingGroup && <SpaceGroupDraw screenToPosition={screen => at(screen, false)}
        positionToScreen={flowToScreenPosition} grid={snap ? grid : undefined}
        onCreate={frame => createGroup(frame, [])} onCancel={() => setDrawingGroup(false)} />}
      {drawing && <div className="arrow-instruction" role="status">
        {'points' in drawing ? arrowInstruction(drawing) : 'Drag to draw ' + schemeLabels[drawing.kind].toLowerCase()}
        <kbd>{'points' in drawing && drawing.kind === 'bezier' ? 'Shift to extend · Esc to cancel' :
          'points' in drawing ? 'Esc to cancel' : 'Shift for 1:1 · Esc to cancel'}</kbd>
      </div>}
      {notice && <p className="scheme-notice" role="alert">{notice}</p>}
      {/* Keep the embedded menu's accessible name for Kernel hosts. */}
      {menu && <SpaceCommandMenu title={menu.mode === 'objects' ? (portable ? 'Add object' : 'New node') : menu.mode === 'selection' ? 'Object actions' :
        menu.mode === 'color' ? 'Object color' : menu.mode === 'link' ? 'Link actions' :
          menu.mode === 'compatible' ? 'Compatible nodes' : menu.mode === 'arrowTarget' ? 'Arrow target' : canvasName + ' actions'}
        screen={screen} commands={commands}
        canvasItems={menu.mode === 'objects'} recentScope={imageEditor && menu.mode === 'objects' ? 'pipeline' : undefined}
        templates={imageEditor && menu.mode === 'objects' && !locked ? templates?.commands(insertPipelineTemplate) : undefined}
        search={menu.mode === 'objects' || menu.mode === 'compatible'}
        twoColumns={menu.mode === 'objects' || menu.mode === 'compatible' || menu.mode === 'arrowTarget' ||
          (!imageEditor && menu.mode === 'context')}
        hideScrollbar={isImageEditor}
        onClose={closeMenu}
        onSelect={(command, point) => { closeMenu(true); command.run?.(point); }} />}
      <div className="tools" aria-label="Canvas controls"
        onClick={event => { if (event.detail > 0) canvas.current?.focus({ preventScroll: true }); }}>
        <button aria-label="Pan canvas" title="Pan canvas (Space)" aria-pressed={spaceKey.hand}
          disabled={!canPan} onClick={spaceKey.toggleHand}><Hand size={15} /></button>
        <button aria-label="Snap to grid" title="Snap to grid" aria-pressed={snap} disabled={!toggleSnap} onClick={toggleSnap}><Grid2X2 size={15} /></button>
        <button aria-label="Fit all" title="Fit all (double Space)" onClick={fitAll}><Maximize size={15} /></button>
        <button aria-label="Reset view" title="Reset view" onClick={() => changeCamera(origin)}><Crosshair size={15} /></button>
      </div>
    </div>
    {viewer && <FileViewer projectId={projectId} nodeId={canvasId} asset={viewer} onClose={() => setViewer(undefined)} />}
    {!viewer && <CanvasStatusBar canvas={canvasName} objects={graph.elements.length}
      links={graph.lines.length + connected} zoom={viewport.zoom}
      onZoomOut={() => zoomCamera(zoomOut)} onZoomIn={() => zoomCamera(zoomIn)} />}
  </section>;
}

export default function SchemePlain(props: Props) {
  return <ReactFlowProvider><Editor {...props} /></ReactFlowProvider>;
}
