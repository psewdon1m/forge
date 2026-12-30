import React, { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AgentsIcon, AgentsWorkspace } from './agents-workspace';
import { AgentBridge } from './agent-bridge';
import { AgentViewport, type Preview } from './agent-viewport';
import type { AgentSurface } from './agent-graph';
import { TerminalView } from './terminal';
import { formatBytes } from './byte-size';
import { fileFilterTypes, isFileFilterKind, useFileFilterPorts, type FileFilterKind } from './file-filters';
import type { FileFilterPorts } from './project-api';
import { createRoot } from 'react-dom/client';
import {
  BaseEdge, MarkerType, Position, ReactFlow, ReactFlowProvider,
  SelectionMode, getNodesBounds, getSmoothStepPath, getViewportForBounds, useEdgesState, useKeyPress, useNodesState, useReactFlow, useStoreApi, useUpdateNodeInternals,
  type Edge, type EdgeChange, type EdgeProps, type Node, type NodeChange, type NodeProps,
} from '@xyflow/react';
import {
  Terminal as TerminalIcon, Archive, ArchiveRestore, PanelsTopLeft, Activity, ChartSpline, Waves, ChartNoAxesColumn, CircleDot, AudioLines, CalendarDays, CalendarClock, Timer, Hourglass, Bookmark, Files, Zap, FileCog, Package, ArrowDownToLine as SaveToDisk, ArrowDownToLine, ArrowLeft, ArrowUpRight, Box, Columns2, Crosshair, FileText, FolderOpen, GitBranch, Globe, Grid2X2, ListChecks, Maximize, Keyboard, Languages,
  AlignJustify, Minus, Network, Palette, Play, Plus, SlidersHorizontal, X, Link2, Scan, Square, Spline, ZoomIn, ZoomOut, FilePlus, Folder, History, Info, Lightbulb, Power, Save, SaveAll, Scissors, Copy, ClipboardPaste, Trash2, Undo2, Redo2, RotateCcw, Eraser, Filter, ListFilter,
  BookOpenText, BrainCircuit, ChartBarStacked, ChartScatter, Clapperboard, FileSearch, Hand, Images, Layers, Monitor, ScanLine, ShieldCheck, SquareActivity, SquareStack, StickyNote, SwatchBook, Table2, Waypoints, Workflow, Droplet, Rainbow,
} from 'lucide-react';
import '@fontsource-variable/space-grotesk';
import '@fontsource/ibm-plex-mono/400.css';
import '@xyflow/react/dist/style.css';
import './style.css';
import { CanvasStatusBar } from './canvas-status-bar';
import { useCanvasSpaceKey } from './canvas-space-key';
import { CalendarCardPreview, CalendarPlain } from './calendar-plain';
import { SourcesPlain, type WebSource } from './sources-plain';
import { CompressorControls, ConverterControls, defaultDocumentaryFolder, EditorRenderProgress, MetadataCleanerPreview, RevisionStatus, WorkflowControls, workflowCardOnly, workflowTypes, type LinkedExportPath, type WorkflowKind, type WorkflowConfig, type WorkflowStatus } from './workflow-controls';
import { indicatorSize, indicatorType, isSignalKind, legacySignalKind, SignalControls, SignalIndicator, signalInstrumentSize } from './signal-controls';
import { SpaceScope } from './space-scopes';
import { ReferenceMonitor } from './reference-monitor';
import { TypingTrainer, TypingTrainerCard } from './typing-trainer';
import { typingDocument, typingTrainerType, type TypingDocument } from './typing-training';
import { TranslationTrainer, TranslationTrainerCard } from './translation-trainer';
import { translationDocument, translationTrainerType, type TranslationDocument } from './translation-training';
import { exposureKind, exposureSettings, type ExposureSettings } from './exposure-analysis';
import { audioScopeKind, audioScopeTypes, SpaceAudioScope, type AudioScopeKind } from './space-audio-scopes';
import { monitorCardTitle, monitorLabels } from './monitor-labels';
import { audioScopeFormat, type AudioScopeSource } from './audio-scope-media';
import { MediaPlayback, requestPlaybackSource } from './media-playback';
import { updateScopeVideoSources, type ScopeSource } from './scope-media';
import { videoFormat } from './video-player';
import { LayoutPlain, type LayoutSaveHandle } from './layout-plain';
import { LayoutCardPreview, LayoutPreviewInputs } from './layout-card-preview';
import type { LayoutInput } from './layout-import-panel';
import type { LayoutExportRequest } from '../../apps/desktop/layout-export-config.mjs';
import { DocumentaryPlain } from './documentary-plain';
import { Welcome } from './welcome';
import { WebSearch } from './web-search';
import type { CalendarEntry, AssetRef, PipelineComponentId, CinemaAction, CinemaJournal, DataType, ChecklistData, ChecklistItem, DataLink, DatasetCellAddress, DatasetWorkbook, EditorDocument, FileDrop, GalleryItem, ImportProgress, LinkPort, ModelResult, PaletteColors, ProjectChange, ProjectGroup, ProjectGroupFrame, ProjectNode, ProjectNodeSize, ProjectPosition, ProjectView, ProjectViewport, RecentProject, ResearchDocument, SchemeDocument, SiteData, SourceBookmark, SpaceColor } from './project-api';
import { LinkedNoteValues, NoteInputContext, liveNoteLinks } from './note-input';
import { checklistSummary, checklistType } from './checklist';
import { CanvasPreviewContext, CanvasTextCard, CardOutputs, InlineEditingContext, SpacePort, outputLabel } from './canvas-text-card';
import { CanvasCopyPreview, useCanvasCopyDrag } from './canvas-copy-drag';
import { useCardResize } from './card-resize';
import { ArrowDraft, ArrowPath, EditableArrowPath, arrowGeometry, arrowType, arrowInstruction, completeArrow, finishArrow, readArrow, type ArrowDrawing, type ArrowKind } from './space-arrows';
import { SchemePreview } from './scheme-canvas';
import { SiteCardPreview } from './site-preview';
import { AiCard, AiPlain, isAiKind, aiOperator, aiTypes, aiLabels, aiIcons, type AiKind } from './ai-workspace';
import { ProjectSetupCard, ProjectSetupIcon, projectSetupType } from './project-setup';
import { ColorPlain, ColorSwatch, readColor, colorType } from './color-plain';
import { enclosingGroupFrame, groupObjects, offsetGroup, SpaceGroupDraw } from './space-groups';
import { changedGroupMembers, reconcileGroupMembers } from './group-membership';
import { decodeSpaceClipboard, encodeSpaceClipboard } from './space-clipboard';
import { decodeSchematicClipboard, schematicToSpace } from './canvas-clipboard';
import { FileViewer } from './file-viewer';
import { PoolPlain, PoolPreview } from './pool-plain';
import { DatasetPreview, datasetFromPayload } from './dataset-preview';
import { LiveDatasets, useLiveDatasetWorkbooks } from './dataset-links';
import { DirectoryPlain, directoryType } from './directory-plain';
import { DirectoryCardPreview, directoryPathKey, directoryScope, notifyDirectoryRefresh, rootDirectoryScope, type DirectoryScope } from './directory-preview';
import { GalleryCardPreview, GalleryPlain, galleryType } from './gallery-plain';
import { junctionType, poolType, referenceMonitorType, linkCompatibility, scopeKind, scopeSource, audioScopeSource, scopeTypes, type ScopeKind, AnalysisSources, LinkPanel, analysisTypes, comparisonSource, dataPorts, displayInputPort, editorSource, gallerySource, imageFormat, type AnalysisKind, type Port } from './data-links';
import { editorImages, legacyEditorCanvas, newEditorCanvas } from './editor-graph';
import { defaultPaletteColors, PaletteCardPreview, PalettePlain, readPaletteColors, useLivePalettes } from './palette-plain';
import { MetadataCardPreview, MetadataPlain, readMetadataPrivateData, useLiveMetadata } from './metadata-plain';
import { LinkCard, LinkInspectionPlain } from './link-inspection';
import type { LinkInspectionInput, LinkInspectionReport, LinkOrigin } from './project-api';
import { RedactionPlain } from './redaction-plain';
import { ComparisonCardPreview, ComparisonPlain, ComparisonSources } from './comparison-plain';
import { CanvasFilePreview } from './canvas-file-preview';
import { EditorCardPreview, type EditorInput } from './editor-card-preview';
import { DiagnosticsLogs, shortcutFilters, aiLogQuery } from './diagnostics-logs';
import { DesktopPreferencesContext, useHardwareAcceleration, useSettings } from './use-settings';
import { useHotkeys } from './hotkeys';
import { OperationNotice, useOperationNotices } from './notifications';
import { SpaceCommandMenu, SpaceMinimap, landSpaceItems, spaceColors, spaceNodeSize } from './space-navigation';
import { useSpacePreviewVisibility } from './space-preview-visibility';
import { SpaceProjectResources } from './project-resources';
import { SettingsWorkspace, settingsSections, type SettingsSection } from './settings-workspace';
import { DocumentationWorkspace, documentationPath } from './documentation-workspace';
import { TemplateDialog, TemplatesWorkspace, useTemplates, templateNames, modelNames } from './templates';
import { ControlHelp } from './control-help';
import { hiddenSpaceKinds, visibleSpace, visibleSpaceNode } from '../../apps/desktop/space-visibility.mjs';
import { nodeSummaries } from './documentation-nodes';
import { agentArticles } from './agent-guide';
import { ProjectChrome, ProjectDialog, type PathPart, type Command, type CommandGroup, type ProjectTab } from './project-chrome';
import { isPlainBackWheel, PlainPane, plainWheelPause } from './plain-pane';
const DatasetPlain = React.lazy(() => import('./dataset-plain').then(module => ({ default: module.DatasetPlain })));
const SchemePlain = React.lazy(() => import('./scheme-plain'));
const SitePlain = React.lazy(() => import('./site-plain'));
const ResearchPlain = React.lazy(() => import('./research-plain'));
const IntelligentPlain = React.lazy(() => import('./intelligent-plain'));
const GitPlain = React.lazy(() => import('./git-plain'));
const LiveEditor = React.lazy(() => import('./live-editor'));
const datasetType = 'forge.dataset';
const schemeType = 'forge.scheme';
const siteType = 'forge.site';
const cinemaType = 'forge.cinema-viewer';
const researchType = 'forge.research';
const intelligentType = 'forge.intelligent';
const editorType = 'forge.pipeline';
const gitType = 'forge.git';
const appVersion = window.forge?.build.version;
const appChannel = window.forge?.build.channel ?? 'Development';

type CardKind = AiKind | ScopeKind | AudioScopeKind | WorkflowKind | FileFilterKind | 'projectSetup' | 'color' | 'indicator' | 'calendar' | 'sources' | 'notes' | 'asset' | 'checklist' | 'directory' | 'gallery' | 'dataset' | 'scheme' | 'site' | 'cinemaViewer' | 'research' | 'intelligent' | 'editor' | 'git' | 'referenceMonitor' | 'typingTrainer' | 'translationTrainer' | 'collection' | 'analysis' | AnalysisKind | 'arrow' | 'group' | 'junction' | 'pool' | 'unresolved';
type CardData = { linkReport?: LinkInspectionReport; missingAssets?: string[]; exposure?: ExposureSettings; typing?: TypingDocument; translation?: TranslationDocument; kind: CardKind; title: string; description: string; color?: SpaceColor; routedType?: DataType; poolOutputs?: Port[]; calendar?: CalendarEntry[]; sources?: SourceBookmark[]; workflow?: { config: WorkflowConfig; count: number; outputVersion?: string; layoutImports?: GalleryItem[] }; provisional?: boolean; size?: ProjectNodeSize; previewLines?: string[]; arrow?: ArrowDrawing; checklist?: ChecklistData; directoryScope?: DirectoryScope; dataset?: DatasetWorkbook; datasetSheetSources?: Record<number, string>; scheme?: SchemeDocument; site?: SiteData; cinema?: CinemaJournal; research?: ResearchDocument; results?: ModelResult[]; editor?: EditorDocument; editorInput?: EditorInput; editorOutput?: AssetRef; pipelineInput?: [string, AssetRef]; images?: GalleryItem[]; paletteColors?: PaletteColors; asset?: AssetRef; groupId?: string };
type AddKind = AiKind | ScopeKind | AudioScopeKind | WorkflowKind | FileFilterKind | 'projectSetup' | 'color' | 'indicator' | 'calendar' | 'sources' | 'note' | 'checklist' | 'directory' | 'gallery' | 'dataset' | 'scheme' | 'site' | 'cinemaViewer' | 'research' | 'intelligent' | 'editor' | 'git' | 'referenceMonitor' | 'typingTrainer' | 'translationTrainer' | 'pool' | AnalysisKind;
type CardNode = Node<CardData & { metadataPrivateData?: boolean; legacyGroup?: boolean }, 'card' | 'groupFrame'>;
type Destination = 'Welcome' | 'Projects' | 'Space' | 'Settings' | 'Logs' | 'Documentation' | 'Templates' | 'Agents';
type WorkspaceLocation = { page: Destination; plain?: string; inline?: string; settings?: SettingsSection;
  component?: PipelineComponentId; documentation?: string; documentationAnchor?: string; logQuery?: string;
  agent?: string; library?: 'space' | 'pipeline' };
type SpaceMenu = { mode: 'context' | 'objects'; screen: ProjectPosition }
  | { mode: 'selection'; screen: ProjectPosition; selectionIds: string[] }
  | { mode: 'color'; screen: ProjectPosition; selectionIds: string[] }
  | { mode: 'link'; screen: ProjectPosition; linkId: string }
  | { mode: 'compatible'; screen: ProjectPosition; port: LinkPort; direction: 'source' | 'target' };
type CloseIntent = { kind: 'project'; id?: string } | { kind: 'window' | 'quit' };
const CardResizeContext = React.createContext<{
  projectId: string;
  disabled: boolean;
  visible: boolean;
  grid?: number;
  resize: (id: string, size: ProjectNodeSize) => Promise<boolean>;
} | undefined>(undefined);

const kindLabel: Record<CardKind, string> = {
  ...monitorLabels, ...aiLabels,
  referenceMonitor: 'Reference Monitor', typingTrainer: 'Typing Trainer', translationTrainer: 'Translation Trainer', color: 'Color', projectSetup: 'Project Setup',
  layout: 'Framework', documents: 'Documentation', converter: 'Converter', compressor: 'Compressor', saver: 'Saver', metadataCleaner: 'Metadata Cleaner',
  contentRedaction: 'Content Redaction',
  terminal: 'Terminal', signalButton: 'Signal Button', signalSchedule: 'Signal Schedule', signalTimer: 'Signal Timer', signalDelay: 'Signal Delay', indicator: 'Indicator', simpleEditor: 'Editor',
  fileTypeFilter: 'File Type Filter', fileExtensionFilter: 'File Extension Filter',
  calendar: 'Calendar', sources: 'Sources', notes: 'Note', asset: 'File', checklist: 'Checklist', directory: 'Directory', gallery: 'Gallery', dataset: 'Dataset', scheme: 'Schematic', site: 'Web', cinemaViewer: 'Cinema', collection: 'Gallery',
  research: 'Research', intelligent: 'Intelligent', editor: 'Pipeline', git: 'Git', analysis: 'Palette', palette: 'Palette', metadata: 'Metadata Inspection', linkInspection: 'Link Inspection', comparison: 'Comparison', arrow: 'Arrow', group: 'Group', junction: 'Junction', pool: 'Pool', unresolved: 'Unavailable Plain',
};
const kindIcon = {
  ...aiIcons,
  vectorscope: CircleDot, histogram: ChartNoAxesColumn, rgbParade: AudioLines, waveform: Activity,
  falseColor: SwatchBook, stopZone: SquareStack, zebra: AlignJustify, referenceMonitor: Monitor, typingTrainer: Keyboard, translationTrainer: Languages, color: Droplet, projectSetup: ProjectSetupIcon, wavelength: Rainbow,
  frequencySpectrum: ChartSpline, spectrogram: ChartBarStacked, audioWaveform: Waves, oscilloscope: SquareActivity,
  layout: PanelsTopLeft, documents: Files, converter: FileCog, compressor: Package, saver: SaveToDisk, metadataCleaner: Eraser,
  contentRedaction: ScanLine,
  terminal: TerminalIcon, signalButton: Zap, signalSchedule: CalendarClock, signalTimer: Timer, signalDelay: Hourglass, indicator: Lightbulb, simpleEditor: SlidersHorizontal,
  fileTypeFilter: Filter, fileExtensionFilter: ListFilter,
  calendar: CalendarDays, sources: Bookmark, notes: StickyNote, asset: FileText, checklist: ListChecks, directory: FolderOpen, gallery: Grid2X2, dataset: Table2, scheme: Network, site: Globe, cinemaViewer: Clapperboard, collection: Images,
  research: BookOpenText, intelligent: BrainCircuit, editor: Workflow, git: GitBranch, analysis: ChartScatter, palette: Palette, metadata: FileSearch, linkInspection: ShieldCheck, comparison: Columns2, arrow: ArrowUpRight, group: Square, junction: Waypoints, pool: Layers, unresolved: Box,
};
const plainTypes: Record<Exclude<AddKind, 'note'>, string> = { ...aiTypes, ...scopeTypes, color: colorType, projectSetup: projectSetupType, referenceMonitor: referenceMonitorType, typingTrainer: typingTrainerType, translationTrainer: translationTrainerType, ...audioScopeTypes, ...workflowTypes, ...fileFilterTypes, indicator: indicatorType, calendar: 'forge.calendar', sources: 'forge.sources', checklist: checklistType, directory: directoryType, gallery: galleryType, dataset: datasetType, scheme: schemeType, site: siteType, cinemaViewer: cinemaType, research: researchType, intelligent: intelligentType, editor: editorType, git: gitType, pool: poolType, ...analysisTypes };
function newSpaceNode(kind: AddKind, position: ProjectPosition, site?: SiteData): ProjectNode {
  return {
    id: crypto.randomUUID(), position, label: kind === 'note' ? 'Untitled note' : kindLabel[kind],
    content: kind === 'note' ? { kind: 'note', text: '' } : {
      kind: 'portal', plainId: crypto.randomUUID(), typeId: plainTypes[kind],
      schemaVersion: 1, payload: kind === 'dataset' ? '{"columns":[],"rows":[]}'
        : kind === 'calendar' ? '{"entries":[]}'
        : kind === 'pool' ? 'null'
        : kind === 'scheme' ? '{"elements":[],"lines":[],"viewport":{"x":0,"y":0,"zoom":1}}'
        : kind === 'site' ? JSON.stringify(site ?? { reference: null })
        : kind === 'cinemaViewer' ? JSON.stringify({ url: null, sessions: [] })
        : kind === 'research' ? '{"sources":[],"citations":[],"conclusions":[]}'
        : kind === 'intelligent' ? '{"results":[]}'
        : kind === 'editor' ? JSON.stringify({ recipe: null, exports: [], canvas: newEditorCanvas() } satisfies EditorDocument)
        : kind === 'palette' ? JSON.stringify({ colors: defaultPaletteColors })
        : kind === 'metadataCleaner' ? '{"config":{"cleanerOptionsSchemaVersion":2,"mode":"safe"}}'
        : kind === 'checklist' || kind === 'gallery' ? '{"items":[]}' : '{}',
    },
  };
}

const fixture = new URLSearchParams(location.search).get('fixture');
const fitShortcutLabel = 'Space × 2';
const largeFixture = fixture === '500';
const sampleEnabled = fixture === 'sample' || largeFixture;

const sample: CardNode[] = [
  { id: 'brief', type: 'card', position: { x: 96, y: 120 }, data: { kind: 'notes', title: 'Shoot brief', description: '' } },
  { id: 'gallery', type: 'card', position: { x: 456, y: 78 }, data: { kind: 'collection', title: 'Visual references', description: 'Reference collection' } },
  { id: 'palette', type: 'card', position: { x: 804, y: 229 }, data: { kind: 'analysis', title: 'Color study', description: 'Connect an image collection to calculate dominant colors.' } },
];

function initialNodes(): CardNode[] {
  if (!sampleEnabled) return [];
  if (!largeFixture) return sample;
  return Array.from({ length: 500 }, (_, index) => ({
    id: 'element-' + index,
    type: 'card',
    position: { x: (index % 25) * 310, y: Math.floor(index / 25) * 200 },
    data: { kind: index % 2 === 0 ? 'collection' : 'analysis', title: 'Fixture ' + (index + 1), description: 'Performance fixture' },
  }));
}

function initialEdges(): Edge[] {
  if (!sampleEnabled) return [];
  if (!largeFixture) return [{ id: 'sample-link', source: 'gallery', target: 'palette', type: 'orthogonal' }];
  return Array.from({ length: 1000 }, (_, index) => {
    const source = 2 * (index % 250);
    return { id: 'edge-' + index, source: 'element-' + source, target: 'element-' + ((source + 1 + Math.floor(index / 250) * 50) % 500), type: 'orthogonal' };
  });
}

const PalettePreviewContext = React.createContext<ReturnType<typeof useLivePalettes>>(new Map());
const MetadataPreviewContext = React.createContext<ReturnType<typeof useLiveMetadata>>(new Map());
const FileFilterPortsContext = React.createContext<FileFilterPorts>({});

function fileFilterOutputPorts(state: FileFilterPorts[string] | undefined): Port[] | undefined {
  return state?.outputs.map(({ id, label, count }) => ({ id, label, types: ['FileCollection'], description: `${count} ${count === 1 ? 'file' : 'files'}` }));
}
const WorkflowActionsContext = React.createContext<{
  status: ReadonlyMap<string, WorkflowStatus>; signalSchedules: Record<string, number>; busy: boolean; signalLocked: boolean;
  linkedExportPaths: ReadonlyMap<string, LinkedExportPath>;
  calendarSchedules: ReadonlyMap<string, readonly CalendarEntry[]>;
  converterInputs: ReadonlyMap<string, boolean>; revision: number;
  save: (id: string, config: WorkflowConfig) => Promise<boolean>; run: (id: string, afterWrites?: boolean) => void;
} | undefined>(undefined);
const ScopeSourceContext = React.createContext<ReadonlyMap<string, ScopeSource>>(new Map());
const AudioScopeSourceContext = React.createContext<ReadonlyMap<string, AudioScopeSource>>(new Map());
const WebSourcesContext = React.createContext<ReadonlyMap<string, WebSource[]>>(new Map());
const CalendarTasksContext = React.createContext<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
const EditorImagesContext = React.createContext<ReturnType<typeof editorImages>>(new Map());

const SpaceArrowEdit = React.createContext<(id: string, drawing: ArrowDrawing) => void>(() => {});

function Card({ id, data, selected, width, height, positionAbsoluteX, positionAbsoluteY }:
  Pick<NodeProps<CardNode>, 'id' | 'data' | 'selected' | 'width' | 'height' | 'positionAbsoluteX' | 'positionAbsoluteY'>) {
  const draggingPreview = React.useContext(CanvasPreviewContext);
  const updateNodeInternals = useUpdateNodeInternals();
  const filter = isFileFilterKind(data.kind);
  const filterState = React.useContext(FileFilterPortsContext)[id];
  const [snapshot, setSnapshot] = useState(false);
  const handleKey = data.kind === 'development' ? String(snapshot) : filter ? filterState?.outputs.map(port => port.id).join(',') ?? ''
    : data.kind === 'simpleEditor' ? data.editorInput?.asset.format ?? '' : data.poolOutputs?.map(port => port.id).join(',');
  useLayoutEffect(() => {
    if (!draggingPreview && handleKey !== undefined) updateNodeInternals(id);
  }, [draggingPreview, id, handleKey, updateNodeInternals]);
  const Icon = kindIcon[data.kind];
  const isNote = data.kind === 'notes';
  const isChecklist = data.kind === 'checklist';
  const hasGalleryMedia = Boolean(data.images?.length);
  const { getZoom } = useReactFlow();
  const cardSizing = React.useContext(CardResizeContext);
  const sizing = draggingPreview ? undefined : cardSizing;
  const editArrow = React.useContext(SpaceArrowEdit);
  const palette = React.useContext(PalettePreviewContext).get(id);
  const metadata = React.useContext(MetadataPreviewContext).get(id);
  const editedImage = React.useContext(EditorImagesContext).get(id)?.output;
  const linkedWorkbook = React.useContext(LiveDatasets).get(id);
  const webSources = React.useContext(WebSourcesContext).get(id);
  const calendarTasks = React.useContext(CalendarTasksContext).get(id);
  const workflow = React.useContext(WorkflowActionsContext);
  const revisionStatus = data.kind === 'documents' ? workflow?.status.get(id) : undefined;
  const scopeSource = React.useContext(ScopeSourceContext).get(id);
  const isScope = scopeKind(data.kind);
  const audioSource = React.useContext(AudioScopeSourceContext).get(id);
  const isAudioScope = audioScopeKind(data.kind);
  const preview = useSpacePreviewVisibility(!draggingPreview && Boolean(isAiKind(data.kind) || data.asset || data.editor || data.editorInput || data.images || data.dataset || isScope || isAudioScope || isNote ||
    data.kind === 'directory' || data.kind === 'metadata' || data.kind === 'comparison' || data.kind === 'converter' ||
    data.kind === 'metadataCleaner' || data.kind === 'pool' || data.kind === 'layout'));
  const resizing = useCardResize(data.kind === 'junction' ? 24 : data.arrow ? 40 : isChecklist ? 224 : 152, getZoom,
    next => sizing?.resize(id, next) ?? Promise.resolve(false), isNote, sizing?.grid, positionAbsoluteX, positionAbsoluteY);
  const dimensions = resizing.preview ?? data.size;
  const resizeHandle = sizing && !data.provisional && <button type="button" className="card-resize nodrag nopan nokey" aria-label={'Resize ' + data.title}
    disabled={sizing.disabled || resizing.saving} {...resizing.handle} />;
  if (data.kind === 'junction') {
    const { inputs, outputs } = dataPorts(data.kind, undefined, data.routedType);
    const title = data.title + ' · ' + data.routedType;
    return <article ref={resizing.card} className={'card junction-card' + (selected ? ' selected' : '')}
      aria-label={title} title={title} data-space-color={data.color} style={{ width: dimensions?.width, height: dimensions?.height }}>
      <SpacePort type="target" port={inputs[0]} connectable={!sizing?.disabled} />
      <span className="junction-label">{data.routedType}</span>
      <SpacePort type="source" port={outputs[0]} connectable={!sizing?.disabled} />
      {resizeHandle}
    </article>;
  }
  if (data.arrow) {
    const w = Math.max(40, dimensions?.width ?? 160);
    const h = Math.max(40, dimensions?.height ?? 64);
    const { kind, points: normalized } = data.arrow;
    const points = normalized.map(point => ({ x: point.x * w, y: point.y * h }));
    const editable = selected && !sizing?.disabled;
    return <article ref={resizing.card} className={'card arrow-card' + (selected ? ' selected' : '')} aria-label={data.title}
      data-space-color={data.color} style={{ width: w, height: h }}>
      <svg viewBox={`0 0 ${w} ${h}`} aria-hidden={!editable || undefined}>
        {editable ? <EditableArrowPath points={points} onEdit={(index, delta) => {
          const updated = points.map((point, i) => ({
            x: positionAbsoluteX + point.x + (i === index ? delta.x : 0),
            y: positionAbsoluteY + point.y + (i === index ? delta.y : 0),
          }));
          if (updated.some(point => point.x !== updated[0].x || point.y !== updated[0].y)) editArrow(id, { kind, points: updated });
        }} /> : <ArrowPath interactive points={points} />}
      </svg>
      {resizeHandle}
    </article>;
  }
  if (isNote || data.checklist) return <CanvasTextCard id={id} title={data.title} text={data.description} checklist={data.checklist}
    selected={selected ?? false} ready={Boolean(width && height)} cardRef={resizing.card} bodyRef={preview.observe}
    size={dimensions && { width: dimensions.width, minHeight: isNote ? undefined : dimensions.height }}
    resizeHandle={resizeHandle} noteValues={!draggingPreview && isNote && <LinkedNoteValues nodeId={id} active={preview.near} />}
    connectable={!data.provisional} spaceColor={data.color} />;
  const ports = dataPorts(data.kind, data.asset?.format ?? data.editorInput?.asset.format, data.routedType, fileFilterOutputPorts(filterState));
  if (data.kind === 'indicator') return <SignalIndicator title={data.title} selected={selected} color={data.color}
    status={workflow?.status.get(id)}
    input={<SpacePort type="target" port={ports.inputs[0]} connectable={!data.provisional} />} />;
  if (isSignalKind(data.kind)) return <SignalControls kind={data.kind} title={data.title} selected={selected} color={data.color}
    settings={data.workflow?.config ?? {}} nextAt={workflow?.signalSchedules[id]}
    schedules={workflow?.calendarSchedules.get(id)}
    disabled={!workflow || (workflow.busy && !(data.kind === 'signalButton' &&
      [...workflow.status.values()].some(status => status.terminal && status.state === 'running'))) || (data.kind === 'signalButton' ? workflow.signalLocked : Boolean(sizing?.disabled))}
    status={workflow?.status.get(id)} onSave={config => workflow?.save(id, config) ?? Promise.resolve(false)}
    onRun={() => workflow?.run(id, true)}
    input={ports.inputs[0] && <SpacePort type="target" port={ports.inputs[0]} connectable={!data.provisional} />}
    output={<SpacePort type="source" port={ports.outputs[0]} connectable={!data.provisional} />} />;
  if (data.kind === 'development' && !snapshot) {
    ports.inputs = ports.inputs.filter(port => port.id !== 'trigger');
    ports.outputs = ports.outputs.filter(port => port.id !== 'signal');
  }
  const outputs = data.kind === 'collection' ? [undefined] : [...(data.poolOutputs ?? []), ...ports.outputs];
  const showOutputRows = outputs.length > 0;
  const datasetExportStatus = data.dataset ? workflow?.status.get(id) : undefined;
  return <article ref={resizing.card} className={'card'
    + (isAiKind(data.kind) ? ' ai-node ai-' + data.kind : '')
    + (hasGalleryMedia ? ' gallery-card' : '') + (data.calendar ? ' calendar-card' : '')
    + (data.kind === 'layout' ? ' layout-card' : '')
    + (filter ? ' file-filter-card' : '')
    + (showOutputRows ? ' card-with-output-list' : '') + (selected ? ' selected' : '')}
    data-missing-assets={data.missingAssets?.length || undefined}
    data-space-color={data.color} style={dimensions && { width: dimensions.width, minHeight: dimensions.height }}
    aria-label={isAiKind(data.kind) || data.kind === 'projectSetup' || filter || hasGalleryMedia || data.kind === 'metadataCleaner' || data.kind === 'metadata' || data.kind === 'contentRedaction' ? data.title : undefined}>
    <div className="card-head">
      <Icon size={14} aria-hidden />
      <strong className="card-title">{data.title}</strong>
      {!filter && !aiOperator(data.kind) && data.kind !== 'projectSetup' && !workflowCardOnly(data.kind) && <ArrowUpRight size={15} aria-hidden />}
    </div>
    <div className="card-body" ref={preview.observe}>
      {data.missingAssets?.length ? <div className="missing-asset" role="status">
        <span>{data.missingAssets.length === 1 ? 'Missing file' : 'Missing files'}</span>
        <span>{data.missingAssets.join(' · ')}</span>
      </div> : filter ? !showOutputRows && <div className="card-preview">{filterState?.error ?? 'No matching files'}</div>
        : data.kind === 'directory' && sizing?.projectId ? <DirectoryCardPreview projectId={sizing.projectId} nodeId={id}
          scope={data.directoryScope ?? rootDirectoryScope} active={preview.near && sizing.visible && !sizing.disabled} />
        : data.kind === 'pool' && sizing?.projectId ? <PoolPreview projectId={sizing.projectId} nodeId={id} revision={workflow?.revision ?? 0}
          active={preview.near && sizing.visible && !workflow?.busy} />
        : data.images && sizing?.projectId ? <GalleryCardPreview projectId={sizing.projectId} nodeId={id} items={data.images}
          active={preview.near && sizing.visible && !sizing.disabled} />
        : data.kind === 'palette' ? <PaletteCardPreview result={palette} />
        : data.kind === 'linkInspection' ? <LinkCard report={data.linkReport} />
        : data.kind === 'metadata' && sizing?.projectId ? <MetadataCardPreview projectId={sizing.projectId} targetId={id}
          result={metadata} active={preview.near && sizing.visible && !sizing.disabled} />
        : data.kind === 'comparison' && sizing?.projectId ? <ComparisonCardPreview projectId={sizing.projectId} targetId={id}
          active={preview.visited} />
        : data.dataset ? <>
          <DatasetPreview projectId={sizing?.projectId ?? ''} nodeId={id} workbook={linkedWorkbook ?? data.dataset}
            editableSheetCount={data.dataset.sheets.length} nearby={preview.near} />
          {datasetExportStatus && <output className="dataset-export-status workflow-status" data-state={datasetExportStatus.state}>
            {datasetExportStatus.state === 'running' ? 'Preparing CSV…' : datasetExportStatus.detail}
          </output>}
        </>
        : isAiKind(data.kind) ? <AiCard key={sizing?.projectId} kind={data.kind} projectId={sizing?.projectId} id={id}
          active={!!sizing?.visible && preview.near && !data.provisional} onSnapshot={setSnapshot} />
        : data.kind === 'projectSetup' ? <ProjectSetupCard key={sizing?.projectId} projectId={sizing?.projectId}
          nodeId={id} disabled={!sizing?.visible || sizing.disabled || Boolean(data.provisional)} />
        : data.kind === 'color' ? <ColorSwatch value={data.previewLines?.[0]} />
        : data.kind === 'typingTrainer' ? <TypingTrainerCard result={data.typing?.lastResult} />
        : data.kind === 'translationTrainer' && data.translation ? <TranslationTrainerCard document={data.translation} />
        : data.kind === 'referenceMonitor' && sizing?.projectId ? <ReferenceMonitor projectId={sizing.projectId}
          nodeId={id} asset={data.asset} active={preview.near && sizing.visible} />
        : isScope ? <SpaceScope id={id} projectId={sizing?.projectId ?? ''} kind={data.kind as ScopeKind}
          source={scopeSource} exposure={data.exposure} active={preview.near && Boolean(sizing?.visible)} />
        : isAudioScope ? <SpaceAudioScope kind={data.kind as AudioScopeKind} source={audioSource}
          active={preview.near && Boolean(sizing?.visible)} />
        : data.workflow && workflow && data.kind === 'converter' ? <ConverterControls
          projectId={sizing?.projectId} targetId={id} revision={workflow.revision} active={preview.near && Boolean(sizing?.visible)}
          connected={workflow.converterInputs.has(id)} directory={workflow.converterInputs.get(id) === true}
          settings={data.workflow.config} status={workflow.status.get(id)} disabled={workflow.busy || Boolean(sizing?.disabled)}
          onSave={config => workflow.save(id, config)} />
        : data.workflow && workflow && data.kind === 'compressor' ? <CompressorControls
          settings={data.workflow.config} status={workflow.status.get(id)} disabled={workflow.busy || Boolean(sizing?.disabled)}
          onSave={config => workflow.save(id, config)} />
        : data.kind === 'metadataCleaner' && data.workflow && workflow ? <MetadataCleanerPreview
          projectId={sizing?.projectId} targetId={id} revision={workflow.revision} active={preview.near && Boolean(sizing?.visible)}
          settings={data.workflow.config} disabled={workflow.busy || Boolean(sizing?.disabled)}
          status={workflow.status.get(id)} onSave={config => workflow.save(id, config)} />
        : data.kind === 'contentRedaction' ? <span>{workflow?.status.get(id)?.detail ?? 'Review and approve masks'}</span>

        : data.workflow && workflow && workflowCardOnly(data.kind) ? <WorkflowControls kind={data.kind as WorkflowKind}
          projectId={sizing?.projectId} linkedExportPath={workflow.linkedExportPaths.get(id)}
          settings={data.workflow.config} disabled={workflow.busy || Boolean(sizing?.disabled)}
          status={workflow.status.get(id)} onSave={config => workflow.save(id, config)} onRun={() => workflow.run(id)} />
        : data.kind === 'terminal' && sizing?.projectId ? <TerminalView preview projectId={sizing.projectId} nodeId={id}
          name={data.editorInput?.asset.name} status={workflow?.status.get(id)} />
        : data.kind === 'simpleEditor' ? data.editorInput && sizing?.projectId
          ? <>
            <EditorCardPreview key={sizing.projectId + ':' + data.editorInput.nodeId + ':' + data.editorInput.asset.versionId}
              projectId={sizing.projectId} nodeId={id} input={data.editorInput} active={preview.near && sizing.visible} />
            {ports.outputs.some(port => port.id === 'signal') && <EditorRenderProgress status={workflow?.status.get(id)}
              sourceVersion={data.editorInput.asset.versionId} />}
          </>
          : <span>Connect a file</span>
        : data.kind === 'layout' && data.workflow && sizing?.projectId ? <LayoutCardPreview key={`${sizing.projectId}:${id}`}
          projectId={sizing.projectId} nodeId={id} config={data.workflow.config} importRevision={JSON.stringify(data.workflow.layoutImports ?? [])}
          ready={preview.visited} active={preview.near && sizing.visible && !data.provisional} />
        : data.workflow ? <div className="card-preview">
          {revisionStatus && <RevisionStatus status={revisionStatus} />}
          {(!revisionStatus || revisionStatus.state === 'done') &&
            (data.workflow.count ? data.workflow.count + ' output files' : 'No output files')}
        </div>
        : data.calendar && sizing?.projectId ? <CalendarCardPreview projectId={sizing.projectId} nodeId={id}
          entries={data.calendar} done={calendarTasks} />
        : data.kind === 'sources' ? <div className="card-preview">{webSources?.length ?? 0} {webSources?.length === 1 ? 'link' : 'links'}</div>
        : data.site || data.cinema ? <SiteCardPreview projectId={sizing?.projectId ?? ''} nodeId={id}
          address={data.cinema?.url ?? data.site?.url ?? data.site?.reference?.url} visible={Boolean(sizing?.visible)} />
        : data.scheme ? <SchemePreview document={data.scheme} />
        : data.editor ? editedImage && sizing?.projectId && <CanvasFilePreview
          key={editedImage.asset.versionId} projectId={sizing.projectId} nodeId={editedImage.nodeId} asset={editedImage.asset}
          active={preview.visited && sizing.visible} />
        : <div className="card-preview">
          <span>{data.description}</span>
          {data.previewLines?.length ? <ul>{data.previewLines.map((line, index) => <li key={index}>{line}</li>)}</ul> : null}
          {data.asset && sizing?.projectId && <CanvasFilePreview key={data.asset.versionId}
            projectId={sizing.projectId} nodeId={id} asset={data.asset} active={preview.visited && sizing.visible}
            player={{ visible: sizing.visible, near: preview.near }} />}
        </div>}
    </div>
    {resizeHandle}
    <CardOutputs outputs={outputs} labeledInputs={ports.inputs} connectable={!data.provisional} />
    {data.kind === 'site' && <div className="gallery-legacy-port" aria-hidden="true">
      <SpacePort type="source" port={{ id: 'quote', types: ['TextContent'] }} connectable={false} />
    </div>}
    {data.kind === 'scheme' && <div className="gallery-legacy-port" aria-hidden="true">
      <SpacePort type="source" port={{ id: 'text', types: ['TextContent'] }} connectable={false} />
    </div>}
    {data.kind === 'gallery' && <div className="gallery-legacy-port" aria-hidden="true">
      <SpacePort type="source" port={{ id: 'files', types: ['FileCollection'] }} connectable={false} />
    </div>}
  </article>;
}

type InputBranch = { index: number; count: number };

function OrthogonalEdge(props: EdgeProps) {
  const branch = props.data?.inputBranch as InputBranch | undefined;
  if (branch && props.sourcePosition === Position.Right && props.targetPosition === Position.Left) {
    const { sourceX, sourceY, targetX, targetY } = props;
    const lane = branch.index - (branch.count - 1) / 2;
    const laneY = targetY + lane * 24;
    const clearance = targetX - sourceX;
    const lead = clearance > 0 ? Math.min(112, Math.max(52, clearance * .55)) : 112;
    const approachX = targetX - lead;
    const mergeX = targetX - 32;
    const [approach] = getSmoothStepPath({
      ...props, targetX: approachX, targetY: laneY, borderRadius: 0, offset: 12,
      stepPosition: (branch.index + 1) / (branch.count + 1),
      centerY: (sourceY + laneY) / 2 + lane * 12,
    });
    const path = approach + `H${mergeX}V${targetY}H${targetX}`;
    return <BaseEdge id={props.id} path={path} interactionWidth={9} markerEnd={props.markerEnd} label={props.label}
      labelX={(approachX + mergeX) / 2} labelY={laneY} />;
  }
  const [edgePath, labelX, labelY] = getSmoothStepPath({ ...props, borderRadius: 0 });
  return <BaseEdge id={props.id} path={edgePath} interactionWidth={9} markerEnd={props.markerEnd} label={props.label}
    labelX={labelX} labelY={labelY} />;
}

const GroupEditingContext = React.createContext<{
  editing?: string;
  finishName: (id: string, label?: string) => void;
  resize: (id: string, frame: ProjectGroupFrame) => Promise<boolean>;
} | undefined>(undefined);

function GroupCard({ id, data, selected, positionAbsoluteX: x, positionAbsoluteY: y }: NodeProps<CardNode>) {
  const sizing = React.useContext(CardResizeContext);
  const editing = React.useContext(GroupEditingContext);
  const { getZoom } = useReactFlow();
  const resizing = useCardResize(24, getZoom, size => editing?.resize(id, { size, position: { x, y } }) ?? Promise.resolve(false),
    false, sizing?.grid, x, y);
  return <article className="space-group" data-selected={selected} data-space-color={data.color} ref={resizing.card}
    style={resizing.preview ?? data.size} aria-label={data.title || 'Untitled group'}>
    {['top', 'right', 'bottom', 'left'].map(side => <span className={'space-group-handle space-group-' + side} key={side} />)}
    {editing?.editing === id ? <input className="space-group-name nodrag nopan nokey" aria-label="Group name" maxLength={240}
      defaultValue={data.title} autoFocus onFocus={event => event.currentTarget.select()}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onBlur={event => editing.finishName(id, event.currentTarget.value)}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') editing.finishName(id);
        else event.currentTarget.blur();
      }} /> : data.title && <span className="space-group-name space-group-handle">{data.title}</span>}
    {selected && sizing && <button type="button" className="card-resize space-group-resize nodrag nopan nokey" aria-label="Resize group"
      disabled={sizing.disabled || resizing.saving} {...resizing.handle} />}
  </article>;
}

const nodeTypes = { card: Card, groupFrame: GroupCard };

function groupCard(group: ProjectGroup, frame: ProjectGroupFrame, selected: boolean): CardNode {
  return { id: group.id, type: 'groupFrame', position: frame.position, selected, className: 'space-group-node',
    dragHandle: '.space-group-handle', zIndex: -1, ariaLabel: group.label || 'Untitled group',
    data: { kind: 'group', title: group.label ?? '', description: '', groupId: group.id, size: frame.size, color: group.color, legacyGroup: !group.frame } };
}
const edgeTypes = { orthogonal: OrthogonalEdge };
const defaultEdgeOptions = { type: 'orthogonal', markerEnd: { type: MarkerType.ArrowClosed, color: '#292927' } };

function poolOutputId(link: DataLink) {
  return 'pool-' + link.id;
}

function poolOutputLabel(link: DataLink, target?: CardData) {
  if (target && audioScopeKind(target.kind)) return 'Audio';
  if (target?.kind === 'dataset' && link.target.portId === 'data') return 'Tables';
  if (target && (scopeKind(target.kind) || ['comparison', 'palette', 'gallery', 'editor'].includes(target.kind))) return 'Visuals';
  return link.dataType;
}

function dataLinkEdges(links: DataLink[], nodes: CardNode[]): Edge[] {
  const incoming = new Map<string, DataLink[]>();
  const cards = new Map(nodes.map(node => [node.id, node.data]));
  for (const link of links) {
    const source = cards.get(link.source.nodeId);
    if (source?.kind === 'comparison') continue;
    if (cards.get(link.target.nodeId)?.kind === 'editor' && source && source.kind !== 'junction' &&
      !editorSource(source.kind, source.asset?.format, link.source.portId)) continue;
    if (cards.get(link.target.nodeId)?.kind === 'comparison' && source && source.kind !== 'junction' &&
      !comparisonSource(source.kind, source.asset?.format, link.source.portId)) continue;
    const targetKind = cards.get(link.target.nodeId)?.kind;
    if (targetKind && scopeKind(targetKind) && source && source.kind !== 'junction' && source.kind !== 'pool' &&
      !scopeSource(source.kind, source.asset?.format, link.source.portId)) continue;
    if (targetKind && audioScopeKind(targetKind) && source && source.kind !== 'junction' && source.kind !== 'pool' &&
      !audioScopeSource(source.kind, source.asset?.format, link.source.portId)) continue;
    if (targetKind === 'documents' && link.target.portId === 'directory') continue;
    const key = link.target.nodeId + ':' + displayInputPort(targetKind, link.target.portId);
    const group = incoming.get(key);
    if (group) group.push(link);
    else incoming.set(key, [link]);
  }
  return [...incoming.values()].flatMap(group => group.map((link, index) => {
    const source = cards.get(link.source.nodeId);
    const poolOutput = source?.kind === 'pool' && link.source.portId === 'out';
    const sourceHandle = poolOutput ? poolOutputId(link) :
      source?.kind === 'asset' ? 'file' : source?.kind === 'gallery' && link.source.portId === 'files' &&
      cards.get(link.target.nodeId)?.kind === 'comparison' ? 'images' : link.source.portId;
    const port = group.length > 1 && source
      ? dataPorts(source.kind, source.asset?.format).outputs.find(port => port.id === sourceHandle)
      : undefined;
    return {
      id: link.id, source: link.source.nodeId, sourceHandle,
      target: link.target.nodeId, targetHandle: displayInputPort(cards.get(link.target.nodeId)?.kind, link.target.portId), type: 'orthogonal',
      label: source?.kind === 'junction' || cards.get(link.target.nodeId)?.kind === 'junction' ? undefined :
        poolOutput ? poolOutputLabel(link, cards.get(link.target.nodeId)) : port ? outputLabel(port) : link.dataType,
      data: group.length > 1 ? { inputBranch: { index, count: group.length } } : undefined,
    };
  }));
}

function previewText(value: string) {
  return value.length > 360 ? value.slice(0, 360) + '…' : value;
}

function projectCard(node: ProjectNode, groupId?: string): CardNode {
  const card = projectCardContent(node, groupId);
  const size = isSignalKind(card.data.kind) ? signalInstrumentSize : card.data.kind === 'indicator' ? indicatorSize : node.size;
  return { ...card, data: { ...card.data, size, color: node.color } };
}

function projectCardContent(node: ProjectNode, groupId?: string): CardNode {
  const content = node.content;
  const base = { id: node.id, type: 'card' as const, position: node.position };
  if (content.kind === 'portal' && content.typeId === indicatorType && content.schemaVersion === 1) {
    return { ...base, data: { kind: 'indicator', title: node.label, description: '', groupId } };
  }
  if (content.kind === 'portal' && content.typeId === junctionType && content.schemaVersion === 1) {
    return { ...base, data: { kind: 'junction', title: node.label, description: '', routedType: JSON.parse(content.payload) as DataType, groupId } };
  }
  if (content.kind === 'portal' && content.typeId === poolType && content.schemaVersion === 1) {
    return { ...base, data: { kind: 'pool', title: node.label, description: '', poolOutputs: [], groupId } };
  }
  if (content.kind === 'portal' && content.schemaVersion === 1) {
    const ai = (Object.keys(aiTypes) as AiKind[]).find(kind => aiTypes[kind] === content.typeId);
    if (ai) return { ...base, data: { title: node.label, kind: ai, description: '', groupId } };
    if (content.typeId === projectSetupType) {
      return { ...base, data: { title: node.label, kind: 'projectSetup', description: '', groupId } };
    }
    if (content.typeId === colorType) {
      return { ...base, data: { title: node.label, kind: 'color', description: '', groupId, previewLines: [readColor(content.payload)] } };
    }
    const filter = (Object.keys(fileFilterTypes) as FileFilterKind[]).find(kind => fileFilterTypes[kind] === content.typeId);
    if (filter) return { ...base, data: { kind: filter, title: node.label, description: '', groupId } };
  }
  if (content.kind === 'portal' && content.typeId === arrowType && content.schemaVersion === 1) {
    const arrow = readArrow(content.payload);
    if (arrow) return { ...base, className: 'space-arrow-node', data: { kind: 'arrow', arrow, title: node.label, description: '', groupId } };
  }
  if (content.kind === 'asset') {
    const { asset } = content;
    return { ...base, data: {
      kind: 'asset', title: node.label, asset, groupId,
      description: asset.format.toUpperCase() + ' · ' + formatBytes(asset.bytes),
    } };
  }
  if (content.kind === 'portal' && content.typeId === checklistType && content.schemaVersion === 1) {
    const checklist = JSON.parse(content.payload) as ChecklistData;
    return { ...base, data: { title: node.label, kind: 'checklist', description: checklistSummary(checklist.items), checklist, groupId } };
  }
  if (content.kind === 'portal' && content.typeId === datasetType && content.schemaVersion === 1) {
    return { ...base, data: { title: node.label, kind: 'dataset', description: '',
      dataset: datasetFromPayload(content.payload), groupId } };
  }
  if (content.kind === 'portal' && content.typeId === schemeType && content.schemaVersion === 1) {
    const scheme = JSON.parse(content.payload) as SchemeDocument;
    return { ...base, data: {
      title: node.label === 'Scheme' ? kindLabel.scheme : node.label, kind: 'scheme', scheme, groupId,
      description: '',
    } };
  }
  if (content.kind === 'portal' && content.schemaVersion === 1) {
    if (content.typeId === typingTrainerType) {
      return { ...base, data: { title: node.label, kind: 'typingTrainer', description: '', groupId,
        typing: typingDocument(content.payload) } };
    }
    if (content.typeId === translationTrainerType) {
      return { ...base, data: { title: node.label, kind: 'translationTrainer', description: '', groupId,
        translation: translationDocument(content.payload) } };
    }
    if (content.typeId === referenceMonitorType) {
      const asset = JSON.parse(content.payload) as AssetRef;
      return { ...base, data: { title: node.label, kind: 'referenceMonitor', description: '', groupId,
        asset: asset.versionId ? asset : undefined } };
    }
    const scopeKind = (Object.keys(scopeTypes) as ScopeKind[]).find(kind => scopeTypes[kind] === content.typeId);
    if (scopeKind) {
      let exposure: ExposureSettings | undefined;
      if (exposureKind(scopeKind)) {
        try { exposure = exposureSettings(JSON.parse(content.payload).config); } catch { exposure = exposureSettings(null); }
      }
      return { ...base, data: { title: monitorCardTitle(scopeKind, node.label), kind: scopeKind, description: '', groupId, exposure } };
    }
    const audioScope = (Object.keys(audioScopeTypes) as AudioScopeKind[]).find(kind => audioScopeTypes[kind] === content.typeId);
    if (audioScope) return { ...base, data: { title: monitorCardTitle(audioScope, node.label), kind: audioScope, description: '', groupId } };
    const workflowKind = (Object.keys(workflowTypes) as WorkflowKind[]).find(kind => workflowTypes[kind] === content.typeId);
    if (workflowKind || content.typeId === 'forge.signal') {
      const document = JSON.parse(content.payload) as { config?: WorkflowConfig; output?: GalleryItem[]; layoutImports?: GalleryItem[] };
      const kind = workflowKind ?? legacySignalKind(document.config ?? {});
      const title = (!workflowKind && node.label === 'Signal') ||
        (kind === 'documents' && ['Documents', 'Documentary'].includes(node.label)) ||
        (kind === 'layout' && node.label === 'Layout') ? kindLabel[kind] : node.label;
      return { ...base, data: { title, kind,
        workflow: { config: document.config ?? {}, count: document.output?.length ?? 0,
          outputVersion: document.output?.[0]?.versionId, layoutImports: document.layoutImports }, groupId, description: '' } };
    }
  }
  if (content.kind === 'portal' && content.typeId === plainTypes.calendar && content.schemaVersion === 1) {
    const { entries } = JSON.parse(content.payload) as { entries: CalendarEntry[] };
    return { ...base, data: { title: node.label, kind: 'calendar', calendar: entries, groupId, description: '' } };
  }
  if (content.kind === 'portal' && content.typeId === plainTypes.sources && content.schemaVersion === 1) {
    const { links = [] } = JSON.parse(content.payload) as { links?: SourceBookmark[] };
    return { ...base, data: { title: node.label, kind: 'sources', sources: links, groupId, description: '' } };
  }
  if (content.kind === 'portal' && content.typeId === siteType && content.schemaVersion === 1) {
    const site = JSON.parse(content.payload) as SiteData;
    return { ...base, data: {
      title: node.label === 'Site' ? kindLabel.site : node.label, kind: 'site', site, groupId, description: '',
    } };
  }
  if (content.kind === 'portal' && content.typeId === cinemaType && content.schemaVersion === 1) {
    const cinema = JSON.parse(content.payload) as CinemaJournal;
    return { ...base, data: { title: node.label, kind: 'cinemaViewer', cinema, groupId, description: '' } };
  }
  if (content.kind === 'portal' && content.typeId === directoryType && content.schemaVersion === 1) {
    return { ...base, data: { title: node.label, kind: 'directory', description: 'Project files', directoryScope: directoryScope(content.payload), groupId } };
  }
  if (content.kind === 'portal' && content.typeId === researchType && content.schemaVersion === 1) {
    const research = JSON.parse(content.payload) as ResearchDocument;
    return { ...base, data: { title: node.label, kind: 'research', research, groupId,
      description: research.sources.length + ' sources · ' + research.citations.length + ' citations',
      previewLines: research.sources.slice(0, 4).flatMap(source => source.versions.find(version => version.revision === source.activeRevision)?.title ?? []) } };
  }
  if (content.kind === 'portal' && content.typeId === intelligentType && content.schemaVersion === 1) {
    const { results } = JSON.parse(content.payload) as { results: ModelResult[] };
    return { ...base, data: { title: node.label, kind: 'intelligent', results, groupId,
      description: results.length ? results.length + ' saved results' : 'Review linked context and send a request',
      previewLines: results.at(-1)?.text ? [previewText(results.at(-1)!.text)] : undefined } };
  }
  if (content.kind === 'portal' && content.typeId === editorType && content.schemaVersion === 1) {
    const editor = JSON.parse(content.payload) as EditorDocument;
    return { ...base, data: { title: node.label, kind: 'editor', editor, groupId, description: '' } };
  }
  if (content.kind === 'portal' && content.typeId === gitType && content.schemaVersion === 1) {
    return { ...base, data: { kind: 'git', title: node.label, description: 'Local repository', groupId } };
  }
  if (content.kind === 'portal' && content.schemaVersion === 1) {
    if (content.typeId === galleryType) {
      const { items } = JSON.parse(content.payload) as { items: GalleryItem[] };
      return { ...base, data: { title: node.label, kind: 'gallery', description: items.length + ' media items', images: items, groupId } };
    }
    const analysis = (Object.keys(analysisTypes) as AnalysisKind[]).find(kind => analysisTypes[kind] === content.typeId);
    if (analysis) return { ...base, data: { title: analysis === 'metadata' && node.label === 'Metadata' ? kindLabel.metadata : node.label,
      kind: analysis, description: { palette: 'Dominant colors', metadata: 'File properties', linkInspection: 'Link report', comparison: 'Compare two items' }[analysis],
      paletteColors: analysis === 'palette' ? readPaletteColors(content.payload) : undefined,
      linkReport: analysis === 'linkInspection' ? JSON.parse(content.payload) : undefined,
      metadataPrivateData: analysis === 'metadata' && readMetadataPrivateData(content.payload), groupId } };
  }
  return {
    ...base,
    data: {
      title: node.label,
      kind: content.kind === 'note' ? 'notes' : 'unresolved',
      description: content.kind === 'note' ? content.text : content.typeId + ' · type unavailable',
      groupId,
    },
  };
}

function Workspace() {
  const [startingNodes] = useState(initialNodes);
  const [startingEdges] = useState(initialEdges);
  const [nodes, setNodes, onNodesChange] = useNodesState<CardNode>(startingNodes);
  const [directoryEpoch, setDirectoryEpoch] = useState(0);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(startingEdges);
  const [destination, setDestination] = useState<Destination>(() => window.forge && !fixture ? 'Welcome' : 'Space');
  const [diagnosticHealth, setDiagnosticHealth] = useState({ recordingIssue: false, spaceLow: false });
  const [projectTitle, setProjectTitle] = useState(sampleEnabled ? 'Production workspace' : 'No project');
  const [realProject, setRealProject] = useState(false);
  const [tabs, setTabs] = useState<ProjectTab[]>([]);
  const [recentRefresh, setRecentRefresh] = useState(0);
  const [workflowStatus, setWorkflowStatus] = useState(new Map<string, WorkflowStatus>());
  const [redactionChanges, setRedactionChanges] = useState(new Map<string, number>());
  const [workflowBusy, setWorkflowBusy] = useState(false);
  const [agentPreview, setAgentPreview] = useState<Preview>();
  const workflowRequests = useRef(0);
  const [signalSchedules, setSignalSchedules] = useState<Record<string, number>>({});
  const [webSearchLocation, setWebSearchLocation] = useState<ProjectPosition>();
  const [projectDialog, setProjectDialog] = useState<'save-draft' | 'revert' | 'info'>();
  const [closeIntent, setCloseIntent] = useState<CloseIntent>();
  const [savingToClose, setSavingToClose] = useState(false);
  const [openMenuCount, setOpenMenuCount] = useState(0);
  const menuVisibility = useCallback((open: boolean) => setOpenMenuCount(count => Math.max(0, count + (open ? 1 : -1))), []);
  const [requestedTitle, setRequestedTitle] = useState('');
  const [saveDraftTitle, setSaveDraftTitle] = useState('');
  const [savingDraft, setSavingDraft] = useState(false);
  const temporaryProject = useRef(false);
  const [recoverableDrafts, setRecoverableDrafts] = useState<RecentProject[]>([]);
  const [renameTitle, setRenameTitle] = useState('');
  const nameDraft = useRef<string | undefined>(undefined);
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const [recentLoaded, setRecentLoaded] = useState(false);
  const launchPreferencesApplied = useRef(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('workspace');
  const [selectedComponent, setSelectedComponent] = useState<PipelineComponentId>();

  const [navigationHistory, setNavigationHistory] = useState<WorkspaceLocation[]>([]);
  const fileOrigin = useRef<WorkspaceLocation | undefined>(undefined);
  const [sectionQuery, setSectionQuery] = useState('');
  const searching = Boolean(sectionQuery.trim());
  const [logDetail, setLogDetail] = useState<string>();
  const [templateCanvas, setTemplateCanvas] = useState<'space' | 'pipeline'>('space');
  function openComponentSettings(id: PipelineComponentId) {
    navigate('Settings', { settings: 'components', component: id });
  }
  const handleOpenComponent = useEffectEvent((event: Event) => openComponentSettings((event as CustomEvent<PipelineComponentId>).detail));
  useEffect(() => {
    const open = (event: Event) => handleOpenComponent(event);
    window.addEventListener('forge:open-component', open);
    return () => window.removeEventListener('forge:open-component', open);
  }, []);
  const [initialLogsQuery, setInitialLogsQuery] = useState('');
  const [documentationPage, setDocumentationPage] = useState('quick-start');
  const [agentPage, setAgentPage] = useState('agent-bridge');
  const [documentationAnchor, setDocumentationAnchor] = useState<string>();
  const sourcesBack = useRef<(() => void) | undefined>(undefined);
  const logsBack = useRef<(() => boolean) | undefined>(undefined);
  const [recentMenu, setRecentMenu] = useState<{ id: string; screen: ProjectPosition }>();
  const recentMenuAnchor = useRef<HTMLButtonElement>(null);
  const closeRecentMenu = useCallback((focus: boolean) => {
    setRecentMenu(undefined);
    if (focus) recentMenuAnchor.current?.focus({ preventScroll: true });
    recentMenuAnchor.current = null;
  }, []);
  const [recentMessage, setRecentMessage] = useState('');
  const [projectMessage, setProjectMessage] = useState('');
  const { notices, notify, remove: removeNotice } = useOperationNotices();
  const templates = useTemplates(notify);
  const [pendingWrites, setPendingWrites] = useState(0);
  const [historyActions, setHistoryActions] = useState({ canUndo: false, canRedo: false });
  const [arrowDrawing, setArrowDrawing] = useState<ArrowDrawing & { pointer?: ProjectPosition }>();
  const [links, setLinks] = useState<DataLink[]>([]);
  const [wireLinks, setWireLinks] = useState<DataLink[]>([]);
  const editorSources = useMemo(() => editorImages(nodes, links), [nodes, links]);
  const [linkPanel, setLinkPanel] = useState(false);
  const [spaceMenu, setSpaceMenu] = useState<SpaceMenu>();
  const [drawingGroup, setDrawingGroup] = useState(false);
  const [editingGroup, setEditingGroup] = useState<string>();
  const groupNameCancelled = useRef(false);
  const [working, setWorking] = useState(false);
  const [importProgress, setImportProgress] = useState<ImportProgress>();
  const [cancelingImport, setCancelingImport] = useState(false);
  const activeImport = useRef<{ projectId: string; operationId: string } | undefined>(undefined);
  const [dirtyPlains, setDirtyPlains] = useState<ReadonlySet<string>>(new Set());
  const dirtyPlainsRef = useRef(dirtyPlains);
  const layoutSave = useRef<LayoutSaveHandle>(null);
  const [inlineCard, setInlineCard] = useState<string>();
  const inlineCardRef = useRef<string | undefined>(undefined);
  const provisionalNotes = useRef(new Map<string, ProjectNode>());
  const [checklistDrafts, setChecklistDrafts] = useState<ReadonlyMap<string, string>>(() => new Map());
  const checklistDraftsRef = useRef(checklistDrafts);
  const [noteDrafts, setNoteDrafts] = useState<ReadonlyMap<string, string>>(() => new Map());
  const noteDraftsRef = useRef(noteDrafts);
  const requestedWindowClose = useRef<(action: 'close' | 'quit') => void>(() => {});
  const [opened, setOpened] = useState<string>();
  const settings = useSettings();
  const gpu = useHardwareAcceleration();
  useEffect(() => {
    if (settings.message) notify('Settings', 'failed', settings.message);
  }, [notify, settings.message]);
  useEffect(() => {
    if (diagnosticHealth.recordingIssue) notify('Diagnostics', 'warning', 'Some diagnostics could not be recorded. See Logs.');
  }, [diagnosticHealth.recordingIssue, notify]);
  useEffect(() => {
    if (diagnosticHealth.spaceLow) notify('Storage', 'warning', 'The diagnostics drive has less than 64 MiB free.');
  }, [diagnosticHealth.spaceLow, notify]);
  useEffect(() => {
    if (projectMessage && !projectDialog && !closeIntent) notify('Project', 'failed', projectMessage);
  }, [closeIntent, notify, projectDialog, projectMessage]);
  const hotkeys = useHotkeys();
  const snap = settings.snap;
  const desktopPreferences = settings.preferences.desktop;
  const spaceGrid = desktopPreferences.gridStep;
  const [zoom, setZoom] = useState(1);
  const { zoomIn, zoomOut, setViewport, getViewport, setCenter, screenToFlowPosition, flowToScreenPosition } = useReactFlow();
  const copyDrag = useCanvasCopyDrag(screenToFlowPosition, snap ? spaceGrid : undefined);
  const revision = useRef(0);
  const projectId = useRef('');
  const writeQueue = useRef(Promise.resolve());
  const viewportTimer = useRef<number | undefined>(undefined);
  const pendingViewport = useRef<{ projectId: string; viewport: ProjectViewport } | undefined>(undefined);
  const restoredViewport = useRef<ProjectViewport | undefined>(undefined);
  const workingProject = useRef(false);
  const preparingProject = useRef(false);
  const lastSaveFailed = useRef(false);
  const dragOrigins = useRef(new Map<string, ProjectPosition>());
  const dragGroups = useRef<ProjectGroup[]>([]);
  const plainReturnFocus = useRef<{ nodeId: string; trigger?: HTMLElement } | undefined>(undefined);
  const fitRequest = useRef(0);
  const plainWheelUntil = useRef(0);
  const flowStore = useStoreApi<CardNode, Edge>();
  const extendSelection = useKeyPress('Shift', { actInsideInputWithModifier: false });
  const marqueeBase = useRef<{ nodes: Set<string>; edges: Set<string> }>(undefined);
  const canvasElement = useRef<HTMLDivElement>(null);
  const landing = useRef<{ ids: Set<string>; impulse: ProjectPosition } | undefined>(undefined);
  useLayoutEffect(() => {
    const drop = landing.current;
    if (!drop || !nodes.some(node => drop.ids.has(node.id))) return;
    landing.current = undefined;
    const canvas = canvasElement.current;
    if (canvas && !canvas.hidden) landSpaceItems(canvas, drop.ids, drop.impulse, getViewport().zoom);
  }, [nodes, getViewport]);
  const spacePointer = useRef<ProjectPosition | undefined>(undefined);
  const zoomGestureStart = useRef(1);
  const closeSpaceMenu = useCallback((focus: boolean) => {
    setSpaceMenu(undefined);
    if (focus) canvasElement.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (destination === 'Space' && !opened && document.activeElement === document.body) {
      canvasElement.current?.focus({ preventScroll: true });
    }
  }, [destination, opened]);
  const pendingPipelineOutput = useRef<string>(undefined);
  useEffect(() => {
    const api = window.forge?.project;
    const id = projectId.current;
    if (!api || destination !== 'Space' || opened || pendingWrites || pendingPipelineOutput.current !== id) return;
    pendingPipelineOutput.current = undefined;
    const previous = revision.current;
    void api.view().then(reply => {
      if (projectId.current !== id) return;
      if (!reply.ok || reply.value.revision !== previous || revision.current !== previous) {
        pendingPipelineOutput.current ??= id;
        return;
      }
      const outputs = reply.value.editorOutputs;
      setNodes(current => current.map(card => {
        if (!card.data.editor) return card;
        const editorOutput = outputs?.[card.id];
        return card.data.editorOutput?.versionId === editorOutput?.versionId ? card
          : { ...card, data: { ...card.data, editorOutput } };
      }));
    }).catch(() => { if (projectId.current === id) pendingPipelineOutput.current ??= id; });
  }, [opened, destination, pendingWrites, setNodes]);
  const openedNode = nodes.find(node => node.id === opened);
  const nodeCanvasOpened = openedNode?.data.kind === 'scheme' || openedNode?.data.kind === 'editor';
  const [schemeActions, setSchemeActions] = useState<HTMLDivElement | null>(null);
  const queuedPlainBack = useRef<string>(undefined);
  const finishPlainBack = useEffectEvent(() => {
    if (!queuedPlainBack.current || pendingWrites > 0) return;
    const id = queuedPlainBack.current;
    queuedPlainBack.current = undefined;
    if (id === opened && !lastSaveFailed.current) leaveCard();
  });
  useEffect(() => finishPlainBack(), [pendingWrites]);
  const onPlainEscape = useEffectEvent(leavePlainOnEscape);
  useEffect(() => {
    if (!opened) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing ||
        event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
      if (onPlainEscape()) event.preventDefault();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [opened]);
  const selected = nodes.find(node => node.selected);
  const visibleNodes = useMemo(() => nodes.filter(node => !node.hidden), [nodes]);
  const selection = visibleNodes.filter(node => node.selected);
  const selectedGroup = selected?.data.kind === 'group' ? selected.id : undefined;
  const ungroupable = selectedGroup && selection.every(node => node.data.groupId === selectedGroup);

  useLayoutEffect(() => {
    const previous = plainReturnFocus.current;
    if (opened || !previous) return;
    if (destination !== 'Space') {
      plainReturnFocus.current = undefined;
      return;
    }
    const { nodeId, trigger } = previous;
    // A hidden canvas may need a new layout before React Flow remounts its visible cards.
    let frames = 0;
    let frame: number;
    function restoreFocus() {
      const original = canvasElement.current?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(nodeId)}"]`);
      const control = trigger?.isConnected && canvasElement.current?.contains(trigger) ? trigger : original;
      control?.focus({ preventScroll: true });
      if (control && control.contains(document.activeElement)) {
        plainReturnFocus.current = undefined;
      } else if (++frames < 10) {
        frame = window.requestAnimationFrame(restoreFocus);
      } else {
        canvasElement.current?.focus({ preventScroll: true });
        plainReturnFocus.current = undefined;
      }
    }
    frame = window.requestAnimationFrame(restoreFocus);
    return () => window.cancelAnimationFrame(frame);
  }, [destination, opened, selected?.id]);

  const markPlainDirty = useCallback((id: string, dirty: boolean) => {
    const current = dirtyPlainsRef.current;
    if (current.has(id) === dirty) return;
    const next = new Set(current);
    if (dirty) next.add(id);
    else next.delete(id);
    dirtyPlainsRef.current = next;
    setDirtyPlains(next);
  }, []);

  useLayoutEffect(() => {
    if (destination !== 'Space' || !restoredViewport.current) return;
    const viewport = restoredViewport.current;
    restoredViewport.current = undefined;
    void setViewport(viewport);
  }, [destination, projectTitle, realProject, setViewport, tabs]);

  const backFromFile = useEffectEvent((event: WheelEvent) => {
    if (destination === 'Space' || destination === 'Welcome' || openMenuCount || projectDialog || closeIntent ||
        workingProject.current || !(event.target instanceof Element) ||
        !event.target.closest('.app-body, .window-breadcrumbs') ||
        event.target.closest('dialog, [role="dialog"], [role="menu"], [popover]:popover-open')) return;
    event.preventDefault();
    event.stopPropagation();
    plainWheelUntil.current = performance.now() + plainWheelPause;
    returnToProject();
    return true;
  });

  useEffect(() => {
    let leftAlt = false;
    let returnedFromFile = false;
    const resetAlt = () => {
      leftAlt = false;
      returnedFromFile = false;
    };
    const trackAlt = (event: KeyboardEvent) => {
      if (event.code !== 'AltLeft') return;
      if (event.type === 'keyup') resetAlt();
      else leftAlt = true;
    };
    function stopRemainingWheel(event: WheelEvent) {
      if (!isPlainBackWheel(event)) {
        returnedFromFile = false;
        plainWheelUntil.current = 0;
        return;
      }
      // A slow renderer can deliver a second wheel event long after the canvas is visible.
      if (!returnedFromFile && performance.now() >= plainWheelUntil.current) {
        if (leftAlt) returnedFromFile = backFromFile(event) === true;
        return;
      }
      if (!(event.target instanceof Element) || !event.target.closest('.app-body, .window-breadcrumbs')) return;
      plainWheelUntil.current = performance.now() + plainWheelPause;
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener('keydown', trackAlt, true);
    window.addEventListener('keyup', trackAlt, true);
    window.addEventListener('blur', resetAlt);
    window.addEventListener('wheel', stopRemainingWheel, { capture: true, passive: false });
    return () => {
      window.removeEventListener('keydown', trackAlt, true);
      window.removeEventListener('keyup', trackAlt, true);
      window.removeEventListener('blur', resetAlt);
      window.removeEventListener('wheel', stopRemainingWheel, true);
    };
  }, []);

  useEffect(() => { document.title = 'Forge ' + (appVersion || appChannel) + ' / ' + projectTitle; }, [projectTitle]);
  useLayoutEffect(() => { requestedWindowClose.current = windowCommand; });
  useEffect(() => window.forge?.onCloseRequested(action => requestedWindowClose.current(action)), []);
  useEffect(() => window.forge?.project.onLogsHealth(setDiagnosticHealth), []);
  useEffect(() => window.forge?.project.onDirectoryChanged?.(id => {
    notifyDirectoryRefresh(id);
    if (id === projectId.current) setDirectoryEpoch(epoch => epoch + 1);
  }), []);
  const openUpdatesAfterRestart = useEffectEvent(() => navigate('Settings', { settings: 'updates' }));
  useEffect(() => window.forge?.updates.onRestarted(() => openUpdatesAfterRestart()), []);

  useEffect(() => {
    closeRecentMenu(false);
    if (destination !== 'Welcome' && destination !== 'Projects') return;
    const refresh = () => setRecentRefresh(count => count + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [closeRecentMenu, destination]);

  useEffect(() => {
    if (!window.forge) return;
    let valid = true;
    window.forge.project.recent(destination === 'Welcome').then(reply => {
      if (!valid) return;
      if (reply.ok) {
        setRecent(reply.value);
        setRecentMessage('');
      } else {
        setRecentMessage('Could not read the recent projects list.');
      }
    }).catch(() => { if (valid) setRecentMessage('Could not read the recent projects list.'); })
      .finally(() => { if (valid) setRecentLoaded(true); });
    return () => { valid = false; };
  }, [destination, projectTitle, recentRefresh]);

  const restoreLastProject = useEffectEvent(() => {
    if (launchPreferencesApplied.current || !settings.loaded || !recentLoaded) return;
    launchPreferencesApplied.current = true;
    if (destination === 'Welcome' && !workingProject.current && recent[0] && desktopPreferences.startup === 'lastProject') {
      void chooseProject({ recentId: recent[0].id });
    }
  });
  useEffect(() => { restoreLastProject(); }, [settings.loaded, recentLoaded]);

  useEffect(() => {
    if ((destination !== 'Projects' && destination !== 'Welcome') || !window.forge) return;
    let valid = true;
    void window.forge.project.drafts().then(reply => {
      if (valid && reply.ok) setRecoverableDrafts(reply.value);
    }).catch(() => {});
    return () => { valid = false; };
  }, [destination, recentRefresh]);

  const commit = useCallback((change: ProjectChange, applyToUi: () => void | Promise<void>, onFailure?: () => void, label?: string, quiet = false, agentRequestId?: string) => {
    if (workingProject.current) return Promise.resolve(false);
    if (!realProject || !window.forge) return Promise.resolve(applyToUi()).then(() => true);
    const api = window.forge.project;
    const operationId = crypto.randomUUID();
    const savingProjectId = projectId.current;
    const action = label ?? (change.kind === 'add' ? (change.node.content.kind === 'note' ? 'Add note' : 'Add object')
      : ({ undo: 'Undo', redo: 'Redo', paste: 'Paste', insertTemplate: 'Insert template', move: 'Move', moveSelection: 'Move', resizeNode: 'Resize', groupSelection: 'Group', renameGroup: 'Rename group', resizeGroup: 'Resize group',
        ungroup: 'Ungroup', deleteSelection: 'Delete', renameProject: 'Rename project',
        addConnected: 'Add linked object', editCalendar: 'Edit Calendar', editSources: 'Edit Sources', connect: 'Create link', disconnect: 'Remove link', restoreRevision: 'Restore revision',
        setDirectoryFolder: 'Select Directory folder', setDirectoryExclusion: 'Change Directory indexing',
        setPaletteColors: 'Set Palette colors', setMetadataData: 'Set inspection Data output',
        setSpaceColor: 'Set color', setSpaceColors: 'Set color' } as Record<string, string>)[change.kind] ?? 'Save');
    notify(action, 'running');
    setPendingWrites(count => count + 1);
    const saving = writeQueue.current.then(async () => {
      const reply = await api.apply({ projectId: savingProjectId, operationId, baseRevision: revision.current, change, agentRequestId });
      if (!reply.ok) {
        lastSaveFailed.current = true;
        onFailure?.();
        notify(action, 'failed', reply.error.message);
        return false;
      }
      revision.current = reply.value.revision;
      if (change.kind !== 'undo' && change.kind !== 'redo') setHistoryActions({ canUndo: true, canRedo: false });
      await applyToUi();
      lastSaveFailed.current = false;
      if (!quiet || reply.warning) notify(action, reply.warning ? 'warning' : 'success', reply.warning);
      return true;
    }).catch(() => {
      lastSaveFailed.current = true;
      onFailure?.();
      notify(action, 'failed', 'Could not confirm the save. Reopen the project to check its current revision.');
      return false;
    }).finally(() => setPendingWrites(count => count - 1));
    writeQueue.current = saving.then(() => {});
    return saving;
  }, [notify, realProject]);

  const linkDrafts = useRef(new Map<string, { address: string; origin?: LinkOrigin }>());
  function inspectAddress(address: string, origin?: LinkOrigin) {
    addObject('linkInspection', undefined, { openAfterCreate: true, inspectAddress: { address, origin } });
  }

  function addObject(kind: AddKind, screen?: ProjectPosition, { site, connection, openAfterCreate, inspectAddress, dropped, impulse }: {
    impulse?: ProjectPosition;
    dropped?: boolean;
    inspectAddress?: { address: string; origin?: LinkOrigin };
    site?: SiteData;
    connection?: { port: LinkPort; direction: 'source' | 'target'; otherPort: string };
    openAfterCreate?: boolean;
  } = {}) {
    if (kind === 'projectSettings') {
      const card = nodes.find(n => n.data.kind === kind);
      if (card) {
        setNodes(existing => existing.map(n => ({ ...n, selected: n.id === card.id })));
        void setCenter(card.position.x + 180, card.position.y + 120, { zoom: 1 });
        return;
      }
    }
    dismissInlineEditor();
    const visible = screenToFlowPosition({ x: Math.min(window.innerWidth - 268, 190), y: 330 });
    const bottom = nodes.reduce((largest, node) => Math.max(largest,
      node.position.y + (node.measured?.height ?? node.data.size?.height ?? 150)), visible.y - 32);
    const position = screen ? screenToFlowPosition(screen, { snapToGrid: snap && !dropped }) : { x: visible.x, y: bottom + 32 };
    if (isAiKind(kind) && !dropped && !connection) {
      const w = kind === 'projectSettings' ? 400 : 310;
      for (let pass = 0; pass <= nodes.length; pass++) {
        const hit = nodes.find(n => n.data.kind !== 'group' && n.position.x < position.x + w + 20 &&
          n.position.x + (n.measured?.width ?? n.data.size?.width ?? 310) + 20 > position.x &&
          n.position.y < position.y + 250 && n.position.y + (n.measured?.height ?? n.data.size?.height ?? 240) + 20 > position.y);
        if (!hit) break;
        position.y = hit.position.y + (hit.measured?.height ?? hit.data.size?.height ?? 240) + 40;
      }
    }
    const node = newSpaceNode(kind, position, site);
    function addToSpace(card: CardNode) {
      if (impulse) landing.current = { ids: new Set([card.id]), impulse };
      setNodes(current => [...current.map(item => ({ ...item, selected: false })), { ...card, selected: true }]);
      const bounds = canvasElement.current?.getBoundingClientRect();
      if (!bounds || (screen && kind !== 'note' && !isAiKind(kind))) return;
      const viewport = getViewport();
      const x = viewport.x + position.x * viewport.zoom;
      const y = viewport.y + position.y * viewport.zoom;
      if (y + 60 * viewport.zoom >= bounds.height || (kind === 'note' && (y < 0 || x < 0 || x + 60 >= bounds.width))) {
        void setCenter(position.x + 116, position.y + 56, { zoom: Math.min(viewport.zoom, 1) })
          .then(changed => { if (changed) saveViewport(getViewport()); });
      }
    }
    if (connection) {
      const endpoint = { nodeId: node.id, portId: connection.otherPort };
      const [source, target] = connection.direction === 'source' ? [connection.port, endpoint] : [endpoint, connection.port];
      applySpaceChange({ kind: 'addConnected', node, source, target, id: crypto.randomUUID() });
    } else if (kind === 'referenceMonitor') {
      applySpaceChange({ kind: 'add', node }, new Set([node.id]), () => {
        if (impulse) landing.current = { ids: new Set([node.id]), impulse };
        if (openAfterCreate) openCard(projectCard(node));
      });
    } else if (kind === 'note') {
      provisionalNotes.current.set(node.id, node);
      const card = projectCard(node);
      addToSpace({ ...card, draggable: false, selectable: false, data: { ...card.data, provisional: true } });
      activateInlineEditor(node.id);
    } else {
      void commit({ kind: 'add', node }, () => {
        const card = projectCard(node);
        addToSpace(card);
        if (inspectAddress) linkDrafts.current.set(node.id, inspectAddress);
        if (openAfterCreate) openCard(card);
      });
    }
  }

  function adoptProject(view: ProjectView, warning?: string, action = 'Open project') {
    revision.current = view.revision;
    const sameProject = projectId.current === view.space.projectId;
    projectId.current = view.space.projectId;
    temporaryProject.current = view.temporary === true;
    if (view.signalSchedules || !sameProject) setSignalSchedules(view.signalSchedules ?? {});
    setRealProject(true);
    setRecentRefresh(count => count + 1);
    setArrowDrawing(undefined);
    setDrawingGroup(false);
    setEditingGroup(undefined);
    lastSaveFailed.current = false;
    resetInlineEditors();
    nameDraft.current = undefined;
    syncSpace(view, new Set(), sameProject);
    setLinkPanel(false);
    resetPlains();
    notify(action, warning ? 'warning' : 'success', warning);
    fileOrigin.current = undefined;
    if (!sameProject) {
      setNavigationHistory([]);
      linkDrafts.current.clear();
    }
    setDestination('Space');
    plainReturnFocus.current = undefined;
    restoredViewport.current = view.viewport;
    setZoom(view.viewport.zoom);
    requestAnimationFrame(() => {
      const canvas = canvasElement.current;
      if (projectId.current === view.space.projectId && canvas && !canvas.hidden) canvas.focus({ preventScroll: true });
    });
  }

  function syncSpace(view: ProjectView, selectedIds = new Set<string>(), keepMeasurements = true, keepPipelineOutputs = false) {
    const groups = view.space.groups ?? [];
    const shown = visibleSpace(view.space);
    const shownGroups = new Set(shown.groups?.map(group => group.id));
    const membership = new Map(groups.flatMap(group => group.members.map(id => [id, group.id] as const)));
    setProjectTitle(view.space.title);
    if (nameDraft.current === undefined) setRenameTitle(view.space.title);
    setTabs(current => {
      const known = current.find(tab => tab.id === view.space.projectId);
      const item = { id: view.space.projectId, title: view.space.title, folderName: view.folderName ?? known?.folderName,
        temporary: temporaryProject.current };
      return known
        ? current.map(tab => tab.id === item.id ? item : tab)
        : [...current, item];
    });
    const missing = new Map<string, string[]>();
    for (const item of view.missingAssets ?? []) for (const id of item.nodes) {
      missing.set(id, [...(missing.get(id) ?? []), item.name]);
    }
    const restored = view.space.nodes.map(node => {
      const card = projectCard(node, membership.get(node.id));
      card.data.missingAssets = missing.get(node.id);
      card.data.datasetSheetSources = view.datasetSheetSources?.[node.id];
      card.data.editorOutput = view.editorOutputs?.[node.id];
      card.data.pipelineInput = view.pipelineInputs?.[node.id];
      const hidden = !visibleSpaceNode(node);
      return { ...card, hidden, selected: !hidden && selectedIds.has(node.id) };
    });
    const hiddenIds = new Set(restored.filter(node => node.hidden).map(node => node.id));
    const cards = new Map(restored.map(node => [node.id, node.data]));
    const graph = shown.links ?? [];
    for (const link of graph) {
      const source = cards.get(link.source.nodeId);
      if (source?.poolOutputs && link.source.portId === 'out') {
        source.poolOutputs.push({ id: poolOutputId(link), label: poolOutputLabel(link, cards.get(link.target.nodeId)),
          types: [link.dataType], occupied: true });
      }
    }
    for (const link of view.resolvedLinks ?? graph) {
      const target = cards.get(link.target.nodeId);
      if (target?.kind !== 'simpleEditor' || link.target.portId !== 'files') continue;
      const asset = cards.get(link.source.nodeId)?.asset;
      if (asset) target.editorInput = { nodeId: link.source.nodeId, asset };
    }
    for (const link of view.space.links ?? []) {
      const target = cards.get(link.target.nodeId);
      if (target?.kind !== 'terminal' || link.target.portId !== 'files') continue;
      const source = cards.get(link.source.nodeId);
      if (source?.asset) target.editorInput = { nodeId: link.source.nodeId, asset: source.asset };
      else target.editorInput = source?.editorInput;
    }
    setNodes(current => {
      // Retain known card bounds while Chromium skips layout of offscreen previews.
      const previous = keepMeasurements ? new Map(current.map(node => [node.id, node])) : undefined;
      const measured = restored.map(node => {
        const old = previous?.get(node.id);
        if (keepPipelineOutputs && old?.data.editor && node.data.editor) node.data.editorOutput = old.data.editorOutput;
        return old?.measured && old.data.kind === node.data.kind && old.data.asset?.format === node.data.asset?.format &&
          old.data.size?.width === node.data.size?.width && old.data.size?.height === node.data.size?.height
          ? { ...node, measured: old.measured } : node;
      });
      const byId = new Map(measured.map(node => [node.id, node]));
      const frames = groups.map(group => {
        const hidden = !shownGroups.has(group.id);
        const frame = group.frame ?? enclosingGroupFrame(group.members.map(id => byId.get(id)!));
        return { ...groupCard(group, frame, !hidden && selectedIds.has(group.id)), hidden };
      });
      return [...frames, ...measured,
        ...current.filter(node => provisionalNotes.current.has(node.id)),
      ];
    });
    setOpened(current => current && restored.some(node => !node.hidden && node.id === current) ? current : undefined);
    setHistoryActions({ canUndo: view.canUndo, canRedo: view.canRedo });
    const acceptsEditorSignal = (id: string) => {
      const card = cards.get(id);
      return card?.kind !== 'simpleEditor' || dataPorts(card.kind, card.editorInput?.asset.format).outputs.some(port => port.id === 'signal');
    };
    const wires = graph.filter(link => link.dataType !== 'Signal' ||
      acceptsEditorSignal(link.source.nodeId) && acceptsEditorSignal(link.target.nodeId));
    setWireLinks(wires);
    setLinks(view.resolvedLinks?.filter(link => !hiddenIds.has(link.source.nodeId) &&
      !hiddenIds.has(link.target.nodeId)) ?? graph);
    setEdges(dataLinkEdges(wires, restored));
  }

  function importFiles(screen: ProjectPosition, dropToken?: string, galleryId?: string, clipboardImageToken?: string, datasetCell?: DatasetCellAddress, schemeId?: string, layoutId?: string) {
    const api = window.forge?.project;
    const target = layoutId ?? schemeId ?? galleryId ?? datasetCell?.nodeId;
    if (!api || !realProject || (!layoutId && pendingWrites > 0) || working || activeImport.current ||
      (target ? openedNode?.id !== target || openedNode.data.kind !== (layoutId ? 'layout' : schemeId ? 'scheme' : galleryId ? 'gallery' : 'dataset') : opened)) {
      if (dropToken) notify('Import', 'failed', 'Wait for the current operation and drop the files again on the import target.');
      return;
    }
    const importingProject = projectId.current;
    const operation = { projectId: importingProject, operationId: crypto.randomUUID() };
    activeImport.current = operation;
    const position = datasetCell || layoutId ? { x: 0, y: 0 } : schemeId ? screen : screenToFlowPosition(screen, { snapToGrid: snap });
    setPendingWrites(count => count + 1);
    setLinkPanel(false);
    notify('Import', 'running');
    const result = writeQueue.current.then(async () => {
      const reply = await api.importAssets({ ...operation, baseRevision: revision.current, position, dropToken, galleryId, datasetCell, clipboardImageToken, schemeId, layoutId });
      if (!reply.ok) {
        if (reply.error.code === 'IMPORT_CANCELED') notify('Cancel import', 'success');
        else notify('Import', 'failed', reply.error.message);
        return;
      }
      if (!reply.value) return;
      const { items, revision: importedRevision } = reply.value;
      revision.current = importedRevision;
      const imported = items.filter(item => item.asset !== null).length;
      const results = items.map(item => item.name + ': ' + (item.asset ? 'Imported' : item.message ?? 'Rejected'));
      const ids = new Set(items.flatMap(item => item.nodeId ? [item.nodeId] : []));
      if (imported > 0) {
        const view = await api.view({ renderEditorOutputs: false });
        if (!view.ok || view.value.space.projectId !== importingProject) {
          notify('Import', 'warning', 'Files saved. Reopen the project to refresh Space.');
          return;
        }
        revision.current = view.value.revision;
        syncSpace(view.value, target ? new Set([target]) : ids, true, true);
        if (view.value.space.nodes.some(node => node.content.kind === 'portal' && node.content.typeId === editorType)) {
          pendingPipelineOutput.current = importingProject;
        }
      }
      notify('Import', imported === items.length ? 'success' : imported ? 'partial' : 'failed',
        ['Imported ' + imported + ' of ' + items.length + ' files.', ...results].join('\n'));
      return items.flatMap(item => item.asset ? [item.asset] : []);
    }).catch(() => notify('Import', 'failed', 'Could not confirm the import. Reopen the project to check its current revision.'))
      .finally(() => {
        activeImport.current = undefined;
        setImportProgress(undefined);
        setCancelingImport(false);
        setPendingWrites(count => count - 1);
      });
    writeQueue.current = result.then(() => {});
    return result;
  }

  useEffect(() => window.forge?.project.onImportProgress(progress => {
    if (progress.operationId === activeImport.current?.operationId) setImportProgress(progress);
  }), []);

  async function cancelImport() {
    const api = window.forge?.project;
    const operation = activeImport.current;
    if (!api || !operation || cancelingImport || importProgress?.phase !== 'copying') return;
    setCancelingImport(true);
    try {
      const reply = await api.cancelImport(operation);
      if (!reply.ok && activeImport.current === operation) {
        setCancelingImport(false);
        notify('Cancel import', 'failed', reply.error.message);
      }
    } catch {
      if (activeImport.current === operation) {
        setCancelingImport(false);
        notify('Cancel import', 'failed', 'Could not request cancellation.');
      }
    }
  }

  const receiveFileDrop = useEffectEvent(({ clientX, clientY, reply, galleryId, schemeId, layoutId, datasetCell }: FileDrop) => {
    if (destination !== 'Space' || projectDialog || closeIntent) return;
    if (!reply.ok) notify('Import', 'failed', reply.error.message);
    else if (layoutId) {
      if (layoutId !== openedNode?.id || !layoutSave.current) {
        notify('Import', 'failed', 'Open Framework again and drop the files on its canvas.');
        return;
      }
      void layoutSave.current.drop(reply.value, { x: clientX, y: clientY });
    } else if (schemeId) {
      const canvas = document.querySelector('.scheme-canvas[data-forge-scheme-drop]');
      const viewport = canvas?.querySelector('.react-flow__viewport');
      if (!canvas || !viewport) {
        notify('Import', 'failed', 'Open Schematic again and drop the files on its canvas.');
        return;
      }
      const bounds = canvas.getBoundingClientRect();
      const transform = new DOMMatrix(getComputedStyle(viewport).transform);
      const point = new DOMPoint(clientX - bounds.left, clientY - bounds.top).matrixTransform(transform.inverse());
      const round = (value: number) => snap ? Math.round(value / spaceGrid) * spaceGrid : value;
      importFiles({ x: round(point.x), y: round(point.y) }, reply.value, undefined, undefined, undefined, schemeId);
    } else importFiles({ x: clientX, y: clientY }, reply.value, galleryId, undefined, datasetCell);
  });
  useEffect(() => {
    if (destination !== 'Space' || !realProject || !window.forge) return;
    return window.forge.project.onFileDrop(drop => receiveFileDrop(drop));
  }, [destination, realProject]);

  async function projectOperation(run: () => Promise<void>) {
    if (workingProject.current || activeImport.current) return;
    workingProject.current = true;
    setWorking(true);
    setProjectMessage('');
    try {
      flushViewport();
      await writeQueue.current;
      await run();
    } catch {
      setProjectMessage('Forge could not complete the project command.');
    } finally {
      workingProject.current = false;
      setWorking(false);
    }
  }

  function startProject() {
    void chooseProject('draft');
  }

  function showRecentMenu(event: React.MouseEvent<HTMLButtonElement>, item: RecentProject) {
    event.preventDefault();
    if (workingProject.current || activeImport.current) return;
    recentMenuAnchor.current = event.currentTarget;
    const bounds = event.currentTarget.getBoundingClientRect();
    const keyboard = event.clientX === 0 && event.clientY === 0;
    setRecentMenu({ id: item.id, screen: { x: keyboard ? bounds.left : event.clientX, y: keyboard ? bounds.bottom : event.clientY } });
  }

  async function removeRecentProject(id: string, mode: 'forget' | 'delete') {
    const api = window.forge?.project;
    if (!api || workingProject.current || preparingProject.current || activeImport.current) return;
    if (projectId.current === id && hasUnsavedEdits()) {
      setProjectMessage('Save the open edits before removing this project.');
      return;
    }
    const title = mode === 'delete' ? 'Delete project' : 'Remove from recent projects';
    await projectOperation(async () => {
      const reply = await api.removeRecent({ id, mode });
      if (!reply.ok) {
        setRecentRefresh(count => count + 1);
        setProjectMessage(reply.error.message);
        return;
      }
      if (!reply.value) return;
      if (reply.value.closed) clearProject();
      if (reply.value.removed || reply.value.closed) setTabs(current => current.filter(tab => tab.id !== id));
      if (reply.value.removed) setRecent(current => current.filter(item => item.id !== id));
      setRecentRefresh(count => count + 1);
      if (reply.warning) setProjectMessage(reply.warning);
      else notify(title, 'success');
    });
  }

  const backgroundProjects = useRef(Promise.resolve());
  async function openBackground(id: string, draft = false) {
    const api = window.forge?.project;
    if (!api) throw new Error('Open Forge Desktop first.');
    const reply = await api.openInBackground({ id, draft });
    if (!reply.ok) throw new Error(reply.error.message);
    setTabs(current => current.some(tab => tab.id === id) ? current : [...current, reply.value]);
    setProjectMessage('');
    return reply.value;
  }
  function openProjectCard(id: string, draft: boolean, background: boolean) {
    if (!background) {
      void chooseProject(draft ? { draftId: id } : { recentId: id });
      return;
    }
    backgroundProjects.current = backgroundProjects.current.then(async () => {
      await openBackground(id, draft);
    }).catch(() => setProjectMessage('Forge could not open the project in a background tab.'));
  }

  async function chooseProject(action: 'draft' | 'create' | 'open' | 'merge' | 'restoreArchive' | 'restoreDocumentation' | { recentId: string } | { tabId: string } | { draftId: string }) {
    const api = window.forge?.project;
    if (!api || workingProject.current || preparingProject.current || activeImport.current) return;
    if (hasUnsavedEdits()) {
      preparingProject.current = true;
      setWorking(true);
      try {
        if (!await saveProject(true, false)) {
          setProjectMessage('Forge could not keep the current project. Its drafts are still open.');
          return;
        }
      } catch {
        setProjectMessage('Forge could not save the current project. Its drafts are still open.');
        return;
      } finally {
        preparingProject.current = false;
        setWorking(false);
      }
    } else dismissInlineEditor();
    await projectOperation(async () => {
      const scope = { projectId: projectId.current, baseRevision: revision.current };
      const blankTab = typeof action === 'object' && 'recentId' in action && temporaryProject.current &&
        revision.current === 0 && !hasUnsavedEdits() ? scope.projectId : undefined;
      const result = action === 'draft' ? await api.createDraft()
        : action === 'create' ? await api.create(requestedTitle.trim())
        : action === 'open' ? await api.open()
        : action === 'restoreArchive' ? await api.restoreArchive()
        : action === 'restoreDocumentation' ? await api.restoreDocumentation()
        : action === 'merge' ? await api.merge(scope)
        : 'tabId' in action ? await api.activate(action.tabId)
        : 'draftId' in action ? await api.openDraft(action.draftId) : await api.openRecent(action.recentId);
      if (!result.ok) {
        if (action === 'restoreDocumentation') notify('Restore Documentation revision', 'failed', result.error.message);
        else if (action === 'restoreArchive') notify('Restore archive', 'failed', result.error.message);
        else setProjectMessage(result.error.message);
        if (typeof action === 'object' && 'recentId' in action &&
          ['PROJECT_NOT_RECENT', 'PROJECT_UNAVAILABLE'].includes(result.error.code)) {
          setRecent(current => current.filter(item => item.id !== action.recentId));
          setRecentRefresh(count => count + 1);
        }
        return;
      }
      if (!result.value) return;
      setProjectDialog(undefined);
      setRequestedTitle('');
      adoptProject(result.value, result.warning, action === 'create' || action === 'draft' ? 'New project'
        : action === 'merge' ? 'Merge project' : action === 'restoreArchive' ? 'Restore archive'
        : action === 'restoreDocumentation' ? 'Restore Documentation revision' : 'Open project');
      if (action === 'restoreDocumentation' && result.value.missingAssets?.length) {
        notify('Restore Documentation revision', 'warning', result.value.missingAssets.length + ' missing files. Right-click a marked node to locate them.');
      }
      if (blankTab && blankTab !== result.value.space.projectId) {
        const closed = await api.discardDraft(blankTab);
        if (!closed.ok) return;
        const target = result.value.space.projectId;
        setTabs(current => {
          const destination = current.find(tab => tab.id === target);
          return tabs.some(tab => tab.id === target) || !destination
            ? current.filter(tab => tab.id !== blankTab)
            : current.filter(tab => tab.id !== target).map(tab => tab.id === blankTab ? destination : tab);
        });
      }
    });
  }

  function clearProject() {
    projectId.current = '';
    temporaryProject.current = false;
    revision.current = 0;
    lastSaveFailed.current = false;
    setRealProject(false);
    setProjectTitle('No project');
    nameDraft.current = undefined;
    setRenameTitle('');
    setNodes([]);
    setEdges([]);
    setLinks([]);
    setWireLinks([]);
    setArrowDrawing(undefined);
    setDrawingGroup(false);
    setEditingGroup(undefined);
    setHistoryActions({ canUndo: false, canRedo: false });
    setLinkPanel(false);
    plainReturnFocus.current = undefined;
    resetPlains();
    resetInlineEditors();
    fileOrigin.current = undefined;
    setNavigationHistory([]);
    restoredViewport.current = { x: 0, y: 0, zoom: 1 };
    setZoom(1);
  }

  function closeTabs(id?: string) {
    if (!window.forge || !tabs.length || workingProject.current) return;
    if (id && id !== projectId.current) {
      if (tabs.some(item => item.id === id && item.temporary)) {
        void chooseProject({ tabId: id }).then(() => {
          if (projectId.current === id) void requestClose({ kind: 'project', id });
        });
      } else setTabs(current => current.filter(item => item.id !== id));
      return;
    }
    void requestClose({ kind: 'project', id });
  }

  function hasUnsavedEdits() {
    return noteDraftsRef.current.size > 0 || checklistDraftsRef.current.size > 0 ||
      dirtyPlainsRef.current.size > 0 || nameDraft.current !== undefined;
  }

  function isBulkClose(intent: CloseIntent) {
    return intent.kind === 'quit' || intent.kind === 'project' && !intent.id;
  }

  function otherDraftToClose(intent: CloseIntent) {
    return isBulkClose(intent) && tabs.find(tab => tab.temporary && tab.id !== projectId.current);
  }

  async function requestClose(intent: CloseIntent) {
    if (projectDialog || closeIntent || savingToClose || preparingProject.current) return;
    if (intent.kind === 'window' && activeImport.current) {
      void performWindowAction('close');
      return;
    }
    if (intent.kind !== 'window' && (workingProject.current || activeImport.current)) {
      notify('Close', 'warning', 'Finish or cancel the current operation before closing.');
      return;
    }
    if (layoutSave.current && opened && dirtyPlainsRef.current.has(opened)) {
      preparingProject.current = true;
      try { await layoutSave.current.flush(); }
      finally { preparingProject.current = false; }
    }
    if (hasUnsavedEdits() || otherDraftToClose(intent) || temporaryProject.current && (revision.current > 0 || pendingWrites > 0)) {
      setProjectMessage('');
      setCloseIntent(intent);
    } else void finishClose(intent);
  }

  async function finishClose(intent: CloseIntent, discard = false) {
    const api = window.forge?.project;
    if (!api || (!discard && hasUnsavedEdits())) return false;
    let closed = false;
    await projectOperation(async () => {
      const inactiveDraft = otherDraftToClose(intent);
      if (!discard && inactiveDraft) {
        const result = await api.activate(inactiveDraft.id);
        if (!result.ok) setProjectMessage(result.error.message);
        else adoptProject(result.value, result.warning);
        return;
      }
      const active = projectId.current;
      const draftIds = isBulkClose(intent)
        ? tabs.filter(tab => tab.id === active ? temporaryProject.current : tab.temporary).map(tab => tab.id)
        : temporaryProject.current ? [active] : [];
      for (const id of draftIds) {
        const result = await api.discardDraft(id);
        if (!result.ok) { setProjectMessage(result.error.message); return; }
        if (result.warning) notify('Close project', 'warning', result.warning);
        if (id === active) {
          clearProject();
          setDestination('Welcome');
        }
        setTabs(current => current.filter(item => item.id !== id));
      }
      if (draftIds.length) setRecentRefresh(count => count + 1);
      if (intent.kind === 'window') {
        closed = await performWindowAction('close');
        if (closed && discard) {
          resetInlineEditors();
          resetPlains();
          nameDraft.current = undefined;
          setRenameTitle(projectTitle);
        } else if (closed) dismissInlineEditor();
        return;
      }
      if (intent.kind === 'quit') {
        closed = await performWindowAction('quit');
        return;
      }
      if (intent.kind !== 'project') return;
      const { id } = intent;
      const index = tabs.findIndex(item => item.id === id);
      const next = id && (tabs[index + 1] ?? tabs[index - 1]);
      if (next) {
        const result = await api.activate(next.id);
        if (!result.ok) { setProjectMessage(result.error.message); return; }
        adoptProject(result.value, result.warning);
      } else {
        if (projectId.current) {
          const result = await api.close();
          if (!result.ok) { setProjectMessage(result.error.message); return; }
        }
        clearProject();
        setDestination('Welcome');
      }
      setTabs(current => id ? current.filter(item => item.id !== id) : []);
      closed = true;
    });
    return closed;
  }

  function updateNoteDraft(id: string, saved: string, draft: string) {
    const next = new Map(noteDraftsRef.current);
    if (draft === saved) next.delete(id);
    else next.set(id, draft);
    noteDraftsRef.current = next;
    setNoteDrafts(next);
  }

  function resetInlineEditors() {
    if (provisionalNotes.current.size) {
      const ids = new Set(provisionalNotes.current.keys());
      provisionalNotes.current.clear();
      setNodes(current => current.filter(node => !ids.has(node.id)));
    }
    noteDraftsRef.current = new Map();
    setNoteDrafts(noteDraftsRef.current);
    checklistDraftsRef.current = new Map();
    setChecklistDrafts(checklistDraftsRef.current);
    activateInlineEditor(undefined);
  }

  function activateInlineEditor(id: string | undefined) {
    inlineCardRef.current = id;
    setInlineCard(id);
  }

  function dismissInlineEditor(restoreFocus = false) {
    const id = inlineCardRef.current;
    if (!id) return;
    const project = projectId.current;
    activateInlineEditor(undefined);
    const note = nodes.find(node => node.id === id && node.data.kind === 'notes');
    const empty = note && !(noteDraftsRef.current.get(id) ?? note.data.description).trim();
    if (note && (empty || provisionalNotes.current.has(id))) {
      void saveNote(id, true).then(saved => {
        if (!saved && !inlineCardRef.current && projectId.current === project && canvasElement.current?.checkVisibility()) {
          activateInlineEditor(id);
        }
      });
    }
    if (restoreFocus) {
      const canvas = canvasElement.current;
      const target = empty ? canvas : canvas?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
      target?.focus({ preventScroll: true });
    }
  }

  function finishInlineEdit(id: string) {
    if (inlineCardRef.current === id) dismissInlineEditor(true);
  }

  function blurNote(id: string, destination: EventTarget | null) {
    if (inlineCardRef.current !== id || !(destination instanceof Element)) return;
    if (!canvasElement.current?.contains(destination) && !destination.closest('.statusbar')) return;
    dismissInlineEditor();
  }

  async function saveNote(id: string, leaving = false) {
    const provisional = provisionalNotes.current.get(id);
    const draft = noteDraftsRef.current.get(id);
    const text = draft ?? nodes.find(node => node.id === id)?.data.description ?? '';
    if (!text.trim()) {
      if (leaving || inlineCardRef.current !== id) return deleteNodes([id]);
      return true;
    }
    if (!provisional && draft === undefined) return true;
    const change: ProjectChange = provisional
      ? { kind: 'add', node: { ...provisional, content: { kind: 'note', text } } }
      : { kind: 'editNote', id, text };
    return commit(change, () => {
      provisionalNotes.current.delete(id);
      setNodes(current => current.map(node => node.id !== id ? node : {
        ...node, draggable: undefined, selectable: undefined, data: { ...node.data, description: text, provisional: undefined },
      }));
      if (noteDraftsRef.current.get(id) === text) updateNoteDraft(id, text, text);
    });
  }

  function updateChecklistDraft(id: string, draft: string) {
    const next = new Map(checklistDraftsRef.current);
    if (draft.trim()) next.set(id, draft);
    else next.delete(id);
    checklistDraftsRef.current = next;
    setChecklistDrafts(next);
  }

  function updateChecklist(id: string, items: ChecklistItem[], afterSave?: () => void) {
    const ungrouped = items.map(item => ({ ...item, groupId: undefined }));
    return commit({ kind: 'editChecklist', id, items: ungrouped, groups: [] }, async () => {
      const result = await window.forge?.project.view();
      if (!result?.ok) throw new Error('Could not refresh checklist');
      syncSpace(result.value, new Set(selection.map(node => node.id)));
      afterSave?.();
    });
  }

  async function saveChecklistDraft(id: string, checklist: ChecklistData) {
    const draft = checklistDraftsRef.current.get(id);
    if (!draft) return true;
    if (checklist.items.length >= 100) {
      notify('Save', 'warning', 'The checklist has reached its task limit.');
      return false;
    }
    return updateChecklist(id, [...checklist.items, { id: crypto.randomUUID(), label: draft.trim(), done: false }], () => {
      if (checklistDraftsRef.current.get(id) === draft) updateChecklistDraft(id, '');
    });
  }

  function saveProjectName() {
    const title = nameDraft.current;
    if (title === undefined) return Promise.resolve(true);
    if (!title.trim()) {
      notify('Rename project', 'warning', 'Enter a project name.');
      return Promise.resolve(false);
    }
    return commit({ kind: 'renameProject', title }, async () => {
      const result = await window.forge?.project.view();
      if (!result?.ok) throw new Error('Could not refresh the project name');
      if (nameDraft.current === title) nameDraft.current = undefined;
      syncSpace(result.value);
    });
  }

  async function saveProject(leaving = false, report = true) {
    if (!realProject || workingProject.current || activeImport.current) return false;
    flushViewport();
    if (layoutSave.current && !await layoutSave.current.flush()) return false;
    await writeQueue.current;
    if (!await saveProjectName()) return false;
    for (const id of noteDraftsRef.current.keys()) {
      if (!await saveNote(id, leaving)) return false;
    }
    if (leaving) for (const id of provisionalNotes.current.keys()) if (!await saveNote(id, true)) return false;
    if (checklistDraftsRef.current.size) {
      const result = await window.forge?.project.view();
      if (!result?.ok) return false;
      for (const id of checklistDraftsRef.current.keys()) {
        const node = result.value.space.nodes.find(node => node.id === id);
        const checklist = node && projectCard(node).data.checklist;
        if (!checklist || !await saveChecklistDraft(id, checklist)) return false;
      }
    }
    for (const id of dirtyPlainsRef.current) {
      const button = document.querySelector<HTMLButtonElement>(
        '[data-plain-id="' + CSS.escape(id) + '"] [data-project-save]:not(:disabled)',
      );
      if (!button) {
        notify('Save', 'warning', 'Finish the draft in its editor before saving.');
        return false;
      }
      button.click();
      await writeQueue.current;
      // The editor reports its new dirty state after the write has been rendered.
      await new Promise(resolve => window.setTimeout(resolve, 0));
      if (dirtyPlainsRef.current.has(id)) return false;
    }
    if (hasUnsavedEdits() || lastSaveFailed.current) return false;
    if (report) notify('Save', 'success');
    return true;
  }

  function showDraftSave() {
    setSaveDraftTitle(projectTitle);
    setProjectMessage('');
    setProjectDialog('save-draft');
  }

  async function requestSave(version: boolean) {
    const api = window.forge?.project;
    if (!api || !realProject || workingProject.current || preparingProject.current || activeImport.current) return;
    if (temporaryProject.current) {
      showDraftSave();
      return;
    }
    if (!version) { await saveProject(); return; }
    preparingProject.current = true;
    try {
      if (!await saveProject(false, false)) return;
      await projectOperation(async () => {
        const reply = await api.saveAs({ projectId: projectId.current, baseRevision: revision.current });
        if (!reply.ok) { notify('Save version', 'failed', reply.error.message); return; }
        if (!reply.value) return;
        revision.current = reply.value.revision;
        setHistoryActions({ canUndo: reply.value.canUndo, canRedo: reply.value.canRedo });
        notify('Save version', 'success');
      });
    } finally { preparingProject.current = false; }
  }

  async function publishDraft() {
    const api = window.forge?.project;
    const title = saveDraftTitle.trim();
    if (!api || !temporaryProject.current || !title || workingProject.current || preparingProject.current) return;
    setSavingDraft(true);
    preparingProject.current = true;
    let published = false;
    try {
      if (!await saveProject(true, false)) {
        setProjectMessage('Finish the current edit before saving the project.');
        return;
      }
      await projectOperation(async () => {
        const reply = await api.saveAs({ projectId: projectId.current, baseRevision: revision.current, title });
        if (!reply.ok) { setProjectMessage(reply.error.message); return; }
        if (!reply.value) return;
        adoptProject(reply.value, reply.warning, 'Save project');
        setProjectDialog(undefined);
        published = true;
      });
      if (published && closeIntent && await finishClose(closeIntent)) setCloseIntent(undefined);
    } catch {
      setProjectMessage('Forge could not complete the project save.');
    } finally {
      preparingProject.current = false;
      setSavingDraft(false);
    }
  }

  async function archiveProject() {
    const api = window.forge?.project;
    const id = projectId.current;
    if (!api || !id || workingProject.current || activeImport.current) return;
    if (hasUnsavedEdits() && !await saveProject()) {
      notify('Archive', 'failed', 'Save the current project before archiving.');
      return;
    }
    await projectOperation(async () => {
      if (projectId.current !== id) return;
      const result = await api.archive({ projectId: id, baseRevision: revision.current });
      if (result.ok) notify('Archive', result.warning ? 'warning' : 'success', result.warning ?? result.value);
      else notify('Archive', 'failed', result.error.message);
    });
  }

  async function completeClose(save: boolean) {
    if (!closeIntent || savingToClose) return;
    if (save && temporaryProject.current) { showDraftSave(); return; }
    setSavingToClose(true);
    setProjectMessage('');
    try {
      if (save && !await saveProject(true)) {
        setProjectMessage('Forge could not save all changes. Return to the editor to finish or correct the draft.');
        return;
      }
      const closed = await finishClose(closeIntent, !save);
      if (closed) setCloseIntent(undefined);
    } finally {
      setSavingToClose(false);
    }
  }

  function revertProject() {
    const api = window.forge?.project;
    if (!api || !realProject) return;
    void projectOperation(async () => {
      const result = await api.view();
      if (!result.ok) { setProjectMessage(result.error.message); return; }
      setProjectDialog(undefined);
      adoptProject(result.value, undefined, 'Revert project');
    });
  }

  async function locateMissingFiles(folder = false) {
    const project = projectId.current;
    const api = window.forge?.project;
    if (!api || !project || workingProject.current || pendingWrites) return;
    await projectOperation(async () => {
      const reply = await api.relinkDocumentation(project, folder);
      if (!reply.ok) { notify('Locate missing files', 'failed', reply.error.message); return; }
      if (!reply.value || project !== projectId.current) return;
      syncSpace(reply.value.view);
      notify('Locate missing files', 'success', reply.value.count + ' files reconnected.');
    });
  }

  function openCard(node: CardNode, trigger?: HTMLElement) {
    if (node.data.missingAssets?.length && node.data.kind === 'asset') {
      void locateMissingFiles();
      return;
    }
    if (node.data.kind === 'group') {
      if (canEditGraph) editGroupName(node.id);
      return;
    }
    if (node.data.kind === 'junction' || node.data.kind === 'indicator' || aiOperator(node.data.kind) || node.data.kind === 'projectSetup' || isFileFilterKind(node.data.kind) || node.data.arrow ||
        workflowCardOnly(node.data.kind) || workingProject.current) return;
    setSpaceMenu(undefined);
    setLinkPanel(false);
    if (inlineCardRef.current === node.id) return;
    dismissInlineEditor();
    if (node.data.kind === 'notes' || node.data.kind === 'checklist') {
      activateInlineEditor(node.id);
      return;
    }
    plainReturnFocus.current = { nodeId: node.id, trigger };
    setOpened(node.id);
  }

  function resetPlains() {
    setOpened(undefined);
    dirtyPlainsRef.current = new Set();
    setDirtyPlains(dirtyPlainsRef.current);
  }

  function applySpaceChange(change: ProjectChange, preserveSelection: boolean | Set<string> = false, afterSave?: (view: ProjectView) => void, agentRequestId?: string) {
    const api = window.forge?.project;
    if (!api || !realProject || pendingWrites > 0 || working) return Promise.resolve(false);
    const selectedIds = preserveSelection instanceof Set ? preserveSelection :
      new Set(preserveSelection ? selection.map(node => node.id) : []);
    setSpaceMenu(undefined);
    return commit(change, async () => {
      const reply = await api.view();
      if (!reply.ok) throw new Error('Could not reload project');
      syncSpace(reply.value, selectedIds);
      afterSave?.(reply.value);
    }, undefined, undefined, false, agentRequestId);
  }

  function connectPorts(source: LinkPort, target: LinkPort) {
    if (source.portId === 'signal' && target.portId === 'trigger' && wireLinks.some(link =>
      link.source.nodeId === target.nodeId && link.target.nodeId === source.nodeId &&
      (link.dataType === 'FileCollection' || link.dataType === 'ImageCollection'))) {
      const sender = portNodes.get(source.nodeId)?.title ?? 'The signal source';
      const receiver = portNodes.get(target.nodeId)?.title ?? 'the receiving node';
      notify('Reverse Files link blocks Signal', 'failed',
        `${sender} already receives files from ${receiver}. Remove that Files connection before sending Signal in the opposite direction.`);
      return;
    }
    applySpaceChange({ kind: 'connect', id: crypto.randomUUID(), source, target }, true);
  }

  function removeLink(id: string) {
    if (wireLinks.some(link => link.id === id)) applySpaceChange({ kind: 'disconnect', id }, true);
  }

  function storedSpaceGroups(positions?: ReadonlyMap<string, ProjectPosition>): ProjectGroup[] {
    const groups = nodes.filter(node => node.data.kind === 'group').map(node => ({
      id: node.id, members: [] as string[], frame: node.data.legacyGroup ? undefined
        : { position: positions?.get(node.id) ?? node.position, size: node.data.size! },
    }));
    if (!groups.length) return groups;
    const byId = new Map(groups.map(group => [group.id, group]));
    for (const node of nodes) if (node.data.kind !== 'group' && node.data.groupId) {
      byId.get(node.data.groupId)?.members.push(node.id);
    }
    return groups;
  }

  function spaceGroupObjects(positions?: ReadonlyMap<string, ProjectPosition>, resize?: { id: string; size: ProjectNodeSize }) {
    const lookup = flowStore.getState().nodeLookup;
    return groupObjects(nodes.map(node => ({
      ...node, position: positions?.get(node.id) ?? node.position,
      measured: node.id === resize?.id ? resize.size : lookup.get(node.id)?.measured ?? node.measured,
    })));
  }

  function nodesInSelection(ids: ReadonlySet<string>, groups?: ProjectGroup[]) {
    const inside = new Set((groups ?? reconcileGroupMembers(storedSpaceGroups(), spaceGroupObjects()))
      .flatMap(group => ids.has(group.id) ? group.members : []));
    return nodes.filter(node => ids.has(node.id) || inside.has(node.id));
  }

  function deleteSelection(ids = selection.map(node => node.id)) {
    if (!ids.length || pendingWrites > 0 || working) return;
    setLinkPanel(false);
    void deleteNodes(ids);
  }

  async function deleteNodes(ids: string[], agentRequestId?: string) {
    const deleting = new Set(ids);
    const stored = storedSpaceGroups();
    const groups = reconcileGroupMembers(stored, spaceGroupObjects());
    // Deleting a group cascades to its members. Detach dormant cards before sending the change.
    const hidden = new Set(nodes.filter(node => node.hidden).map(node => node.id));
    for (const group of groups) {
      if (deleting.has(group.id)) group.members = group.members.filter(id => !hidden.has(id));
    }
    for (const node of nodesInSelection(deleting, groups)) deleting.add(node.id);
    function forget(removed: string[]) {
      const removedIds = new Set(removed);
      for (const id of removed) {
        provisionalNotes.current.delete(id);
        if (noteDraftsRef.current.has(id)) updateNoteDraft(id, '', '');
        if (checklistDraftsRef.current.has(id)) updateChecklistDraft(id, '');
      }
      if (inlineCardRef.current && removedIds.has(inlineCardRef.current)) activateInlineEditor(undefined);
      setNodes(current => current.filter(node => !removedIds.has(node.id)));
    }
    const local = [...deleting].filter(id => provisionalNotes.current.has(id));
    const persisted = [...deleting].filter(id => !provisionalNotes.current.has(id));
    if (local.length) forget(local);
    if (!persisted.length) return true;
    const api = window.forge?.project;
    const selected = new Set(selection.filter(node => !deleting.has(node.id)).map(node => node.id));
    setSpaceMenu(undefined);
    return commit({ kind: 'deleteSelection', ids: persisted, groupMembership: changedGroupMembers(stored, groups) }, async () => {
      forget(persisted);
      if (api && realProject) {
        const reply = await api.view();
        if (!reply.ok) throw new Error('Could not reload project');
        syncSpace(reply.value, selected);
      } else setEdges(current => current.filter(edge => !deleting.has(edge.source) && !deleting.has(edge.target)));
    }, undefined, undefined, false, agentRequestId);
  }

  function createGroup(frame: ProjectGroupFrame) {
    const id = crypto.randomUUID();
    const stored = storedSpaceGroups();
    const groups = reconcileGroupMembers([...stored, { id, frame, members: [] }], spaceGroupObjects());
    setDrawingGroup(false);
    canvasElement.current?.focus({ preventScroll: true });
    void applySpaceChange({ kind: 'groupSelection', id, frame, ids: groups.at(-1)!.members,
      groupMembership: changedGroupMembers(stored, groups) }, new Set([id]));
  }

  function changeSelectionGroup() {
    if (ungroupable) void applySpaceChange({ kind: 'ungroup', id: selectedGroup }, true);
    else if (groupable) {
      const lookup = flowStore.getState().nodeLookup;
      const selected = selection.map(node => ({ ...node, measured: lookup.get(node.id)?.measured ?? node.measured }));
      createGroup(enclosingGroupFrame(selected, snap ? spaceGrid : undefined));
    }
    canvasElement.current?.focus({ preventScroll: true });
  }

  function editGroupName(id: string) {
    groupNameCancelled.current = false;
    setEditingGroup(id);
  }

  function finishGroupName(id: string, name?: string) {
    if (name === undefined) groupNameCancelled.current = true;
    setEditingGroup(undefined);
    if (!groupNameCancelled.current && name?.trim() !== nodes.find(node => node.id === id)?.data.title) {
      void applySpaceChange({ kind: 'renameGroup', id, label: name?.trim() || null }, true);
    }
    canvasElement.current?.focus({ preventScroll: true });
  }

  const fileFilterIds = nodes.filter(node => isFileFilterKind(node.data.kind)).map(node => node.id).join(',');
  const fileFilterPorts = useFileFilterPorts(projectId.current, realProject && Boolean(fileFilterIds), links, directoryEpoch);
  const linkNodes = useMemo(() => visibleNodes.filter(node => !node.data.provisional && node.data.kind !== 'group').map(node => ({
    id: node.id, title: node.data.title, kind: node.data.kind, format: node.data.asset?.format ?? node.data.editorInput?.asset.format,
    routedType: node.data.routedType, assetVersionId: node.data.asset?.versionId, research: node.data.research,
    fileFilterOutputs: fileFilterOutputPorts(fileFilterPorts[node.id]),
  })), [visibleNodes, fileFilterPorts]);

  function selectedGraph(view: ProjectView, ids: ReadonlySet<string>, includeDrafts = false) {
    const space = visibleSpace(view.space);
    const groups = reconcileGroupMembers(space.groups ?? [], groupObjects(visibleNodes)).filter(group => ids.has(group.id));
    const included = new Set(ids);
    for (const group of groups) for (const member of group.members) included.add(member);
    const copied = space.nodes.filter(node => included.has(node.id)).map(node => {
      const draft = includeDrafts ? noteDraftsRef.current.get(node.id) : undefined;
      if (node.content.kind === 'note' && draft !== undefined) return { ...node, content: { ...node.content, text: draft } };
      const sources = view.datasetSheetSources?.[node.id];
      if (node.content.kind !== 'portal' || !sources) return node;
      const payload: { workbook?: DatasetWorkbook } = JSON.parse(node.content.payload);
      payload.workbook?.sheets.forEach((sheet, index) => { if (sources[index]) sheet.sourceLinkId = sources[index]; });
      return { ...node, content: { ...node.content, payload: JSON.stringify(payload) } };
    });
    const links = (space.links ?? []).filter(link => included.has(link.source.nodeId) && included.has(link.target.nodeId));
    return { nodes: copied, groups, links };
  }

  async function saveSpaceTemplate(groupId: string, name?: string) {
    const project = projectId.current;
    const api = window.forge?.project;
    if (!api || !project || pendingWrites || workingProject.current) return;
    const reply = await api.view({ renderEditorOutputs: false }).catch(() => undefined);
    if (!reply?.ok || project !== projectId.current || reply.value.space.projectId !== project ||
      reply.value.revision !== revision.current) {
      notify('Save as template', 'failed', 'The project changed. Select the group again.');
      return;
    }
    const graph = selectedGraph(reply.value, new Set([groupId]), true);
    if (!graph.groups.length || !graph.nodes.length) {
      notify('Save as template', 'failed', 'Select a group with at least one object.');
      return;
    }
    const members = new Map(graph.nodes.map(node => [node.id, node.label]));
    const inputs = (reply.value.space.links ?? []).flatMap(({ source, target }) => {
      if (members.has(source.nodeId) === members.has(target.nodeId)) return [];
      const incoming = members.has(target.nodeId);
      const port = incoming ? target : source;
      return [members.get(port.nodeId) + ' · ' + port.portId + (incoming ? ' (input)' : ' (output)')];
    });
    const sizes = Object.fromEntries(nodes.filter(node => members.has(node.id)).map(node => [node.id, spaceNodeSize(node)]));
    const snapshot = { canvas: 'space' as const, projectId: project, baseRevision: reply.value.revision, graph, sizes, inputs };
    if (name) {
      const saved = await api.saveTemplate({ ...snapshot, name });
      if (!saved.ok) throw new Error(saved.error.message);
      return saved.value;
    }
    templates.save(snapshot);
  }

  async function copySelection(selectionIds = selection.map(node => node.id)) {
    const api = window.forge?.project;
    if (!api || !selectionIds.length || pendingWrites > 0 || working) return;
    const copyingProject = projectId.current;
    const ids = new Set(selectionIds);
    try {
      const reply = await api.view();
      if (!reply.ok || reply.value.space.projectId !== copyingProject || projectId.current !== copyingProject || workingProject.current) {
        throw new Error('Selection changed');
      }
      const graph = selectedGraph(reply.value, ids, true);
      if (!graph.nodes.length && !graph.groups.length) return false;
      const copiedIds = new Set(graph.nodes.filter(node => !node.size).map(node => node.id));
      const measuredSizes = Object.fromEntries(nodes.flatMap(node => {
        const { width, height } = node.measured ?? {};
        return copiedIds.has(node.id) && width && height ? [[node.id, { width, height }]] : [];
      }));
      const saved = await api.clipboardWrite(copyingProject, encodeSpaceClipboard({ ...graph, sourceProjectId: copyingProject, measuredSizes }));
      if (!saved.ok) {
        notify('Copy', 'failed', saved.error.message);
        return false;
      }
      const count = graph.nodes.length || graph.groups.length;
      const item = graph.nodes.length ? 'object' : 'group';
      notify('Copy', 'success', count + ' ' + item + (count === 1 ? ' copied.' : 's copied.'));
      setSpaceMenu(undefined);
      return true;
    } catch {
      notify('Copy', 'failed', 'Could not copy the selection.');
    }
  }

  async function cutSelection(ids = selection.map(node => node.id)) {
    const copyingProject = projectId.current;
    if (await copySelection(ids) && projectId.current === copyingProject && !workingProject.current && !preparingProject.current) {
      deleteSelection(ids);
    }
  }

  function publicAddress(value: string) {
    if (!/^https:\/\/\S+$/i.test(value) || value.length > 4096) return undefined;
    try { return new URL(value).href; } catch { return undefined; }
  }

  async function openAddress(raw: string, position: ProjectPosition, quick: boolean) {
    const project = projectId.current;
    const reply = await window.forge?.project.checkLink({ projectId: project, address: raw });
    if (!reply?.ok || projectId.current !== project) return;
    if (reply.value.level !== 'green') {
      inspectAddress(raw);
      return;
    }
    const url = new URL(reply.value.address);
    url.hash = '';
    addObject('site', position, {
      site: { reference: null, url: url.href, ...(quick && { anonymous: true }) }, openAfterCreate: quick,
    });
  }

  function openWebSearch() {
    const bounds = canvasElement.current?.getBoundingClientRect();
    if (!bounds) return;
    setWebSearchLocation(spacePointer.current ?? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
  }

  async function pasteSelection(screen?: ProjectPosition) {
    const api = window.forge?.project;
    if (!api || !realProject || pendingWrites > 0 || workingProject.current || activeImport.current) return;
    const pastingProject = projectId.current;
    const target = screen ?? spacePointer.current ?? { x: Math.min(window.innerWidth - 268, 530), y: 300 };
    try {
      const reply = await api.clipboardRead(pastingProject);
      if (projectId.current !== pastingProject || workingProject.current || activeImport.current) return;
      if (!reply.ok) { notify('Paste', 'failed', reply.error.message); return; }
      if (!reply.value) return;
      if (reply.value.kind === 'image') {
        importFiles(target, undefined, undefined, reply.value.token);
        return;
      }
      if (reply.value.kind === 'files') {
        importFiles(target, reply.value.token);
        return;
      }
      const { text } = reply.value;
      const position = screenToFlowPosition(target, { snapToGrid: snap });
      const schematic = decodeSchematicClipboard(text);
      const transferred = schematic && schematicToSpace(schematic, pastingProject);
      const clipboard = transferred ? transferred.clipboard : decodeSpaceClipboard(text);
      const skipped = transferred ? transferred.skipped : 0;
      if (!clipboard) {
        if (!text.trim()) return;
        if (/^https?:\/\//i.test(text.trim())) {
          await openAddress(text, target, false);
          return;
        }
        if (new TextEncoder().encode(text).byteLength > 256 * 1024) {
          notify('Paste', 'failed', 'The text exceeds the 256 KiB limit for a Note.');
          return;
        }
        applySpaceChange({ kind: 'add', node: {
          id: crypto.randomUUID(), label: 'Untitled note', position, content: { kind: 'note', text },
        } });
        return;
      }
      const pasted = clipboard.nodes;
      const positions = [...pasted.map(node => node.position), ...clipboard.groups.flatMap(group => group.frame ? [group.frame.position] : [])];
      if (!positions.length) {
        if (skipped) notify('Paste', 'failed', 'This selection has no objects that Space supports.');
        return;
      }
      const x = Math.min(...positions.map(point => point.x));
      const y = Math.min(...positions.map(point => point.y));
      const offset = { x: position.x - x, y: position.y - y };
      const result = await applySpaceChange({
        kind: 'paste',
        nodes: pasted.map(node => ({ ...node, position: { x: node.position.x + offset.x, y: node.position.y + offset.y } })),
        groups: clipboard.groups.map(group => offsetGroup(group, offset)),
        links: clipboard.links,
        clipboardFiles: clipboard.files,
        pastedFromSchematic: transferred ? true : undefined,
      });
      if (result && skipped) notify('Paste', 'success',
        skipped === 1 ? 'One unsupported object or connection was skipped.' : skipped + ' unsupported objects or connections were skipped.');
    } catch (error) {
      notify('Paste', 'failed', error instanceof Error ? error.message : 'Could not read the clipboard.');
    }
  }

  function startArrow(kind: ArrowKind, screen: ProjectPosition) {
    const start = screenToFlowPosition(screen, { snapToGrid: snap });
    setArrowDrawing({ kind, points: [start], pointer: start });
  }

  function placeArrowPoint(event: React.PointerEvent) {
    if (!arrowDrawing || event.button !== 0 || !(event.target instanceof Element) ||
      !event.target.closest('.react-flow') || event.target.closest('button')) return false;
    event.preventDefault();
    event.stopPropagation();
    const point = screenToFlowPosition({ x: event.clientX, y: event.clientY }, { snapToGrid: snap });
    const points = [...arrowDrawing.points, point];
    if (finishArrow(points, arrowDrawing.kind, event.shiftKey)) saveSpaceArrow({ kind: arrowDrawing.kind, points });
    else setArrowDrawing({ ...arrowDrawing, points, pointer: point });
    return true;
  }

  function saveSpaceArrow(drawing: ArrowDrawing) {
    const { points } = drawing;
    if (points.every(point => point.x === points[0].x && point.y === points[0].y)) {
      setArrowDrawing(undefined);
      return;
    }
    const { position, size, arrow } = arrowGeometry(drawing);
    setArrowDrawing(undefined);
    applySpaceChange({ kind: 'add', node: {
      id: crypto.randomUUID(), label: arrow.kind === 'straight' ? 'Straight arrow' : 'Bézier arrow', position, size,
      content: { kind: 'portal', plainId: crypto.randomUUID(), typeId: arrowType, schemaVersion: 1, payload: JSON.stringify(arrow) },
    } });
  }

  function expandGroupMove(positions: Map<string, ProjectPosition>) {
    const origins = dragOrigins.current;
    const groupDeltas = new Map<string, ProjectPosition>();
    for (const node of nodes) {
      if (node.data.kind !== 'group') continue;
      const from = origins.get(node.id);
      const to = positions.get(node.id);
      if (from && to) groupDeltas.set(node.id, { x: to.x - from.x, y: to.y - from.y });
    }
    if (!groupDeltas.size) return;
    for (const group of dragGroups.current) {
      const offset = groupDeltas.get(group.id);
      if (!offset) continue;
      for (const id of group.members) {
        const origin = origins.get(id);
        if (origin) positions.set(id, { x: origin.x + offset.x, y: origin.y + offset.y });
      }
    }
  }

  function applyNodeChanges(changes: NodeChange<CardNode>[]) {
    changes = changes.filter(copyDrag.keep);
    const positions = new Map(changes.flatMap(change => change.type === 'position' && change.position && change.dragging
      ? [[change.id, change.position] as const] : []));
    if (positions.size && dragOrigins.current.size) {
      expandGroupMove(positions);
      changes = [...changes.filter(change => change.type !== 'position' || !positions.has(change.id)),
        ...[...positions].map(([id, position]) => ({ type: 'position' as const, id, position, dragging: true }))];
    }
    const kept = marqueeBase.current?.nodes;
    if (kept) changes = changes.filter(change => change.type !== 'select' || change.selected || !kept.has(change.id));
    if (changes.length) onNodesChange(changes);
  }

  function applyEdgeChanges(changes: EdgeChange<Edge>[]) {
    const kept = marqueeBase.current?.edges;
    onEdgesChange(kept ? changes.filter(change => change.type !== 'select' || change.selected || !kept.has(change.id)) : changes);
  }

  function startMarquee(event: React.PointerEvent) {
    spaceKey.cancelTaps();
    if (drawingGroup || spacePanning) return;
    copyDrag.capture(event, canEditGraph && !arrowDrawing);
    if (placeArrowPoint(event)) return;
    if (event.button !== 0 || !event.isPrimary) return;
    const pane = event.target instanceof Element && event.target.classList.contains('react-flow__pane');
    marqueeBase.current = event.shiftKey && pane ? {
      nodes: new Set(selection.map(node => node.id)), edges: new Set(edges.filter(edge => edge.selected).map(edge => edge.id)),
    } : undefined;
  }

  function endMarquee() {
    const captured = marqueeBase.current;
    if (!captured) return;
    queueMicrotask(() => {
      if (marqueeBase.current !== captured) return;
      marqueeBase.current = undefined;
      // React Flow's box tracks the last rectangle. Keep it visible even if the added area was empty.
      if (captured.nodes.size && !flowStore.getState().nodesSelectionActive) flowStore.setState({ nodesSelectionActive: true });
    });
  }

  function startDrag(event: MouseEvent | TouchEvent, node: CardNode, draggingNodes: CardNode[]) {
    if (copyDrag.start(event, () => {
      const dragged = draggingNodes.length ? draggingNodes : [node];
      const ids = new Set(dragged.map(item => item.id));
      return nodesInSelection(ids).filter(item => !item.data.provisional).map(item => {
        const size = spaceNodeSize(item);
        return { id: item.id, position: item.position, ...size, outline: item.data.kind === 'group',
          points: item.data.arrow?.points.map(point => ({ x: point.x * size.width, y: point.y * size.height })) };
      });
    })) return;
    dragOrigins.current = new Map(nodes.map(node => [node.id, node.position]));
    const groups = storedSpaceGroups();
    dragGroups.current = groups.length ? reconcileGroupMembers(groups, spaceGroupObjects(dragOrigins.current)) : groups;
  }

  async function duplicateSpace(ids: ReadonlySet<string>, offset: ProjectPosition) {
    const api = window.forge?.project;
    if (!api || !canEditGraph || (!offset.x && !offset.y)) return;
    const currentProject = projectId.current;
    setPendingWrites(count => count + 1);
    try {
      await writeQueue.current;
      if (projectId.current !== currentProject || workingProject.current || activeImport.current) return;
      const reply = await api.view();
      if (projectId.current !== currentProject || workingProject.current || activeImport.current) return;
      if (!reply.ok) { notify('Duplicate', 'failed', reply.error.message); return; }
      if (reply.value.space.projectId !== currentProject || reply.value.revision !== revision.current) return;
      const graph = selectedGraph(reply.value, ids, true);
      const copiedIds = new Set([...graph.nodes, ...graph.groups].map(item => item.id));
      if ([...ids].some(id => !copiedIds.has(id))) return;
      const existing = new Set([...reply.value.space.nodes, ...(reply.value.space.groups ?? [])].map(node => node.id));
      await commit({ kind: 'paste', ...graph, captureEditorPresets: true,
        groups: graph.groups.map(group => offsetGroup(group, offset)), nodes: graph.nodes.map(node => ({ ...node,
        position: { x: node.position.x + offset.x, y: node.position.y + offset.y },
      })) }, async () => {
        const updated = await api.view();
        if (!updated.ok) throw new Error(updated.error.message);
        if (projectId.current !== currentProject || updated.value.space.projectId !== currentProject) return;
        const copies = [...updated.value.space.nodes, ...(updated.value.space.groups ?? [])].filter(node => !existing.has(node.id));
        syncSpace(updated.value, new Set(copies.map(node => node.id)));
      }, undefined, 'Duplicate');
    } catch {
      notify('Duplicate', 'failed', 'Could not duplicate the selection.');
    } finally {
      setPendingWrites(count => count - 1);
    }
  }

  function stopDrag(draggingNodes: CardNode[]) {
    const previous = dragOrigins.current;
    if (!previous.size) return;
    const changed = draggingNodes.some(node => {
      const origin = previous.get(node.id);
      return origin && (origin.x !== node.position.x || origin.y !== node.position.y);
    });
    const positions = new Map(draggingNodes.map(node => [node.id, node.position]));
    expandGroupMove(positions);
    const stored = storedSpaceGroups(previous);
    const before = dragGroups.current;
    const groups = before.length ? reconcileGroupMembers(before.map(group => {
      const position = positions.get(group.id);
      return group.frame && position ? { ...group, frame: { ...group.frame, position } } : group;
    }), spaceGroupObjects(positions)) : before;
    dragOrigins.current = new Map();
    dragGroups.current = [];
    const owners = new Map(groups.flatMap(group => group.members.map(id => [id, group.id] as const)));
    const updatePositions = (next: Map<string, ProjectPosition>, saved = false) => setNodes(current => current.map(item => {
      const position = positions.has(item.id) ? next.get(item.id) : undefined;
      const moved = position ? { ...item, position, dragging: false } : item;
      const groupId = owners.get(item.id);
      return saved && item.data.kind !== 'group' && item.data.groupId !== groupId
        ? { ...moved, data: { ...moved.data, groupId } } : moved;
    }));
    if (!changed) return updatePositions(previous);
    const placements = [...positions].map(([id, position]) => ({ id, position }));
    commit({ kind: 'moveSelection', placements,
      previousGroupMembership: changedGroupMembers(stored, before), groupMembership: changedGroupMembers(before, groups) },
      () => updatePositions(positions, true), () => updatePositions(previous));
  }

  function flushViewport() {
    window.clearTimeout(viewportTimer.current);
    const input = pendingViewport.current;
    const api = window.forge?.project;
    if (!api || !input) return;
    pendingViewport.current = undefined;
    writeQueue.current = writeQueue.current.then(async () => {
      const result = await api.saveViewport(input);
      if (!result.ok) {
        lastSaveFailed.current = true;
        notify('Save view', 'failed', result.error.message);
      }
    }).catch(() => {
      lastSaveFailed.current = true;
      notify('Save view', 'failed');
    });
  }

  function saveViewport(viewport: ProjectViewport) {
    if (!realProject || workingProject.current) return;
    pendingViewport.current = { projectId: projectId.current, viewport };
    window.clearTimeout(viewportTimer.current);
    viewportTimer.current = window.setTimeout(flushViewport, 2000);
  }

  function changeView(action: Promise<boolean>) {
    const project = projectId.current;
    void action.then(changed => { if (changed && projectId.current === project) saveViewport(getViewport()); });
  }

  function fitAll() {
    const canvas = canvasElement.current;
    if (!canvas?.clientWidth || !canvas.clientHeight) return;
    const request = ++fitRequest.current;
    const project = projectId.current;
    const viewportToFit = () => {
      const { nodes: all, minZoom, maxZoom } = flowStore.getState();
      const current = all.filter(node => !node.hidden);
      if (!current.length) return { x: 0, y: 0, zoom: 1 };
      const bounds = getNodesBounds(current.map(node => ({ ...node, measured: spaceNodeSize(node) })));
      return getViewportForBounds(bounds, canvas.clientWidth, canvas.clientHeight, minZoom, maxZoom, '96px');
    };
    const equalView = (a: ProjectViewport, b: ProjectViewport) => a.x === b.x && a.y === b.y && a.zoom === b.zoom;
    changeView((async () => {
      if (!await setViewport(viewportToFit())) return false;
      const initial = getViewport();
      // The initial fit reveals unmeasured cards. Let their ResizeObserver publish real bounds.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      if (request !== fitRequest.current || project !== projectId.current || canvasElement.current !== canvas ||
        canvas.hidden || !equalView(getViewport(), initial)) return false;
      const fitted = viewportToFit();
      return equalView(initial, fitted) || setViewport(fitted);
    })());
  }

  function finishMove(event: MouseEvent | TouchEvent | null, viewport: ProjectViewport) {
    if (!event) return;
    saveViewport(viewport);
    if (opened || arrowDrawing || drawingGroup || spaceMenu || openMenuCount || zoomGestureStart.current >= 3 || viewport.zoom < 3) return;
    const canvas = canvasElement.current;
    const pointer = event.type === 'wheel' && event instanceof MouseEvent ? event
      : event.type === 'touchend' && event instanceof TouchEvent ? event.changedTouches[0] : undefined;
    if (!canvas || !pointer) return;
    const target = document.elementFromPoint(pointer.clientX, pointer.clientY)?.closest<HTMLElement>('.react-flow__node');
    if (!target || !canvas.contains(target)) return;
    const node = nodes.find(item => item.id === target.dataset.id);
    if (node && node.data.kind !== 'group') openCard(node, target);
  }

  function showSpaceMenu(mode: 'context' | 'objects' | 'selection', screen?: ProjectPosition, targetId?: string) {
    const bounds = canvasElement.current?.getBoundingClientRect();
    if (!bounds || workingProject.current || activeImport.current) return;
    const point = screen ?? spacePointer.current ?? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    if (mode === 'selection') {
      const selectionIds = targetId && !selection.some(node => node.id === targetId) ? [targetId] : selection.map(node => node.id);
      setSpaceMenu({ mode, screen: point, selectionIds });
    } else {
      setSpaceMenu({ mode, screen: point });
    }
  }

  async function performWindowAction(action: Parameters<NonNullable<Window['forge']>['windowAction']>[0]) {
    const actionApi = window.forge?.windowAction;
    if (!actionApi) return false;
    try {
      const result = await actionApi(action);
      if (result.ok) return true;
      setProjectMessage(result.error.message);
    } catch {
      setProjectMessage('Could not change the window mode.');
    }
    return false;
  }

  function windowCommand(action: Parameters<NonNullable<Window['forge']>['windowAction']>[0]) {
    if (action === 'close' || action === 'quit') void requestClose({ kind: action === 'close' ? 'window' : 'quit' });
    else void performWindowAction(action);
  }

  function showSample() {
    setNodes(sample.map(node => ({ ...node, data: { ...node.data }, position: { ...node.position } })));
    setEdges([{ id: 'sample-link', source: 'gallery', target: 'palette', ...defaultEdgeOptions }]);
    setProjectTitle('Production workspace');
    fileOrigin.current = undefined;
    setNavigationHistory([]);
    resetPlains();
    setDestination('Space');
  }

  function currentLocation(): WorkspaceLocation {
    switch (destination) {
      case 'Space': return { page: destination, plain: opened, inline: inlineCardRef.current };
      case 'Settings': return { page: destination, settings: settingsSection, component: selectedComponent };
      case 'Documentation': return { page: destination, documentation: documentationPage, documentationAnchor };
      case 'Logs': return { page: destination, logQuery: initialLogsQuery };
      case 'Agents': return { page: destination, agent: agentPage };
      case 'Templates': return { page: destination, library: templateCanvas };
      default: return { page: destination };
    }
  }

  function showLocation(next: WorkspaceLocation, previous = currentLocation()) {
    setSectionQuery('');
    setSpaceMenu(undefined);
    if (next.page === 'Space' || next.page === 'Welcome') fileOrigin.current = undefined;
    else if (destination === 'Space' || destination === 'Welcome') fileOrigin.current = previous;
    if (next.page !== 'Space' && destination === 'Space') {
      if (!opened) restoredViewport.current = getViewport();
      dismissInlineEditor();
    }
    if (next.page === 'Space') {
      setOpened(next.plain);
      if (next.inline && nodes.some(node => node.id === next.inline)) activateInlineEditor(next.inline);
    }
    if (next.page === 'Settings') {
      setSettingsSection(next.settings ?? 'workspace');
      setSelectedComponent(next.component);
    }
    if (next.page === 'Documentation') {
      setDocumentationPage(next.documentation ?? 'quick-start');
      setDocumentationAnchor(next.documentationAnchor);
    }
    if (next.page === 'Logs') setInitialLogsQuery(next.logQuery ?? '');
    if (next.page === 'Agents') setAgentPage(next.agent ?? agentPage);
    if (next.page === 'Templates') setTemplateCanvas(next.library ?? (openedNode?.data.editor ? 'pipeline' : 'space'));
    setDestination(next.page);
  }

  function navigate(page: Destination, details: Omit<WorkspaceLocation, 'page'> = {}) {
    if (workingProject.current) return;
    const previous = currentLocation();
    const next: WorkspaceLocation = page === 'Settings' ? { page, settings: settingsSection, ...details }
      : page === 'Documentation' ? { page, documentation: documentationPage, ...details }
      : page === 'Logs' ? { page, logQuery: '', ...details }
      : page === 'Agents' ? { page, agent: agentPage, ...details }
      : page === 'Templates' ? { page, library: openedNode?.data.editor ? 'pipeline' : 'space', ...details }
      : { page, ...details };
    if (previous.page === next.page && previous.plain === next.plain && previous.inline === next.inline && previous.settings === next.settings &&
      previous.component === next.component && previous.documentation === next.documentation &&
      previous.documentationAnchor === next.documentationAnchor && previous.logQuery === next.logQuery &&
      previous.agent === next.agent && previous.library === next.library) {
      setSectionQuery('');
      return;
    }
    const finish = () => {
      setNavigationHistory(history => [...history.slice(-99), previous]);
      showLocation(next, previous);
    };
    if (page !== 'Space' || leaveCard(false, finish)) finish();
  }

  function returnToProject() {
    if (workingProject.current) return;
    const origin = fileOrigin.current ?? { page: realProject ? 'Space' : 'Welcome' };
    const index = navigationHistory.lastIndexOf(origin);
    setNavigationHistory(index < 0 ? [] : navigationHistory.slice(0, index));
    showLocation(origin);
  }

  function goBack() {
    if (workingProject.current) return;
    if (destination === 'Logs' && logsBack.current?.()) return;
    if (destination === 'Space' && inlineCardRef.current) {
      dismissInlineEditor(true);
      return;
    }
    if (destination === 'Space' && opened) {
      if (sourcesBack.current) sourcesBack.current();
      else leaveCard(true);
      return;
    }
    const previous = navigationHistory.at(-1);
    if (!previous) {
      if (destination !== 'Space') showLocation({ page: realProject ? 'Space' : 'Welcome' });
      else leaveCard(true);
      return;
    }
    setNavigationHistory(history => history.slice(0, -1));
    showLocation(previous);
  }

  function leaveCard(queueSave = false, afterLayoutSave?: () => void) {
    const layout = layoutSave.current;
    if (layout && openedNode && (pendingWrites > 0 || dirtyPlainsRef.current.has(openedNode.id))) {
      void layout.flush().then(saved => {
        if (!saved || layoutSave.current !== layout) return;
        resetPlains();
        afterLayoutSave?.();
      });
      return false;
    }
    const writingBefore = writeQueue.current;
    if (nodeCanvasOpened && document.activeElement instanceof HTMLTextAreaElement &&
      document.activeElement.closest('.scheme-canvas')) document.activeElement.blur();
    if (openedNode && (pendingWrites > 0 || writingBefore !== writeQueue.current)) {
      if (queueSave && (nodeCanvasOpened || openedNode.data.site || openedNode.data.cinema)) queuedPlainBack.current = openedNode.id;
      return false;
    }
    if (openedNode && dirtyPlains.has(openedNode.id)) {
      notify('Leave editor', 'warning', openedNode.data.asset ? 'Save or discard the file changes before leaving.'
        : 'Save or discard changes in ' + openedNode.data.title + ' before leaving.');
      return false;
    }
    resetPlains();
    return true;
  }

  function leaveCardFromWheel() {
    if (destination !== 'Space' || !openedNode || openMenuCount || projectDialog || closeIntent ||
      document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], .plain-workbench [popover]:popover-open')) return;
    if (leaveCard(true)) plainWheelUntil.current = performance.now() + plainWheelPause;
  }

  function leavePlainOnEscape() {
    if (destination !== 'Space' || !openedNode || openMenuCount || projectDialog || closeIntent ||
      document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], .plain-workbench [popover]:popover-open')) return false;
    leaveCard(true);
    return true;
  }

  async function saveProviderResult(kind: 'model' | 'transcription', targetId: string, resultId: string, datasetTargetId?: string) {
    const api = window.forge?.project;
    if (!api) return 'Forge Core is unavailable.';
    const requestedProject = projectId.current;
    setPendingWrites(count => count + 1);
    const saving = writeQueue.current.then(async () => {
      if (requestedProject !== projectId.current) return 'Open the project again before saving.';
      const input = { projectId: requestedProject, targetId, resultId, baseRevision: revision.current, operationId: crypto.randomUUID() };
      const saved = await (kind === 'model' ? api.modelSave({ ...input, datasetTargetId }) : api.transcriptionSave(input));
      if (!saved.ok) return saved.error.message;
      revision.current = saved.value.revision;
      const next = await api.view();
      if (!next.ok || next.value.space.projectId !== requestedProject || requestedProject !== projectId.current) {
        return 'Reopen the project to check the saved result.';
      }
      revision.current = next.value.revision;
      syncSpace(next.value, new Set(datasetTargetId ? [targetId, datasetTargetId] : [targetId]));
      notify('Save result', 'success');
    });
    writeQueue.current = saving.then(() => {}, () => {});
    try { return await saving; }
    finally { setPendingWrites(count => count - 1); }
  }

  async function runPipelineBatch(id: string, agentRequestId?: string) {
    const api = window.forge?.project;
    if (!api || pendingWrites || workingProject.current) return false;
    const active = projectId.current;
    setPendingWrites(count => count + 1);
    notify('Pipeline batch', 'running');
    try {
      const reply = await api.runPipelineBatch({ agentRequestId, projectId: active, nodeId: id, baseRevision: revision.current, operationId: crypto.randomUUID() });
      if (projectId.current !== active) return false;
      if (!reply.ok) {
        notify('Pipeline batch', 'failed', reply.error.message);
        if (reply.error.code === 'PIPELINE_COMPONENT_REQUIRED' && reply.error.message.includes('SAM 3')) openComponentSettings('sam3');
        return false;
      }
      revision.current = reply.value.revision;
      syncSpace(reply.value, new Set([id]));
      notify('Pipeline batch', 'success');
      return true;
    } catch {
      if (projectId.current === active) notify('Pipeline batch', 'failed', 'Pipeline batch failed.');
      return false;
    }
    finally { setPendingWrites(count => count - 1); }
  }

  async function saveWorkflow(id: string, config: WorkflowConfig, autosaveLayout = false) {
    const api = window.forge?.project;
    if (!api || (!autosaveLayout && pendingWrites > 0)) return false;
    return commit({ kind: 'editWorkflow', id, config }, async () => {
      if (autosaveLayout) {
        setNodes(current => current.map(node => node.id === id && node.data.workflow
          ? { ...node, data: { ...node.data, workflow: { ...node.data.workflow, config } } }
          : node));
      } else {
        const reply = await api.view();
        if (!reply.ok) throw new Error(reply.error.message);
        syncSpace(reply.value, new Set([id]));
      }
      setWorkflowStatus(current => {
        if (current.get(id)?.state !== 'error') return current;
        const updated = new Map(current);
        updated.delete(id);
        return updated;
      });
    }, undefined, autosaveLayout ? 'Save Framework' : undefined, autosaveLayout);
  }

  async function runWorkflow(id: string, afterWrites = false, layoutExport?: LayoutExportRequest) {
    const api = window.forge?.project;
    const project = projectId.current;
    const queuePulse = nodes.find(node => node.id === id)?.data.kind === 'signalButton' &&
      [...workflowStatus.values()].some(status => status.terminal && status.state === 'running');
    if (!api || (workflowBusy && !queuePulse) || (!afterWrites && pendingWrites > 0)) return;
    workflowRequests.current++;
    setWorkflowBusy(true);
    setWorkflowStatus(current => new Map(current).set(id, { state: 'running' }));
    try {
      if (afterWrites) {
        await writeQueue.current;
        if (projectId.current !== project) return;
        if (pendingWrites > 0 && lastSaveFailed.current) {
          setWorkflowStatus(current => new Map(current).set(id, { state: 'error', detail: 'The pending changes could not be saved.' }));
          return;
        }
      }
      const reply = await api.runWorkflow({ projectId: project, nodeId: id, layoutExport });
      if (projectId.current !== project) return;
      const status: WorkflowStatus = !reply.ok ? { state: 'error', detail: reply.error.message }
        : reply.value.failed ? { state: 'error', pulse: reply.value.pulse, detail: 'One or more workflow actions failed.' }
        : { state: 'done', pulse: reply.value.pulse };
      setWorkflowStatus(current => {
        const reported = current.get(id);
        if (status.pulse && reported?.pulse === status.pulse && reported.state !== 'running') return current;
        return new Map(current).set(id, status);
      });
    } catch {
      if (projectId.current === project) setWorkflowStatus(current => new Map(current).set(id, { state: 'error', detail: 'Workflow unavailable.' }));
    } finally {
      if (--workflowRequests.current === 0) setWorkflowBusy(false);
    }
  }

  const workflowSelection = useRef(new Set<string>());
  workflowSelection.current = new Set(selection.map(node => node.id));
  const workflowSpaceSync = useRef(syncSpace);
  workflowSpaceSync.current = syncSpace;
  useEffect(() => {
    const api = window.forge?.project;
    if (!api) return;
    const sync = (id: string, view: ProjectView) => {
      if (id !== projectId.current) return;
      void writeQueue.current.then(() => {
        if (id !== projectId.current || view.revision < revision.current) return;
        revision.current = view.revision;
        workflowSpaceSync.current(view, workflowSelection.current);
      });
    };
    const unsubscribeWorkflow = api.onWorkflow(event => {
      if (event.projectId !== projectId.current) return;
      if (event.signalSchedules) setSignalSchedules(event.signalSchedules);
      if (event.nodeId && event.status) setWorkflowStatus(current => new Map(current).set(event.nodeId!, event.status!));
      if (event.signalDelivery) {
        const { pulse, signalAt, targets } = event.signalDelivery;
        const indicators = targets.filter(target => target.indicator);
        if (indicators.length) setWorkflowStatus(current => {
          const updated = new Map(current);
          for (const { nodeId } of indicators) updated.set(nodeId, { state: 'done', pulse, signalAt });
          return updated;
        });
      }
      if (event.view) sync(event.projectId, event.view);
    });
    const unsubscribeImported = api.onImportedFilesChanged(sync);
    return () => { unsubscribeWorkflow(); unsubscribeImported(); };
  }, []);

  const calendarSchedules = useMemo(() => {
    const calendars = new Map(nodes.flatMap(({ id, data }) => data.calendar ? [[id, data.calendar]] : []));
    const schedules = new Map<string, readonly CalendarEntry[]>();
    for (const link of links) {
      if (link.dataType !== 'CalendarSchedules') continue;
      const entries = calendars.get(link.source.nodeId);
      if (entries) schedules.set(link.target.nodeId, entries.filter(entry => entry.scheduleTime)
        .sort((a, b) => (a.date + a.scheduleTime).localeCompare(b.date + b.scheduleTime)));
    }
    return schedules;
  }, [links, nodes]);

  const linkedExportPaths = useMemo(() => {
    const sourceFolders = new Map<string, string>();
    for (const { id, data } of nodes) {
      if (data.kind === 'documents' && data.workflow) {
        sourceFolders.set(id, String(data.workflow.config.folder || defaultDocumentaryFolder));
      } else if (data.kind === 'directory') {
        const folder = (data.directoryScope ?? rootDirectoryScope).folder.join('/');
        sourceFolders.set(id, folder === 'root' ? './root' : folder || 'root');
      }
    }
    const paths = new Map<string, LinkedExportPath>();
    for (const link of links) {
      if (link.dataType !== 'ExportPath' || link.target.portId !== 'exportPath') continue;
      const folder = sourceFolders.get(link.source.nodeId);
      if (folder !== undefined) paths.set(link.target.nodeId, { folder, key: JSON.stringify([link.id, folder]) });
    }
    return paths;
  }, [links, nodes]);

  const converterInputs = useMemo(() => {
    const kinds = new Map(nodes.map(node => [node.id, node.data.kind]));
    const inputs = new Map<string, boolean>();
    for (const link of links) {
      const id = link.target.nodeId;
      if (kinds.get(id) !== 'converter' || link.target.portId !== 'files') continue;
      inputs.set(id, inputs.get(id) === true || kinds.get(link.source.nodeId) === 'directory');
    }
    return inputs;
  }, [links, nodes]);

  const scopePoolIds = useMemo(() => {
    const cards = new Map(nodes.map(node => [node.id, node.data.kind]));
    return JSON.stringify([...new Set(links.filter(link => link.source.portId === 'out' && cards.get(link.source.nodeId) === 'pool' &&
      ((link.target.portId === 'media' && scopeKind(cards.get(link.target.nodeId) ?? '')) ||
       (link.target.portId === 'audio' && audioScopeKind(cards.get(link.target.nodeId) ?? '')))).map(link => link.source.nodeId))]);
  }, [links, nodes]);
  const [scopePoolFiles, setScopePoolFiles] = useState<ReadonlyMap<string, { visual?: ScopeSource; audio?: AudioScopeSource }>>(new Map());
  const scopeProject = realProject ? projectId.current : '';
  const scopePoolRevision = revision.current;
  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !scopeProject || scopePoolIds === '[]') return;
    let active = true;
    const pools: string[] = JSON.parse(scopePoolIds);
    for (const nodeId of pools) {
      void api.poolContents({ projectId: scopeProject, nodeId }).then(reply => {
        if (!active) return;
        const files = reply.ok ? reply.value.files : [];
        const visuals = files.filter(file => file.format && (imageFormat(file.format) || videoFormat(file.format)));
        const sounds = files.filter(file => file.format && audioScopeFormat(file.format));
        const file = visuals.length === 1 ? visuals[0] : undefined;
        const sound = sounds.length === 1 ? sounds[0] : undefined;
        const selection = (versionId: string) => ({ projectId: scopeProject, nodeId, versionId });
        setScopePoolFiles(previous => {
          const next = new Map(previous);
          next.set(nodeId, {
            visual: file?.format ? { ...selection(file.versionId), asset: { name: file.name, format: file.format }, viewer: true } : undefined,
            audio: sound ? { ...selection(sound.versionId), name: sound.name } : undefined,
          });
          return next;
        });
      }).catch(() => {});
    }
    return () => { active = false; };
  }, [scopePoolIds, scopeProject, scopePoolRevision, directoryEpoch]);

  const scopeEditorInputs = useMemo(() => {
    const cards = new Map(nodes.map(node => [node.id, node.data]));
    const inputs = new Map<string, string>();
    for (const link of links) {
      if (link.target.portId !== 'media' || !scopeKind(cards.get(link.target.nodeId)?.kind ?? '')) continue;
      const card = cards.get(link.source.nodeId);
      const asset = card?.editorInput?.asset;
      if (card?.kind === 'simpleEditor' && link.source.portId === 'files' && asset &&
        (imageFormat(asset.format) || videoFormat(asset.format))) inputs.set(link.source.nodeId, asset.versionId);
    }
    return JSON.stringify([...inputs]);
  }, [links, nodes]);
  const [scopeEditorFiles, setScopeEditorFiles] = useState<ReadonlyMap<string, {
    inputVersion: string; source: ScopeSource;
  }>>(new Map());
  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !scopeProject || scopeEditorInputs === '[]') {
      setScopeEditorFiles(current => current.size ? new Map() : current);
      return;
    }
    const projectId = scopeProject;
    const inputs = new Map<string, string>(JSON.parse(scopeEditorInputs));
    const requests = new Map<string, AbortController>();
    function load(nodeId: string, versionId: string) {
      requests.get(nodeId)?.abort();
      const request = new AbortController();
      requests.set(nodeId, request);
      const { signal } = request;
      void requestPlaybackSource(() => api!.liveEditorScopeOutput({ projectId, nodeId, versionId }), signal).then(reply => {
        if (signal.aborted || !reply?.ok) return;
        const asset = reply.value;
        setScopeEditorFiles(current => new Map(current).set(nodeId, {
          inputVersion: versionId, source: { projectId, nodeId, versionId: asset.versionId, asset, viewer: true },
        }));
      }).catch(() => {});
    }
    setScopeEditorFiles(current => new Map([...current].filter(([nodeId, file]) =>
      file.source.projectId === projectId && inputs.get(nodeId) === file.inputVersion)));
    const unsubscribe = api.onLiveEditorChanged((project, nodeId) => {
      const versionId = inputs.get(nodeId);
      if (project === projectId && versionId) load(nodeId, versionId);
    });
    for (const [nodeId, versionId] of inputs) load(nodeId, versionId);
    return () => {
      unsubscribe();
      for (const request of requests.values()) request.abort();
    };
  }, [scopeProject, scopeEditorInputs]);

  const scopeSources = useMemo(() => {
    const cards = new Map(nodes.map(node => [node.id, node.data]));
    const inputs = new Map<string, ScopeSource>();
    for (const link of links) {
      if (link.target.portId !== 'media' || !Object.hasOwn(scopeTypes, cards.get(link.target.nodeId)?.kind ?? '')) continue;
      const source = cards.get(link.source.nodeId);
      const asset = source?.asset;
      if (asset && scopeSource(source.kind, asset.format, link.source.portId)) {
        inputs.set(link.target.nodeId, { projectId: projectId.current, nodeId: link.source.nodeId, asset, versionId: asset.versionId });
      } else if (source?.kind === 'simpleEditor' && link.source.portId === 'files' && source.editorInput) {
        const file = scopeEditorFiles.get(link.source.nodeId);
        if (file?.source.projectId === projectId.current && file.inputVersion === source.editorInput.asset.versionId) {
          inputs.set(link.target.nodeId, file.source);
        }
      } else if (source?.kind === 'pool' && link.source.portId === 'out') {
        const file = scopePoolFiles.get(link.source.nodeId)?.visual;
        if (file?.projectId === projectId.current) inputs.set(link.target.nodeId, file);
      }
    }
    return inputs;
  }, [links, nodes, scopePoolFiles, scopeEditorFiles]);

  const audioScopeSources = useMemo(() => {
    const cards = new Map(nodes.map(node => [node.id, node.data]));
    const inputs = new Map<string, AudioScopeSource>();
    for (const link of links) {
      if (link.target.portId !== 'audio' || !audioScopeKind(cards.get(link.target.nodeId)?.kind ?? '')) continue;
      const source = cards.get(link.source.nodeId);
      const asset = source?.asset;
      if (asset && audioScopeSource(source.kind, asset.format, link.source.portId)) {
        inputs.set(link.target.nodeId, { projectId: projectId.current, nodeId: link.source.nodeId,
          name: asset.name, versionId: asset.versionId });
      } else if (source?.kind === 'pool' && link.source.portId === 'out') {
        const file = scopePoolFiles.get(link.source.nodeId)?.audio;
        if (file?.projectId === projectId.current) inputs.set(link.target.nodeId, file);
      }
    }
    return inputs;
  }, [links, nodes, scopePoolFiles]);

  const webCollections = useMemo(() => {
    const byId = new Map(nodes.map(node => [node.id, node.data]));
    const incoming = new Map<string, string[]>();
    for (const link of links) {
      const provider = byId.get(link.source.nodeId)?.kind;
      const pooledLink = link.target.portId === 'assets' && (link.dataType === 'LinkCollection' ||
        (provider === 'pool' && link.source.portId === 'out') || (provider === 'site' && link.source.portId === 'url'));
      if (link.target.portId !== 'links' && !pooledLink) continue;
      const providers = incoming.get(link.target.nodeId) ?? [];
      providers.push(link.source.nodeId);
      incoming.set(link.target.nodeId, providers);
    }
    const result = new Map<string, WebSource[]>();
    for (const node of nodes) {
      if (node.data.kind !== 'sources' && node.data.kind !== 'linkInspection') continue;
      const visited = new Set<string>();
      const urls = new Map<string, WebSource>();
      const queue = node.data.kind === 'linkInspection' ? [...(incoming.get(node.id) ?? [])] : [node.id];
      for (let index = 0; index < queue.length; index++) {
        const id = queue[index];
        if (visited.has(id)) continue;
        visited.add(id);
        const source = byId.get(id);
        for (const item of source?.sources ?? []) {
          if (!urls.has(item.url)) urls.set(item.url, { ...item, nodeId: id, saved: true });
        }
        const url = source?.site?.url ?? source?.site?.reference?.url;
        if (source && url && !urls.has(url)) {
          const title = source.site?.reference?.title ?? (source.title === kindLabel.site ? new URL(url).hostname : source.title);
          urls.set(url, { nodeId: id, title, url });
        }
        if (source?.kind === 'sources' || source?.kind === 'pool') queue.push(...(incoming.get(id) ?? []));
      }
      result.set(node.id, [...urls.values()]);
    }
    return result;
  }, [nodes, links]);

  const [inspections, setInspections] = useState(new Map<string, LinkInspectionInput>());
  const [inspectionPolicy, setInspectionPolicy] = useState(0);
  useEffect(() => window.forge?.project.onInspectionPolicy(() => setInspectionPolicy(n => n + 1)), []);
  const inspectionKey = JSON.stringify(nodes.filter(node => node.data.kind === 'linkInspection').map(node =>
    [node.id, webCollections.get(node.id)?.map(item => item.url)]));
  const updateInspection = useEffectEvent(async (id: string, input: LinkInspectionInput) => {
    const report = { sourceRevision: input.sourceRevision, context: input.context, rows: input.report };
    const card = nodes.find(node => node.id === id);
    if (!card || card.data.kind !== 'linkInspection') return false;
    return commit({ kind: 'editLinkInspection', id, report }, () => {
      setInspections(previous => new Map(previous).set(id, input));
      linkDrafts.current.delete(id);
      setNodes(cards => cards.map(node => node.id === id ? { ...node, data: { ...node.data, linkReport: report } } : node));
    }, undefined, 'Update link report', true);
  });
  useEffect(() => {
    const api = window.forge?.project;
    const project = projectId.current;
    if (!api || !project || !realProject) return;
    let active = true;
    const targets = JSON.parse(inspectionKey) as [string, string[]][];
    setInspections(previous => new Map([...previous].filter(([id]) => targets.some(([key]) => key === id))));
    void (async () => {
      for (const [targetId] of targets) {
        const reply = await api.linkInspection({ projectId: project, targetId });
        if (!active || projectId.current !== project) return;
        if (!reply.ok) continue;
        const input = reply.value;
        const saved = nodes.find(node => node.id === targetId)?.data.linkReport;
        const refreshed = inspections.has(targetId) && inspections.get(targetId)?.context === saved?.context && input.context !== saved?.context;
        if ((input.sourceRevision !== saved?.sourceRevision || refreshed) && (input.urls.length || saved?.sourceRevision)) {
          await updateInspection(targetId, input);
        } else if (saved?.rows?.length && saved.context !== input.context) {
          setInspections(previous => { const next = new Map(previous); next.delete(targetId); return next; });
        } else {
          setInspections(previous => new Map(previous).set(targetId, input));
        }
      }
    })().catch(() => {});
    return () => { active = false; };
  }, [inspectionKey, inspectionPolicy, realProject, projectId.current]);

  const calendarTasks = useMemo(() => {
    const byCalendar = new Map<string, Set<string>>();
    const taskLinks = links.filter(link => link.dataType === 'CalendarTasks');
    if (!taskLinks.length) return byCalendar;
    const byId = new Map(nodes.map(node => [node.id, node.data.checklist]));
    for (const link of taskLinks) {
      const completed = byCalendar.get(link.source.nodeId) ?? new Set<string>();
      for (const item of byId.get(link.target.nodeId)?.items ?? []) {
        if (item.done) completed.add(item.id);
      }
      byCalendar.set(link.source.nodeId, completed);
    }
    return byCalendar;
  }, [links, nodes]);

  function editCinema(nodeId: string, lease: string, action: CinemaAction) {
    const api = window.forge?.project;
    const savingProject = projectId.current;
    if (!api || workingProject.current) return Promise.resolve({ error: 'The project is busy.' });
    setPendingWrites(count => count + 1);
    const editing = api.cinemaEdit({ lease, action }).catch(() => undefined);
    const saving = writeQueue.current.then(async () => {
      const reply = await editing;
      if (!reply) return { error: 'The journal could not be updated.' };
      if (!reply.ok) return { error: reply.error.message };
      if (savingProject === projectId.current && reply.value.revision >= revision.current) {
        if (reply.value.revision > revision.current) setHistoryActions({ canUndo: true, canRedo: false });
        revision.current = reply.value.revision;
        const cinema = reply.value.journal;
        setNodes(current => current.map(card => card.id === nodeId ? { ...card, data: { ...card.data, cinema } } : card));
      }
      return { journal: reply.value.journal };
    }).catch(() => ({ error: 'The journal could not be updated.' }))
      .finally(() => setPendingWrites(count => count - 1));
    writeQueue.current = saving.then(() => {});
    return saving;
  }

  function renderPlain(node: CardNode, setPaneDirty: (dirty: boolean) => void, visible: boolean) {
    return (
      node.data.kind === 'color' ? <ColorPlain value={node.data.previewLines?.[0]} disabled={projectLocked}
        onSave={value => commit({ kind: 'editWorkflow', id: node.id, config: { hex: value } }, () => {
          setNodes(cards => cards.map(card => card.id === node.id ? { ...card, data: { ...card.data, previewLines: [value] } } : card));
        }, undefined, 'Set swatch color')} />
        : node.data.kind === 'typingTrainer' && node.data.typing ?
        <TypingTrainer key={node.id} initial={node.data.typing} visible={visible} locked={projectLocked}
          onSave={document => commit({ kind: 'editTypingTrainer', id: node.id, document }, () => {
            setNodes(cards => cards.map(card => card.id === node.id ? { ...card, data: { ...card.data, typing: document } } : card));
          }, undefined, 'Save Typing Trainer', true)} />
        : node.data.kind === 'translationTrainer' && node.data.translation ?
        <TranslationTrainer key={node.id} initial={node.data.translation} visible={visible} locked={projectLocked}
          onSave={document => commit({ kind: 'editTranslationTrainer', id: node.id, document }, () => {
            setNodes(cards => cards.map(card => card.id === node.id ? { ...card, data: { ...card.data, translation: document } } : card));
          }, undefined, 'Save Translation Trainer', true)} />
        : node.data.kind === 'referenceMonitor' ? <ReferenceMonitor projectId={projectId.current} nodeId={node.id}
        asset={node.data.asset} active={visible} expanded />
        : Object.hasOwn(scopeTypes, node.data.kind) ? <SpaceScope key={node.id} id={node.id} projectId={projectId.current} kind={node.data.kind as ScopeKind}
        source={scopeSources.get(node.id)} active={visible} expanded exposure={node.data.exposure}
        onExposureChange={exposureKind(node.data.kind) && !projectLocked ? config =>
          commit({ kind: 'editWorkflow', id: node.id, config }, () => {
            setNodes(cards => cards.map(card => card.id === node.id ? { ...card, data: { ...card.data, exposure: config } } : card));
          }, undefined, 'Adjust exposure monitor') : undefined} />
        : audioScopeKind(node.data.kind) ? <SpaceAudioScope kind={node.data.kind}
          source={audioScopeSources.get(node.id)} active={visible} expanded />
        : node.data.workflow && node.data.kind === 'layout' ? <LayoutPlain key={node.id} projectId={projectId.current} nodeId={node.id}
          config={node.data.workflow.config} visible={visible} busy={workflowBusy || working} status={workflowStatus.get(node.id)}
          inputs={layoutInputs.byNode.get(node.id)?.inputs ?? []}
          importRevision={JSON.stringify(node.data.workflow.layoutImports ?? [])} inputRevision={links} directoryEpoch={directoryEpoch}
          onImport={token => importFiles({ x: 0, y: 0 }, token, undefined, undefined, undefined, undefined, node.id)}
          onAutoMask={async versionId => {
            const project = projectId.current;
            const api = window.forge?.project;
            if (!api) throw new Error('Auto Mask requires the desktop app.');
            const reply = await api.layoutAutoMask({ projectId: project, nodeId: node.id, versionId });
            if (!reply.ok) throw new Error(reply.error.message);
            const result = reply.value.items[0];
            if (!result?.asset) throw new Error(result?.message ?? 'Auto Mask produced no file.');
            const view = await api.view({ renderEditorOutputs: false });
            if (!view.ok || project !== projectId.current || view.value.space.projectId !== project) {
              throw new Error('The masked image was saved. Reopen Framework to refresh Imported.');
            }
            if (view.value.revision >= revision.current) {
              revision.current = view.value.revision;
              syncSpace(view.value, new Set([node.id]), true, true);
            }
            return result.asset;
          }}
          saveRef={layoutSave} onDirty={setPaneDirty} onSave={config => saveWorkflow(node.id, config, true)}
          onRun={request => runWorkflow(node.id, true, request)} />
        : node.data.workflow && node.data.kind === 'documents' ? <DocumentaryPlain key={node.id}
          projectId={projectId.current} targetId={node.id} outputVersion={node.data.workflow.outputVersion}
          settings={node.data.workflow.config} status={workflowStatus.get(node.id)} disabled={workflowBusy || pendingWrites > 0}
          onSave={config => saveWorkflow(node.id, config)} onDirty={setPaneDirty} />
        : node.data.kind === 'terminal' ? <TerminalView projectId={projectId.current} nodeId={node.id}
          name={node.data.editorInput?.asset.name} status={workflowStatus.get(node.id)} />
        : node.data.kind === 'simpleEditor' ? <React.Suspense fallback={<p role="status">Loading Editor…</p>}>
          <LiveEditor onDirty={setPaneDirty} key={node.id} nodeId={node.id} projectId={projectId.current} source={node.data.editorInput?.asset}
            renderStatus={workflowStatus.get(node.id)} />
        </React.Suspense>
        : node.data.calendar ? <CalendarPlain key={node.id} projectId={projectId.current} nodeId={node.id}
        entries={node.data.calendar} busy={pendingWrites > 0} done={calendarTasks.get(node.id)}
        onSave={entries => applySpaceChange({ kind: 'editCalendar', id: node.id, entries }, true)} />
        : node.data.kind === 'sources' ? <SourcesPlain key={node.id} projectId={projectId.current} nodeId={node.id}
          items={webCollections.get(node.id) ?? []} saved={node.data.sources ?? []} busy={pendingWrites > 0 || working} visible={visible} backRef={sourcesBack}
          onInspect={inspectAddress} onSave={links => applySpaceChange({ kind: 'editSources', id: node.id, links }, true)} />
        : node.data.site || node.data.cinema ? <React.Suspense fallback={<p role="status">Opening browser…</p>}><SitePlain key={node.id} projectId={projectId.current} nodeId={node.id}
            savedUrl={node.data.cinema?.url ?? node.data.site?.url ?? node.data.site?.reference?.url ?? ''} busy={pendingWrites > (activeImport.current ? 1 : 0)}
            visible={visible} onEscape={leavePlainOnEscape} onWheelBack={leaveCardFromWheel} onInspect={inspectAddress}
            cinema={node.data.cinema && { journal: node.data.cinema, revision: revision.current,
              exporting: workflowStatus.get(node.id)?.state === 'running', exportPatch: () => void runWorkflow(node.id, true),
              linkId: links.find(link => link.target.nodeId === node.id && link.target.portId === 'url')?.id,
              edit: (lease, action) => editCinema(node.id, lease, action) }}
            onSaveUrl={node.data.site && (url => {
              const site = { ...node.data.site!, url };
              void commit({ kind: 'editSite', id: node.id, site }, () => {
                setNodes(current => current.map(card => card.id === node.id ? { ...card, data: { ...card.data, site } } : card));
              });
            })} /></React.Suspense>
        : node.data.scheme || node.data.editor
        ? <React.Suspense fallback={<p role="status">Loading {node.data.editor ? 'Pipeline' : kindLabel.scheme}…</p>}><SchemePlain key={node.id} projectId={projectId.current} canvasId={node.id} actions={schemeActions}
          diagramName="Schematic" agentPreview={agentPreview}
            editorId={node.data.editor ? node.id : undefined}
            templates={node.data.editor ? {
              save: (graph, inputs) => templates.save({ canvas: 'pipeline', projectId: projectId.current,
                baseRevision: revision.current, nodeId: node.id, graph, inputs }),
              commands: insert => templates.commands('pipeline', insert),
            } : undefined}
            onOpenComponent={node.data.editor ? openComponentSettings : undefined}
            onRunBatch={node.data.editor ? () => void runPipelineBatch(node.id) : undefined}
            document={node.data.scheme ?? node.data.editor?.canvas ?? legacyEditorCanvas}
            onImportFiles={position => importFiles(position, undefined, undefined, undefined, undefined, node.id)}
            onSaveCanvas={async () => {
              const result = await window.forge?.project.schemeExport({ projectId: projectId.current, nodeId: node.id, baseRevision: revision.current });
              if (result && !result.ok) return result.error.message;
            }}
            onExportPdf={node.data.scheme ? async document => {
              const request = { projectId: projectId.current, nodeId: node.id, baseRevision: revision.current };
              try {
                const { exportSchemePdf } = await import('./scheme-pdf');
                return await exportSchemePdf(request, document);
              } catch { return 'Could not export the Schematic PDF.'; }
            } : undefined}
            imageEditor={node.data.editor ? editorSources.get(node.id) ?? {} : undefined}
            busy={pendingWrites > 0 || working} inspectorBusy={working} matchHotkey={hotkeys.match} onMenuOpen={menuVisibility}
            snap={snap} toggleSnap={settings.canToggle ? () => { void settings.toggleSnap(); } : undefined}
            onSave={async (document, pastedFromSpace, templateId) => {
              let saved: SchemeDocument | undefined;
              const change: ProjectChange = node.data.editor ? { kind: 'editEditorCanvas', id: node.id, document, templateId }
                : { kind: 'editScheme', id: node.id, document, pastedFromSpace };
              await commit(change, async () => {
                const reply = await window.forge?.project.view({ renderEditorOutputs: false });
                const stored = reply?.ok && reply.value.space.nodes.find(item => item.id === node.id);
                const data = stored && projectCard(stored).data;
                saved = data ? data.scheme ?? data.editor?.canvas : undefined;
                if (!data || !saved) throw new Error('Could not refresh canvas');
                if (node.data.editor) pendingPipelineOutput.current = projectId.current;
                setNodes(current => current.map(card => card.id === node.id
                  ? { ...card, data: { ...card.data, scheme: data.scheme, editor: data.editor } } : card));
              });
              return saved;
            }} /></React.Suspense>
        : node.data.results
        ? <React.Suspense fallback={<p role="status">Loading Intelligent…</p>}><IntelligentPlain key={node.id}
            projectId={projectId.current} targetId={node.id} revision={revision.current}
            links={links} nodes={linkNodes} saved={node.data.results} onDirty={setPaneDirty}
            onSave={(resultId, datasetTargetId) => saveProviderResult('model', node.id, resultId, datasetTargetId)} /></React.Suspense>
        : node.data.kind === 'study' || node.data.kind === 'agent'
        ? <AiPlain key={node.id} projectId={projectId.current} id={node.id} kind={node.data.kind} active={visible}
            onAI={() => navigate('Settings', { settings: 'ai' })}
            onAgents={() => navigate('Agents', { agent: 'agent-bridge' })}
            onLogs={() => navigate('Logs', { logQuery: node.data.kind === 'study' ? 'component:research' : aiLogQuery })}
            onSpace={text => {
              const note = newSpaceNode('note', { x: node.position.x + 360, y: node.position.y });
              note.label = 'Model output';
              note.content = { kind: 'note', text };
              void applySpaceChange({ kind: 'add', node: note });
            }} />
        : node.data.research
        ? <React.Suspense fallback={<p role="status">Loading Research…</p>}><ResearchPlain key={node.id}
            projectId={projectId.current} targetId={node.id} document={node.data.research}
            revision={revision.current} busy={pendingWrites > 0} links={links} nodes={linkNodes} onDirty={setPaneDirty}
            onSaveTranscription={resultId => saveProviderResult('transcription', node.id, resultId)}
            onSave={(action, done) => {
              const id = node.id;
              commit({ kind: 'editResearch', id, action }, async () => {
                const result = await window.forge?.project.view();
                if (!result?.ok) throw new Error('Could not refresh Research');
                syncSpace(result.value, new Set([id]));
                done?.();
              });
            }} /></React.Suspense>
        : node.data.kind === 'git'
        ? <React.Suspense fallback={<p role="status">Loading Git…</p>}><GitPlain key={node.id} projectId={projectId.current} nodeId={node.id} onDirty={setPaneDirty} /></React.Suspense>
        : node.data.dataset
        ? <React.Suspense fallback={<p role="status">Loading Dataset…</p>}><DatasetPlain key={node.id} projectId={projectId.current} nodeId={node.id}
            workbook={datasetWorkbooks.get(node.id) ?? node.data.dataset} editableSheetCount={node.data.dataset.sheets.length}
            sheetSources={node.data.datasetSheetSources}
            busy={pendingWrites > 0} onDirty={setPaneDirty}
            onAttach={(cell, source) => importFiles({ x: 0, y: 0 }, source?.kind === 'files' ? source.token : undefined,
              undefined, source?.kind === 'image' ? source.token : undefined, cell)}
            onSave={(edit, done) => {
              const id = node.id;
              commit({ kind: 'editDataset', id, edit }, async () => {
                const result = await window.forge?.project.view();
                if (!result?.ok) throw new Error('Could not refresh Dataset');
                syncSpace(result.value, new Set([id]));
                done?.();
              });
            }} /></React.Suspense>
        : node.data.kind === 'pool'
          ? <PoolPlain projectId={projectId.current} nodeId={node.id} revision={revision.current} active={!workflowBusy} />
        : node.data.kind === 'directory'
          ? <DirectoryPlain key={node.id} projectId={projectId.current} nodeId={node.id} revision={revision.current}
            scope={node.data.directoryScope ?? rootDirectoryScope} busy={pendingWrites > 0} visible={visible}
            onSelectFolder={folder => {
              const id = node.id;
              return commit({ kind: 'setDirectoryFolder', id, folder }, () => {
                setNodes(current => current.map(card => card.id === id
                  ? { ...card, data: { ...card.data, directoryScope: { ...(card.data.directoryScope ?? rootDirectoryScope), folder } } } : card));
              });
            }}
            onSetExcluded={(folder, excluded) => {
              const id = node.id;
              return commit({ kind: 'setDirectoryExclusion', id, folder, excluded }, () => {
                setNodes(current => current.map(card => {
                  if (card.id !== id) return card;
                  const scope = card.data.directoryScope ?? rootDirectoryScope;
                  const excludedFolders = excluded ? [...scope.excludedFolders, folder] :
                    scope.excludedFolders.filter(path => directoryPathKey(path) !== directoryPathKey(folder));
                  return { ...card, data: { ...card.data, directoryScope: { ...scope, excludedFolders } } };
                }));
              });
            }} />
          : node.data.images
            ? <GalleryPlain key={node.id} projectId={projectId.current} nodeId={node.id} items={node.data.images}
              busy={pendingWrites > 0} visible={visible} onImport={() => importFiles({ x: 0, y: 0 }, undefined, node.id)}
              onChange={items => applySpaceChange({ kind: 'editGallery', id: node.id, items }, true)} />
            : node.data.kind === 'palette'
              ? <PalettePlain key={node.id} preference={node.data.paletteColors} result={palettes.get(node.id)}
                busy={pendingWrites > 0 || working}
                onColors={colors => applySpaceChange({ kind: 'setPaletteColors', id: node.id, colors }, true)} />
              : node.data.kind === 'linkInspection'
                ? <LinkInspectionPlain key={node.id} projectId={projectId.current} targetId={node.id}
                  result={inspections.get(node.id)} saved={node.data.linkReport} initial={linkDrafts.current.get(node.id)?.address} origin={linkDrafts.current.get(node.id)?.origin} busy={pendingWrites > 0 || working}
                  onSave={input => updateInspection(node.id, input)} />
              : node.data.kind === 'metadata'
                ? <MetadataPlain key={node.id} projectId={projectId.current} targetId={node.id} result={metadataResults.get(node.id)}
                  privateData={node.data.metadataPrivateData === true} dataBusy={pendingWrites > 0 || working}
                  onPrivateData={detailed => applySpaceChange({ kind: 'setMetadataData', id: node.id, detailed }, true)} />
              : node.data.kind === 'contentRedaction'
                ? <RedactionPlain key={node.id} projectId={projectId.current} targetId={node.id}
                  preserveAnimation={node.data.workflow?.config.preserveAnimation === true}
                  onPreserveAnimation={preserveAnimation => saveWorkflow(node.id, { ...node.data.workflow?.config, preserveAnimation })}
                  inputRevision={JSON.stringify([directoryEpoch, links.filter(link => link.target.nodeId === node.id && link.target.portId === 'files')
                    .map(link => [link.id, sourceVersions.get(link.source.nodeId)])])}
                  status={workflowStatus.get(node.id)} disabled={workflowBusy || pendingWrites > 0 || working}
                  onApprovalChanged={() => setRedactionChanges(current => new Map(current).set(node.id, (current.get(node.id) ?? 0) + 1))}
                  onRun={() => void runWorkflow(node.id)} />
              : node.data.kind === 'comparison'
                ? <ComparisonPlain key={node.id} projectId={projectId.current} targetId={node.id} shortcuts={visible} />
                : <p>{node.data.description}</p>
    );
  }

  const hasDesktop = Boolean(window.forge);
  const canvasShown = destination === 'Space' && !openedNode;
  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !realProject || !canvasShown || temporaryProject.current || pendingWrites) return;
    const id = projectId.current;
    const boxes = nodes.flatMap(node => node.measured?.width && node.measured.height && node.data.kind !== 'group' &&
      !node.data.provisional && !node.dragging ? [{ id: node.id, ...node.position, ...spaceNodeSize(node) }] : []);
    if (!boxes.length) return;
    const timer = window.setTimeout(() => {
      if (projectId.current === id) void api.recentMeasure({ projectId: id, boxes }).catch(() => {});
    }, 180);
    return () => window.clearTimeout(timer);
  }, [canvasShown, nodes, pendingWrites, realProject]);
  const projectLocked = working || templates.busy;
  const sourceVersions = useMemo(() => {
    const cards = new Map(nodes.map(node => [node.id, node.data]));
    const poolInputs = new Map<string, DataLink[]>();
    for (const link of links) {
      const id = link.target.nodeId;
      if (cards.get(id)?.kind !== 'pool' || link.target.portId !== 'assets') continue;
      const group = poolInputs.get(id) ?? [];
      group.push(link);
      poolInputs.set(id, group);
    }
    const sourceVersion = (id: string, source?: CardData) => source?.asset?.versionId ??
      source?.images?.map(item => item.versionId).join(',') ?? source?.editorOutput?.versionId ??
      source?.editorInput?.asset.versionId ??
      (source?.kind === 'contentRedaction' ? JSON.stringify([
        workflowStatus.get(id)?.state === 'running' ? undefined : workflowStatus.get(id)?.pulse, redactionChanges.get(id),
      ]) : undefined) ??
      (source?.kind === 'metadataCleaner' && workflowStatus.get(id)?.state !== 'running' ? workflowStatus.get(id)?.pulse : undefined) ??
      (source?.linkReport ? JSON.stringify(source.linkReport) : undefined) ??
      source?.workflow?.outputVersion ??
      fileFilterPorts[id]?.revision ??
      (source?.directoryScope ? JSON.stringify([source.directoryScope, directoryEpoch]) : '');
    const poolVersions = new Map<string, string>();
    function poolVersion(id: string) {
      const cached = poolVersions.get(id);
      if (cached !== undefined) return cached;
      const pending = [id];
      const visited = new Set<string>();
      const versions: string[] = [];
      for (const pool of pending) {
        if (visited.has(pool)) continue;
        visited.add(pool);
        for (const input of poolInputs.get(pool) ?? []) {
          const sourceId = input.source.nodeId;
          const source = cards.get(sourceId);
          versions.push(input.id + ':' + sourceId + ':' + sourceVersion(sourceId, source));
          if (source?.kind === 'pool') pending.push(sourceId);
        }
      }
      const key = versions.join('|');
      poolVersions.set(id, key);
      return key;
    }
    return new Map(nodes.map(node => [node.id, node.data.kind === 'pool' ? poolVersion(node.id) : sourceVersion(node.id, node.data)]));
  }, [nodes, links, directoryEpoch, workflowStatus, redactionChanges, fileFilterPorts]);
  const layoutInputs = useMemo(() => {
    const cards = new Map(nodes.map(node => [node.id, node.data]));
    const inputGroups = new Map<string, LayoutInput[]>();
    for (const link of links) {
      const id = link.target.nodeId;
      if (link.target.portId !== 'files' || cards.get(id)?.kind !== 'layout') continue;
      const source = cards.get(link.source.nodeId);
      const inputs = inputGroups.get(id) ?? [];
      inputs.push({ link, label: source?.title ?? 'File input', asset: source?.asset });
      inputGroups.set(id, inputs);
    }
    const byNode = new Map([...inputGroups].map(([id, inputs]) => [id, {
      inputs, revision: JSON.stringify(inputs.map(({ link }) => sourceVersions.get(link.source.nodeId))),
    }]));
    return { byNode, directoryEpoch };
  }, [nodes, links, sourceVersions, directoryEpoch]);
  const comparisonInputs = useMemo(() => {
    const cards = new Map(nodes.map(node => [node.id, node.data]));
    const inputs = new Map<string, { linkId: string; source: string; editorId?: string }[]>();
    for (const link of links) {
      const source = cards.get(link.source.nodeId);
      const target = link.target.nodeId;
      if (cards.get(target)?.kind !== 'comparison' || !source || link.target.portId !== 'sources' ||
        !comparisonSource(source.kind, source.asset?.format, link.source.portId)) continue;
      const group = inputs.get(target) ?? [];
      group.push({ linkId: link.id, source: sourceVersions.get(link.source.nodeId) ?? '',
        editorId: source.kind === 'simpleEditor' ? link.source.nodeId : undefined });
      inputs.set(target, group);
    }
    return inputs;
  }, [nodes, links, sourceVersions]);
  const paletteInputs = useMemo(() => {
    const cards = new Map(nodes.map(node => [node.id, node.data]));
    return links.flatMap(link => {
      const target = cards.get(link.target.nodeId);
      const source = cards.get(link.source.nodeId);
      if (target?.kind !== 'palette' || !source || link.target.portId !== 'images') return [];
      const asset = source.asset;
      const versions = sourceVersions.get(link.source.nodeId) ?? '';
      const video = asset && videoFormat(asset.format)
        ? { projectId: projectId.current, nodeId: link.source.nodeId, versionId: asset.versionId, asset }
        : undefined;
      return [{ id: link.target.nodeId, colors: target.paletteColors, source: link.id + ':' + versions, video }];
    });
  }, [nodes, links, sourceVersions]);
  useEffect(() => updateScopeVideoSources([
    ...scopeSources.values(), ...paletteInputs.flatMap(input => input.video ? [input.video] : []),
  ]), [scopeSources, paletteInputs]);
  const palettes = useLivePalettes(realProject ? projectId.current : '', paletteInputs, revision,
    destination !== 'Space' || projectLocked || pendingWrites > 0 || Boolean(closeIntent));
  const metadataInputs = useMemo(() => {
    const cards = new Map(nodes.map(node => [node.id, node.data]));
    return links.flatMap(link => {
      const source = cards.get(link.source.nodeId);
      if (cards.get(link.target.nodeId)?.kind !== 'metadata' || !source || link.target.portId !== 'files') return [];
      return [{ id: link.target.nodeId, directory: source.kind === 'directory',
        source: JSON.stringify([link.id, sourceVersions.get(link.source.nodeId)]) }];
    });
  }, [nodes, links, sourceVersions]);
  const datasetNeedsMetadata = openedNode?.data.kind === 'dataset' &&
    links.some(link => link.target.nodeId === openedNode.id && link.dataType === 'MetadataCollection');
  const metadataResults = useLiveMetadata(realProject ? projectId.current : '', metadataInputs, revision,
    (!canvasShown && openedNode?.data.kind !== 'metadata' && !datasetNeedsMetadata) || destination !== 'Space' ||
      projectLocked || pendingWrites > 0 || Boolean(closeIntent || projectDialog));
  const datasetWorkbooks = useLiveDatasetWorkbooks(destination === 'Space' && realProject ? projectId.current : '',
    links, palettes, metadataResults, sourceVersions, revision.current, projectLocked || pendingWrites > 0);
  const canReadNoteValues = realProject && canvasShown && !projectLocked && pendingWrites === 0;
  const liveLinks = useMemo(() => liveNoteLinks(links), [links]);
  const noteInputScope = useMemo(() => ({ projectId: projectId.current, revision: revision.current, enabled: canReadNoteValues, liveLinks }),
    [projectId.current, revision.current, canReadNoteValues, liveLinks]);
  const canEditGraph = realProject && canvasShown && !projectLocked && pendingWrites === 0 && !selection.some(node => node.data.provisional);
  const groupedSelection = selection.length > 1 && new Set(
    reconcileGroupMembers(storedSpaceGroups(), spaceGroupObjects()).flatMap(group => group.members));
  const groupable = groupedSelection && selection.every(node => node.data.kind !== 'group' && !groupedSelection.has(node.id));
  const cardSizing = useMemo(() => ({
    projectId: projectId.current,
    disabled: projectLocked || pendingWrites > 0 || savingToClose,
    visible: canvasShown,
    grid: snap ? spaceGrid : undefined,
    resize: (id: string, size: ProjectNodeSize) => {
      const stored = storedSpaceGroups();
      const groups = reconcileGroupMembers(stored, spaceGroupObjects(undefined, { id, size }));
      const owners = new Map(groups.flatMap(group => group.members.map(member => [member, group.id] as const)));
      return commit({ kind: 'resizeNode', id, size, groupMembership: changedGroupMembers(stored, groups) }, () =>
        setNodes(current => current.map(node => {
          if (node.data.kind === 'group') return node;
          const groupId = owners.get(node.id);
          return node.id === id || node.data.groupId !== groupId
            ? { ...node, data: { ...node.data, groupId, size: node.id === id ? size : node.data.size } } : node;
        })));
    },
  }), [canvasShown, commit, nodes, pendingWrites, projectId.current, projectLocked, savingToClose, setNodes, snap, spaceGrid]);
  const plainCanUseHistory = openedNode?.data.kind === 'gallery' || nodeCanvasOpened ||
    (openedNode?.data.kind === 'dataset' && dirtyPlains.size === 0);
  const canEditHistory = canEditGraph || (realProject && destination === 'Space' && plainCanUseHistory &&
    !projectLocked && pendingWrites === 0);
  const canUndo = canEditHistory && !noteDrafts.size && !checklistDrafts.size && historyActions.canUndo;
  const canRedo = canEditHistory && !noteDrafts.size && !checklistDrafts.size && historyActions.canRedo;
  const undo = () => applySpaceChange({ kind: 'undo' });
  const redo = () => applySpaceChange({ kind: 'redo' });
  const revert = () => {
    if (!realProject || projectLocked || pendingWrites) return;
    if (hasUnsavedEdits()) {
      setProjectMessage('');
      setProjectDialog('revert');
    } else revertProject();
  };
  const projectInfo = () => setProjectDialog('info');
  const fileSections: Command[] = [
    { label: 'Settings', icon: <SlidersHorizontal size={15} />, run: () => navigate('Settings') },
    { label: 'Logs', icon: <History size={15} />, run: () => navigate('Logs') },
    { label: 'Documentation', icon: <FileText size={15} />, run: () => navigate('Documentation') },
    { label: 'Agents', icon: <AgentsIcon />, disabled: !hasDesktop,
      help: 'Manage MCP access for Codex, Antigravity and Local, check model status and review agent activity.', run: () => navigate('Agents') },
    { label: 'Templates', icon: <Layers size={15} />, disabled: !hasDesktop, run: () => navigate('Templates') },
  ];

  function workspacePath(): PathPart[] {
    if (destination === 'Space') return openedNode ? [{ label: openedNode.data.title }] : [];
    if (destination === 'Welcome') return [];
    const root = { label: destination, choices: fileSections, help: 'Choose a File section' };
    const search = { label: 'Search results', run: () => setSectionQuery(''), help: 'Return to the current section.' };
    if (destination === 'Projects') return [root];
    if (destination === 'Settings') {
      const section = settingsSections.find(item => item.id === settingsSection)!;
      const settingsPath = {
        label: section.title, help: 'Choose a Settings section',
        choices: settingsSections.map(item => ({
          label: item.title, icon: <item.icon size={15} />, help: item.description,
          run: () => navigate('Settings', { settings: item.id }),
        })),
      };
      if (searching) return [root, settingsPath, search];
      return selectedComponent ? [root, settingsPath, {
        label: modelNames[selectedComponent], run: () => navigate('Settings', { settings: 'components' }),
      }] : [root, settingsPath];
    }
    if (destination === 'Agents') {
      return [root, {
        label: agentArticles.find(item => item.id === agentPage)?.title ?? 'Permissions',
        help: 'Choose an Agents section',
        choices: agentArticles.map(item => ({ label: item.title, help: item.summary,
          run: () => navigate('Agents', { agent: item.id }) })),
      }];
    }
    if (destination === 'Templates') {
      return [root, {
        label: templateNames[templateCanvas], help: 'Choose a template library',
        choices: (['space', 'pipeline'] as const).map(library => ({
          label: templateNames[library], run: () => navigate('Templates', { library }),
        })),
      }];
    }
    if (destination === 'Logs') {
      const filter = shortcutFilters.find(item => item.query === initialLogsQuery.trim().toLowerCase());
      const logPath: PathPart[] = [root, {
        label: filter?.label ?? (initialLogsQuery.trim() ? 'Search results' : 'All events'),
        help: 'Choose a log filter',
        choices: [
          { label: 'All events', run: () => navigate('Logs') },
          ...shortcutFilters.map(item => ({ label: item.label, help: item.help, run: () => navigate('Logs', { logQuery: item.query }) })),
        ],
      }];
      if (logDetail) logPath.push({ label: logDetail, run: goBack, help: 'Close event details.' });
      return logPath;
    }
    const { chapter, article, topic, chapters, topics } = documentationPath(documentationPage, documentationAnchor);
    const parts: PathPart[] = [root, {
      label: chapter.title, help: 'Choose a documentation chapter',
      choices: chapters.map(item => ({ label: item.title, help: item.summary,
        run: () => navigate('Documentation', { documentation: item.id }) })),
    }];
    if (searching) return [...parts, search];
    if (article) parts.push({
      label: article.title, help: 'Choose an article in ' + chapter.title,
      choices: chapter.articles.map(item => ({ label: item.title, help: item.summary,
        run: () => navigate('Documentation', { documentation: item.id }) })),
    });
    if (topic) parts.push({
      label: topic.title, help: 'Choose a section in this article',
      choices: topics.map(item => ({ label: item.title,
        run: () => navigate('Documentation', { documentation: documentationPage, documentationAnchor: item.id }) })),
    });
    return parts;
  }

  const fileMenu: CommandGroup[] = [
    { items: [{ label: 'New Project', shortcut: hotkeys.label('newProject'), icon: <FilePlus size={15} />, disabled: !hasDesktop || projectLocked, run: startProject }] },
    { heading: 'Open', items: [
      { label: 'Open Project…', shortcut: hotkeys.label('openProject'), icon: <FolderOpen size={15} />, disabled: !hasDesktop || projectLocked, run: () => void chooseProject('open') },
      { label: 'Open Recent', icon: <History size={15} />, disabled: projectLocked, children: recent.length
        ? recent.map(item => ({ label: item.title, key: item.id, run: () => void chooseProject({ recentId: item.id }) }))
        : [{ label: recentMessage || 'No recent projects', disabled: true }] },
      { label: 'Merge Project…', shortcut: hotkeys.label('mergeProject'), disabled: !realProject || projectLocked, run: () => void chooseProject('merge') },
      { label: 'Revert to Saved Project…', disabled: !realProject || projectLocked || pendingWrites > 0, run: revert },
    ] },
    { items: [
      { label: 'Close Project', shortcut: hotkeys.label('closeProject'), disabled: !realProject || projectLocked, run: () => closeTabs(projectId.current) },
      { label: 'Close All Projects', shortcut: hotkeys.label('closeAll'), disabled: !tabs.length || projectLocked, run: () => closeTabs() },
    ] },
    { heading: 'Save', items: [
      { label: 'Save Project', shortcut: hotkeys.label('saveProject'), icon: <Save size={15} />, disabled: !realProject || projectLocked, run: () => void requestSave(false) },
      { label: temporaryProject.current ? 'Save Project As…' : 'Save Version', shortcut: hotkeys.label('saveCopy'), icon: <SaveAll size={15} />, disabled: !realProject || projectLocked, run: () => void requestSave(true) },
      { label: 'Archive', icon: <Archive size={15} />, disabled: !realProject || projectLocked, run: () => void archiveProject() },
      { label: 'Restore Archive…', icon: <ArchiveRestore size={15} />, disabled: !hasDesktop || projectLocked || workflowBusy,
        run: () => void chooseProject('restoreArchive') },
      { label: 'Restore Documentation Revision…', icon: <ArchiveRestore size={15} />, disabled: !hasDesktop || projectLocked || workflowBusy,
        run: () => void chooseProject('restoreDocumentation') },
    ] },
    { items: fileSections },
    ...(!realProject && !nodes.length ? [{ items: [{ label: 'Load sample', run: showSample }] }] : []),
    { items: [{ label: 'Quit', icon: <Power size={15} />, disabled: !hasDesktop || projectLocked, run: () => windowCommand('quit') }] },
  ];
  const editMenu: CommandGroup[] = [
    { heading: 'History', items: [
      { label: 'Undo', shortcut: hotkeys.label('undo'), icon: <Undo2 size={15} />, disabled: !canUndo, run: undo },
      { label: 'Redo', shortcut: hotkeys.label('redo'), icon: <Redo2 size={15} />, disabled: !canRedo, run: redo },
      { label: 'Undo (Action)', shortcut: hotkeys.label('undoAction'), disabled: !canUndo, run: undo },
    ] },
    { heading: 'Edit', items: [
      { label: 'Cut', shortcut: hotkeys.label('cut'), icon: <Scissors size={15} />, disabled: !canEditGraph || !selection.length, run: () => void cutSelection() },
      { label: 'Copy', shortcut: hotkeys.label('copy'), icon: <Copy size={15} />, disabled: !canEditGraph || !selection.length, run: () => void copySelection() },
      { label: 'Paste', shortcut: hotkeys.label('paste'), icon: <ClipboardPaste size={15} />, disabled: !canEditGraph, run: () => void pasteSelection() },
      { label: 'Delete', shortcut: hotkeys.label('delete'), icon: <Trash2 size={15} />, disabled: !canEditGraph || !selection.length, run: () => deleteSelection() },
      { label: 'Group', disabled: !canEditGraph || !groupable, run: changeSelectionGroup },
      { label: 'Ungroup', disabled: !canEditGraph || !ungroupable, run: changeSelectionGroup },
    ] },
    { heading: 'Configure', items: [
      { label: 'Project Settings…', shortcut: hotkeys.label('projectSettings'), icon: <SlidersHorizontal size={15} />, run: () => navigate('Projects') },
      { label: 'Project Info…', icon: <Info size={15} />, disabled: !realProject, run: projectInfo },
    ] },
  ];
  const viewMenu: CommandGroup[] = [
    { items: [
      { label: 'Space', icon: <Box size={15} />, run: () => navigate('Space') },
      { label: 'Data Links…', icon: <Link2 size={15} />, disabled: !canvasShown || !realProject || projectLocked, run: () => {
        setLinkPanel(true);
      } },
      { label: 'Fit all', icon: <Maximize size={15} />, shortcut: fitShortcutLabel, disabled: !canvasShown, run: fitAll },
      { label: 'Reset view', icon: <Crosshair size={15} />, disabled: !canvasShown, run: () => changeView(setViewport({ x: 0, y: 0, zoom: 1 })) },
      { label: 'Zoom in', icon: <ZoomIn size={15} />, disabled: !canvasShown, run: () => changeView(zoomIn()) },
      { label: 'Zoom out', icon: <ZoomOut size={15} />, disabled: !canvasShown, run: () => changeView(zoomOut()) },
      { label: 'Snap to grid', icon: <Grid2X2 size={15} />, checked: snap, disabled: !settings.canToggle, run: () => void settings.toggleSnap() },
    ] },
    { heading: 'Window', items: [
      { label: 'Minimize', icon: <Minus size={15} />, disabled: !hasDesktop, run: () => windowCommand('minimize') },
      { label: 'Maximize / Restore', icon: <Square size={15} />, disabled: !hasDesktop, run: () => windowCommand('maximize') },
      { label: 'Full screen', icon: <Scan size={15} />, shortcut: hotkeys.label('fullscreen'), disabled: !hasDesktop, run: () => windowCommand('fullscreen') },
      { label: 'Close window', icon: <X size={15} />, shortcut: 'Alt+F4', disabled: !hasDesktop, run: () => windowCommand('close') },
    ] },
  ];
  const addableKinds = (Object.keys(plainTypes) as Exclude<AddKind, 'note'>[]).filter(kind => kind !== 'research' && !hiddenSpaceKinds.has(kind));
  const activeCanvas = destination !== 'Space' || !realProject ? undefined : (canvasShown || openedNode?.data.kind === 'agent') ? 'space'
    : openedNode?.id;
  async function agentSurface(view: ProjectView): Promise<AgentSurface> {
    if (!activeCanvas) throw new Error('Open a canvas first.');
    const kind = activeCanvas === 'space' ? 'space' : openedNode?.data.editor ? 'pipeline' : openedNode?.data.kind === 'layout' ? 'framework'
      : openedNode?.data.scheme ? 'schematic' : 'node';
    const document = canvasShown ? undefined : openedNode?.data.scheme ?? openedNode?.data.editor?.canvas;
    const canvas = window.document.querySelector<HTMLElement>('.canvas:not([hidden])');
    const selected = canvasShown ? selection.map(node => node.id)
      : [...(canvas?.querySelectorAll<HTMLElement>('.react-flow__node.selected') ?? [])].map(item => item.dataset.id!);
    const cards = new Map(visibleNodes.map(node => [node.id, { kind: node.data.kind, ...spaceNodeSize(node),
      format: node.data.asset?.format ?? node.data.editorInput?.asset.format }]));
    const origin = canvasShown && canvas ? screenToFlowPosition({ x: canvas.getBoundingClientRect().left + 80,
      y: canvas.getBoundingClientRect().top + 80 }) : { x: 0, y: 0 };
    const kinds = kind === 'pipeline' ? ['note', 'shapeMask', ...(await import('../../packages/scheme-editor/editor')).pipelineKinds]
      : ['note', ...addableKinds];
    return { id: activeCanvas, kind, document, view: { ...view, space: visibleSpace(view.space) }, cards, selected, origin, kinds, scopeSources, audioSources: audioScopeSources,
      create: (name, position) => newSpaceNode(name as AddKind, position) };
  }
  function previewSpaceNode(kind: AddKind) {
    const node = projectCard(newSpaceNode(kind, { x: 0, y: 0 }));
    return <Card id={node.id} data={node.data} selected={false} positionAbsoluteX={0} positionAbsoluteY={0} />;
  }
  const objectCommands = (screen?: ProjectPosition) => addableKinds.map(kind => ({
      key: kind,
      label: kindLabel[kind],
      help: nodeSummaries.get(kind),
      icon: React.createElement(kindIcon[kind], { size: 15 }),
      disabled: projectLocked || pendingWrites > 0,
      dragPreview: () => previewSpaceNode(kind),
      run: (point?: ProjectPosition, impulse?: ProjectPosition) => addObject(kind, point ?? screen, { dropped: !!point, impulse }),
    }));
  const portNodes = useMemo(() => new Map(linkNodes.map(node => [node.id, node])), [linkNodes]);
  const compatiblePorts = useMemo(() => linkCompatibility(portNodes, wireLinks), [portNodes, wireLinks]);
  const visibleEdges = useMemo(() => {
    if (!fileFilterIds) return edges;
    const filters = new Set(fileFilterIds.split(','));
    return edges.filter(edge => !filters.has(edge.source) ||
      fileFilterPorts[edge.source]?.outputs.some(port => port.id === edge.sourceHandle));
  }, [edges, fileFilterIds, fileFilterPorts]);
  function addJunction(menu: Extract<SpaceMenu, { mode: 'compatible' }>, dataType: DataType) {
    const node: ProjectNode = {
      id: crypto.randomUUID(), label: 'Junction', size: { width: 36, height: 24 },
      position: screenToFlowPosition(menu.screen, { snapToGrid: snap }),
      content: { kind: 'portal', typeId: junctionType, schemaVersion: 1, plainId: crypto.randomUUID(), payload: JSON.stringify(dataType) },
    };
    const [source, target] = menu.direction === 'source'
      ? [menu.port, { nodeId: node.id, portId: 'in' }]
      : [{ nodeId: node.id, portId: 'out' }, menu.port];
    void applySpaceChange({ kind: 'addConnected', node, source, target, id: crypto.randomUUID() }, new Set([node.id]));
  }
  function compatibleObjects(menu: Extract<SpaceMenu, { mode: 'compatible' }>): Command[] {
    const existing = portNodes.get(menu.port.nodeId);
    if (!existing) return [];
    const existingPorts = dataPorts(existing.kind, existing.format, existing.routedType, existing.fileFilterOutputs);
    const port = existingPorts[menu.direction === 'source' ? 'outputs' : 'inputs'].find(port => port.id === menu.port.portId);
    const types = port?.types ?? [];
    const junctions: Command[] = types.map(type => ({
      label: 'Junction' + (types.length > 1 ? ' · ' + type.replace(/([a-z])([A-Z])/g, '$1 $2') : ''),
      help: nodeSummaries.get('junction'),
      icon: <Waypoints size={15} />, disabled: !canEditGraph, run: () => addJunction(menu, type),
    }));
    const kinds: AddKind[] = ['note', ...addableKinds];
    return junctions.concat(kinds.flatMap(kind => {
      const candidate: { kind: CardKind } = { kind: kind === 'note' ? 'notes' : kind };
      const ports = dataPorts(candidate.kind);
      const matches = menu.direction === 'source' ? ports.inputs.filter(port => compatiblePorts(existing, menu.port.portId, candidate, port.id, menu.port.nodeId))
        : ports.outputs.filter(port => compatiblePorts(candidate, port.id, existing, menu.port.portId, undefined, existing.id));
      return matches.map(port => ({ label: kindLabel[candidate.kind] + ' · ' + (port.label ?? port.id),
        help: port.description ?? nodeSummaries.get(candidate.kind),
        icon: React.createElement(kindIcon[candidate.kind], { size: 15 }), disabled: !canEditGraph,
        run: () => addObject(kind, menu.screen, { connection: { port: menu.port, direction: menu.direction, otherPort: port.id } }),
      }));
    }));
  }
  const colorIds = spaceMenu?.mode === 'color' || spaceMenu?.mode === 'selection' ? new Set(spaceMenu.selectionIds) : undefined;
  const colorTargets = colorIds ? nodes.filter(node => colorIds.has(node.id) && !node.data.provisional) : [];
  function setSpaceColor(color: SpaceColor | null) {
    if (colorTargets.some(node => node.data.color !== (color ?? undefined))) {
      const ids = colorTargets.map(node => node.id);
      void applySpaceChange({ kind: 'setSpaceColors', ids, color }, colorIds);
    }
  }
  const groupTarget = colorTargets.length === 1 && colorTargets[0].data.kind === 'group' ? colorTargets[0] : undefined;
  const clipboardAsset = colorTargets.length === 1 ? colorTargets[0].data.asset : undefined;
  const copyImage = clipboardAsset?.format && imageFormat(clipboardAsset.format) && projectId.current
    ? { projectId: projectId.current, nodeId: colorTargets[0].id, versionId: clipboardAsset.versionId } : undefined;
  const popupCommands = spaceMenu?.mode === 'color' ? (colorTargets.length ? spaceColors.map(color => ({
    label: color[0].toUpperCase() + color.slice(1),
    icon: <span className="space-color-swatch" data-space-color={color} />,
    checked: colorTargets.every(node => node.data.color === color),
    disabled: !canEditGraph,
    run: () => setSpaceColor(color),
  })) : []) : spaceMenu?.mode === 'link' ? [
    { label: 'Remove link', icon: <Trash2 size={15} />, shortcut: 'Ctrl+Click', disabled: !canEditGraph,
      run: () => removeLink(spaceMenu.linkId) },
  ] : spaceMenu?.mode === 'selection' ? [
    ...(colorTargets.length ? [
      { label: 'Color', icon: <Palette size={15} />, disabled: !canEditGraph,
        run: () => setSpaceMenu({ mode: 'color', screen: spaceMenu.screen, selectionIds: colorTargets.map(node => node.id) }) },
      ...(colorTargets.some(node => node.data.color) ? [{ label: 'Reset color', icon: <RotateCcw size={15} />, disabled: !canEditGraph,
        run: () => setSpaceColor(null) }] : []),
    ] : []),
    ...(selection.length === 1 && selected?.data.kind === 'documents' ? [{ label: 'Create revision', icon: <Play size={15} />,
      disabled: !canEditGraph || workflowBusy, run: () => void runWorkflow(selected.id) }] : []),
    ...(groupable ? [{ label: 'Group selection', icon: <Square size={15} />, disabled: !canEditGraph, run: changeSelectionGroup }] : []),
    ...(groupTarget ? [{ label: 'Save as template', icon: <Layers size={15} />, disabled: !canEditGraph,
      run: () => void saveSpaceTemplate(groupTarget.id) }] : []),
    ...(ungroupable ? [
      { label: 'Rename group', icon: <FileText size={15} />, disabled: !canEditGraph, run: () => editGroupName(selectedGroup) },
      { label: 'Ungroup', icon: <Square size={15} />, disabled: !canEditGraph, run: changeSelectionGroup },
    ] : []),
    ...(colorTargets.some(node => node.data.missingAssets?.length) ? [{
      label: 'Locate missing files…', icon: <FolderOpen size={15} />, disabled: !canEditGraph, run: () => void locateMissingFiles(),
    }, {
      label: 'Locate missing folder…', icon: <FolderOpen size={15} />, disabled: !canEditGraph, run: () => void locateMissingFiles(true),
    }] : []),
    ...(copyImage && !colorTargets[0].data.missingAssets?.length ? [{ label: 'Copy image', icon: <Images size={15} />, run: () => {
      void window.forge?.project.copyAssetImage(copyImage).then(reply =>
        notify('Copy image', reply.ok ? 'success' : 'failed', reply.ok ? undefined : reply.error.message))
        .catch(() => notify('Copy image', 'failed', 'Forge could not copy the image.'));
    } }] : []),
    { label: copyImage ? 'Copy node' : 'Copy', icon: <Copy size={15} />, shortcut: hotkeys.label('copy'), disabled: !canEditGraph,
      run: () => void copySelection(spaceMenu.selectionIds) },
    { label: 'Cut', icon: <Scissors size={15} />, shortcut: hotkeys.label('cut'), disabled: !canEditGraph,
      run: () => void cutSelection(spaceMenu.selectionIds) },
    { label: 'Delete', icon: <Trash2 size={15} />, shortcut: hotkeys.label('delete'), disabled: !canEditGraph,
      run: () => deleteSelection(spaceMenu.selectionIds) },
  ] : spaceMenu?.mode === 'compatible' ? compatibleObjects(spaceMenu) : spaceMenu ? [
    { label: 'Note', icon: <Plus size={15} />, disabled: projectLocked || pendingWrites > 0,
      dragPreview: () => previewSpaceNode('note'),
      run: (point?: ProjectPosition, impulse?: ProjectPosition) => addObject('note', point ?? spaceMenu.screen, { dropped: !!point, impulse }) },
    ...(spaceMenu.mode === 'context' ? [
      { label: 'Group', icon: <Square size={15} />, disabled: !canEditGraph, run: () => {
        dismissInlineEditor();
        setArrowDrawing(undefined);
        setDrawingGroup(true);
      } },
      { label: 'New node', icon: <Box size={15} />, shortcut: hotkeys.label('addObject'), disabled: !realProject || projectLocked || pendingWrites > 0,
        run: () => showSpaceMenu('objects', spaceMenu.screen) },
      { label: 'Import files', icon: <ArrowDownToLine size={15} />, disabled: !realProject || projectLocked || pendingWrites > 0,
        run: () => importFiles(spaceMenu.screen) },
      { label: 'Straight arrow', icon: <ArrowUpRight size={15} />, disabled: !canEditGraph,
        run: () => startArrow('straight', spaceMenu.screen) },
      { label: 'Bézier arrow', icon: <Spline size={15} />, disabled: !canEditGraph,
        run: () => startArrow('bezier', spaceMenu.screen) },
      { label: 'Paste', icon: <ClipboardPaste size={15} />, shortcut: hotkeys.label('paste'), disabled: !canEditGraph,
        run: () => void pasteSelection(spaceMenu.screen) },
    ] : realProject ? objectCommands(spaceMenu.screen) : []),
  ] : [];

  const spacePanAvailable = canvasShown && !projectDialog && !closeIntent && !spaceMenu && !linkPanel &&
    !openMenuCount && !arrowDrawing && !drawingGroup && !webSearchLocation;
  const spaceKey = useCanvasSpaceKey(canvasElement, spacePanAvailable, fitAll);
  const spacePanning = spaceKey.panning;

  return <DesktopPreferencesContext.Provider value={desktopPreferences}><MediaPlayback key={projectId.current}><div className="app" onKeyDownCapture={event => {
    if (!event.defaultPrevented && event.key === 'Enter' && !projectDialog && !closeIntent && !opened &&
      event.target instanceof HTMLElement && event.target.matches('.react-flow__node')) {
      const node = nodes.find(item => item.id === (event.target as HTMLElement).dataset.id);
      if (node && !node.data.arrow) {
        event.preventDefault();
        event.stopPropagation();
        openCard(node, event.target);
        return;
      }
    }
    if (event.defaultPrevented || event.target instanceof Element &&
      event.target.closest('input, textarea, select, [contenteditable="true"], .inline-note-draft, .inline-checklist, .card-resize')) return;
    if (!realProject || opened || destination !== 'Space' || !selection.length ||
      !(event.target instanceof HTMLElement) ||
      (event.target !== canvasElement.current && !event.target.closest('.react-flow__node, .react-flow__nodesselection-rect'))) return;
    const directions: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    const direction = hotkeys.match(event) ? undefined : directions[event.key];
    if (!direction) return;
    event.preventDefault();
    event.stopPropagation();
    if (pendingWrites > 0 || selection.some(node => node.data.provisional)) return;
    const step = snap ? spaceGrid : 1;
    const placements = nodesInSelection(new Set(selection.map(node => node.id))).map(node => ({
      id: node.id, position: { x: node.position.x + step * direction[0], y: node.position.y + step * direction[1] },
    }));
    const positions = new Map(placements.map(node => [node.id, node.position]));
    commit({ kind: 'moveSelection', placements }, () => setNodes(current => current.map(node => {
      const position = positions.get(node.id);
      return position ? { ...node, position } : node;
    })));
  }} onKeyDown={event => {
    if (event.defaultPrevented || projectDialog || closeIntent || webSearchLocation) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('.python-editor')) return;
    const editing = target?.closest('input, textarea, select, [contenteditable="true"]');
    if (event.key === 'Escape') {
      if (openedNode) return;
      if (spaceMenu) closeSpaceMenu(true);
      else if (arrowDrawing) setArrowDrawing(undefined);
      else if (drawingGroup) setDrawingGroup(false);
      else if (linkPanel) setLinkPanel(false);
      return;
    }
    const action = hotkeys.match(event);
    if (!action || event.repeat || spaceMenu || drawingGroup || openMenuCount > 0) return;
    if (action === 'addObject') {
      if (canvasShown && !projectLocked && target && canvasElement.current?.contains(target) &&
        !target.closest('button, input, textarea, select, [contenteditable="true"], .space-minimap, .inline-checklist, [role="menu"]')) {
        event.preventDefault();
        showSpaceMenu('objects');
      }
      return;
    }
    const checklistHistory = target?.matches('.checklist-preview .checklist-checkbox') && (action === 'undo' || action === 'redo');
    if (editing && !checklistHistory && !((action === 'saveProject' || action === 'saveCopy') && (event.ctrlKey || event.metaKey))) return;
    const run = {
      webSearch: canEditGraph ? openWebSearch : undefined,
      newProject: hasDesktop && !projectLocked ? startProject : undefined,
      openProject: hasDesktop && !projectLocked ? () => void chooseProject('open') : undefined,
      mergeProject: realProject && !projectLocked ? () => void chooseProject('merge') : undefined,
      saveProject: realProject && !projectLocked ? () => void requestSave(false) : undefined,
      saveCopy: realProject && !projectLocked ? () => void requestSave(true) : undefined,
      closeProject: realProject && !projectLocked ? () => closeTabs(projectId.current) : undefined,
      closeAll: tabs.length && !projectLocked ? () => closeTabs() : undefined,
      projectSettings: realProject ? () => navigate('Projects') : undefined,
      fullscreen: hasDesktop ? () => windowCommand('fullscreen') : undefined,
      undo: canUndo ? undo : undefined,
      redo: canRedo ? redo : undefined,
      undoAction: canUndo ? undo : undefined,
      copy: canEditGraph && selection.length ? () => void copySelection() : undefined,
      cut: canEditGraph && selection.length ? () => void cutSelection() : undefined,
      paste: canEditGraph ? () => void pasteSelection() : undefined,
      delete: canEditGraph && selection.length ? deleteSelection : undefined,
    }[action];
    if (run) {
      event.preventDefault();
      run();
    }
  }}>
    <ProjectChrome title={projectTitle} path={workspacePath()}
      onProjectPath={destination === 'Space' ? goBack : returnToProject} version={appVersion || appChannel} sample={!realProject && nodes.length > 0}
      tabs={tabs} active={projectId.current} locked={projectLocked || !hasDesktop}
      canUndo={canUndo} canRedo={canRedo} onUndo={undo} onRedo={redo}
      shortcuts={{ newProject: hotkeys.label('newProject'), undo: hotkeys.label('undo'), redo: hotkeys.label('redo') }}
      onSelect={id => { if (id === projectId.current) navigate('Space'); else void chooseProject({ tabId: id }); }}
      onClose={closeTabs} onNew={startProject} onMenuOpen={menuVisibility}
      menus={[{ label: 'File', groups: fileMenu }, { label: 'Edit', groups: editMenu }, { label: 'View', groups: viewMenu }]}
      actions={destination !== 'Space'
        ? destination !== 'Welcome' && <button onClick={goBack}><ArrowLeft size={15} aria-hidden /> Back</button>
        : nodeCanvasOpened
        ? <div className="scheme-chrome" ref={setSchemeActions} />
        : openedNode
        ? null
        : <>{navigationHistory.length > 0 && <button onClick={goBack}><ArrowLeft size={15} aria-hidden /> Back</button>}
          <button disabled={projectLocked} onClick={() => addObject('note')}><Plus size={15} aria-hidden /> Note</button>
          {realProject && <><button type="button" aria-haspopup="menu" aria-expanded={spaceMenu?.mode === 'objects'} disabled={!canEditGraph} onClick={event => {
              const anchor = event.currentTarget.getBoundingClientRect();
              showSpaceMenu('objects', { x: anchor.left, y: anchor.bottom });
            }}>New node</button>
            {nodes.some(node => node.data.missingAssets?.length) && <button disabled={!canEditGraph} onClick={() => void locateMissingFiles()}>
              <FolderOpen size={15} /> Locate missing files…
            </button>}
            <button disabled={projectLocked || pendingWrites > 0} onClick={() => importFiles({ x: 260, y: 230 })}>
              <ArrowDownToLine size={15} aria-hidden /> Import files
            </button></>}</>} />
    {webSearchLocation && <WebSearch publicAddress={publicAddress} onClose={() => setWebSearchLocation(undefined)}
      onChoose={url => {
        setWebSearchLocation(undefined);
        if (canEditGraph) void openAddress(url, webSearchLocation, true);
      }} />}
    {closeIntent && projectDialog !== 'save-draft' && <ProjectDialog title="Unsaved changes" onClose={() => { if (!savingToClose) { setCloseIntent(undefined); setProjectMessage(''); } }}>
      <p>{otherDraftToClose(closeIntent) ? 'Review each unsaved project before closing, or discard all unsaved projects.'
        : 'Save your changes before closing, or discard them.'}</p>
      {projectMessage && <p role="alert">{projectMessage}</p>}
      <div className="dialog-actions unsaved-changes-actions">
        <button autoFocus disabled={savingToClose} onClick={() => { setCloseIntent(undefined); setProjectMessage(''); }}>Cancel</button>
        <button disabled={savingToClose || pendingWrites > 0} onClick={() => { void completeClose(false); }}>
          Close without saving
        </button>
        <button className="primary" disabled={savingToClose || pendingWrites > 0 || !realProject}
          onClick={() => { void completeClose(true); }}>Save and close</button>
      </div>
    </ProjectDialog>}
    {projectDialog === 'save-draft' && <ProjectDialog title="Save Project As" onClose={() => {
      if (!savingDraft) { setProjectDialog(undefined); setProjectMessage(''); }
    }}>
      <form onSubmit={event => { event.preventDefault(); void publishDraft(); }}>
        <label>Project name<input autoFocus value={saveDraftTitle} maxLength={240} disabled={savingDraft}
          onChange={event => setSaveDraftTitle(event.currentTarget.value)} /></label>
        {projectMessage && <p role="alert">{projectMessage}</p>}
        <div className="dialog-actions">
          <button type="button" disabled={savingDraft} onClick={() => { setProjectDialog(undefined); setProjectMessage(''); }}>Cancel</button>
          <button className="primary" disabled={savingDraft || !saveDraftTitle.trim()}>Choose folder…</button>
        </div>
      </form>
    </ProjectDialog>}
    {projectDialog === 'revert' && <ProjectDialog title="Revert to Saved Project?" onClose={() => { if (!working) setProjectDialog(undefined); }}>
      <p>Discard the open editor drafts and reload the last saved project.</p>
      {projectMessage && <p role="alert">{projectMessage}</p>}
      <div className="dialog-actions">
        <button autoFocus disabled={working} onClick={() => setProjectDialog(undefined)}>Cancel</button>
        <button className="primary" disabled={working} onClick={revertProject}>Revert project</button>
      </div>
    </ProjectDialog>}
    {projectDialog === 'info' && <ProjectDialog title="Project Info" onClose={() => setProjectDialog(undefined)}>
      <dl><dt>Project</dt><dd>{projectTitle}</dd><dt>Revision</dt><dd>{revision.current}</dd>
        <dt>Objects</dt><dd>{visibleNodes.length}</dd><dt>Data Links</dt><dd>{edges.length}</dd></dl>
      <div className="dialog-actions"><button autoFocus onClick={() => setProjectDialog(undefined)}>Close</button></div>
    </ProjectDialog>}
    <div className="app-body">
      <AgentBridge preview={agentPreview} setPreview={setAgentPreview} context={{ projectId: projectId.current, canvasId: activeCanvas, revision: revision.current,
        busy: Boolean(projectLocked || pendingWrites || workflowBusy || projectDialog || closeIntent || hasUnsavedEdits() || activeImport.current),
        tabs, openBackground, surface: agentSurface, setBusy: setWorkflowBusy, adopt: adoptProject, status: workflowStatus,
        batch: runPipelineBatch, refreshSettings: settings.refresh, refreshTemplates: templates.refresh, fit: fitAll, save: saveProject, saveTemplate: saveSpaceTemplate, clear: () => {
          const closing = projectId.current;
          clearProject();
          setDestination('Projects');
          setTabs(current => current.filter(tab => tab.id !== closing));
        },
        action: (change, requestId) => {
          const apply = (edit: ProjectChange, selected?: Set<string>) => applySpaceChange(edit, selected, undefined, requestId);
          if (change.kind === 'moveSelection') {
            const positions = new Map(change.placements.map(item => [item.id, item.position]));
            const stored = storedSpaceGroups();
            const groups = reconcileGroupMembers(stored.map(group => {
              const position = positions.get(group.id);
              if (!position || !group.frame) return group;
              const dx = position.x - group.frame.position.x;
              const dy = position.y - group.frame.position.y;
              for (const member of group.members) {
                const node = nodes.find(item => item.id === member);
                if (node && !positions.has(member)) positions.set(member, { x: node.position.x + dx, y: node.position.y + dy });
              }
              return { ...group, frame: { ...group.frame, position } };
            }), spaceGroupObjects(positions));
            return apply({ kind: 'moveSelection', placements: [...positions].map(([id, position]) => ({ id, position })),
              groupMembership: changedGroupMembers(stored, groups) });
          }
          if (change.kind === 'resizeGroup') {
            const stored = storedSpaceGroups();
            const groups = reconcileGroupMembers(stored.map(group => group.id === change.id ? { ...group, frame: change.frame } : group),
              spaceGroupObjects());
            const group = groups.find(item => item.id === change.id);
            if (!group) throw new Error('Choose a group.');
            return apply({ ...change, members: group.members, groupMembership: changedGroupMembers(stored, groups) });
          }
          if (change.kind === 'deleteSelection') return deleteNodes(change.ids, requestId);
          if (change.kind === 'groupSelection') {
            const selected = visibleNodes.filter(node => change.ids.includes(node.id));
            if (selected.length !== change.ids.length || !selected.length) throw new Error('Select existing nodes.');
            const frame = enclosingGroupFrame(selected, snap ? spaceGrid : undefined);
            const id = crypto.randomUUID();
            const stored = storedSpaceGroups();
            const groups = reconcileGroupMembers([...stored, { id, frame, members: [] }], spaceGroupObjects());
            return apply({ kind: 'groupSelection', id, frame, ids: groups.at(-1)!.members,
              groupMembership: changedGroupMembers(stored, groups) }, new Set([id]));
          }
          return apply(change);
        },
        open: id => {
          if (id === 'space') { resetPlains(); requestAnimationFrame(fitAll); return; }
          const node = visibleNodes.find(item => item.id === id);
          if (!node || ['group', 'arrow', 'indicator', 'junction', 'notes', 'checklist'].includes(node.data.kind) ||
              aiOperator(node.data.kind) || node.data.kind === 'projectSetup' || isFileFilterKind(node.data.kind) || workflowCardOnly(node.data.kind)) throw new Error('Choose a node with an openable workspace.');
          openCard(node);
        },
        sync: (view, selected) => {
          revision.current = view.revision;
          syncSpace(view, selected);
          notify('Agent graph', 'success', 'Saved in one revision.');
        } }} />
      <aside className="operation-notices" aria-label="Notifications">
        {notices.map(notice => <OperationNotice key={notice.id} notice={notice} expire={removeNotice} />)}
      </aside>
      {importProgress && <section className="import-task" aria-label="Import progress">
        {importProgress.phase === 'copying' ? <>
          <span>File {importProgress.fileIndex} of {importProgress.totalFiles}</span>
          <progress aria-label="Current file copy" max={importProgress.fileBytes || undefined}
            value={importProgress.fileBytes ? Math.min(importProgress.bytes, importProgress.fileBytes) : undefined} />
          <button disabled={cancelingImport} onClick={() => { void cancelImport(); }}>
            {cancelingImport ? 'Canceling…' : 'Cancel import'}
          </button>
        </> : <span>Finishing import</span>}
      </section>}

    {destination === 'Welcome' && <Welcome name={window.forge?.build.user ?? ''} recent={recent} drafts={recoverableDrafts}
      busy={projectLocked} onNew={startProject} onOpen={() => void chooseProject('open')}
      onRecent={(id, background) => openProjectCard(id, false, background)}
      onDraft={(id, background) => openProjectCard(id, true, background)}
      onRecentMenu={showRecentMenu} message={recentMessage || projectMessage} />}
    {recentMenu && (destination === 'Welcome' || destination === 'Projects') && recent.some(item => item.id === recentMenu.id) &&
      <div className="recent-project-menu-layer"><SpaceCommandMenu title="Project actions" screen={recentMenu.screen}
        commands={[
          { label: 'Remove from recent projects', icon: <X size={15} />, run: () => void removeRecentProject(recentMenu.id, 'forget') },
          { label: 'Delete permanently', icon: <Trash2 size={15} />, run: () => void removeRecentProject(recentMenu.id, 'delete') },
        ]} onClose={closeRecentMenu} onSelect={command => { closeRecentMenu(true); command.run?.(); }} /></div>}
    {(destination === 'Space' || opened) && <>
      <ComparisonSources.Provider value={comparisonInputs}>
      <main className="workspace" hidden={destination !== 'Space'}>
        <div ref={canvasElement} className="canvas space-canvas" tabIndex={0} hidden={!!openedNode && !(agentPreview?.plan.canvasId === 'space' && openedNode.data.kind === 'agent')} aria-label="Space canvas"
          data-space-pan={spacePanning || undefined}
          data-extend-selection={extendSelection || undefined}
          data-group-selected={selection.some(node => node.data.kind === 'group') || undefined}
          data-drawing-arrow={!!arrowDrawing || undefined}
          onKeyUp={event => {
            if (event.key === 'Shift' && !event.shiftKey && arrowDrawing?.kind === 'bezier' &&
              completeArrow(arrowDrawing.points, arrowDrawing.kind)) saveSpaceArrow(arrowDrawing);
          }}
          onPointerDownCapture={startMarquee} onPointerUpCapture={endMarquee} onPointerCancelCapture={endMarquee}
          onDoubleClickCapture={event => {
            if (event.button !== 0 || !spacePanAvailable || spacePanning || !canEditGraph ||
              !(event.target instanceof Element) || !event.target.matches('.react-flow__pane')) return;
            showSpaceMenu('objects', { x: event.clientX, y: event.clientY });
          }}
          onWheelCapture={spaceKey.cancelTaps}
          onPointerMove={event => {
            const point = { x: event.clientX, y: event.clientY };
            spacePointer.current = point;
            if (arrowDrawing) setArrowDrawing({ ...arrowDrawing, pointer: screenToFlowPosition(point, { snapToGrid: snap }) });
          }}
          onContextMenuCapture={event => {
            if (!(event.target instanceof Element) || !event.target.classList.contains('react-flow__pane')) return;
            event.preventDefault();
            setArrowDrawing(undefined);
            showSpaceMenu('context', { x: event.clientX, y: event.clientY });
          }}
          onPointerLeave={() => { spacePointer.current = undefined; }}
          data-forge-file-drop={realProject && !openedNode ? '' : undefined}>
          <CardResizeContext.Provider value={cardSizing}>
          <GroupEditingContext.Provider value={{ editing: editingGroup, finishName: finishGroupName,
            resize: (id, frame) => {
              const stored = storedSpaceGroups();
              const groups = reconcileGroupMembers(stored.map(group => group.id === id ? { ...group, frame } : group), spaceGroupObjects());
              const members = groups.find(group => group.id === id)?.members ?? [];
              return applySpaceChange({ kind: 'resizeGroup', id, frame, members,
                groupMembership: changedGroupMembers(stored, groups).filter(group => group.id !== id) }, new Set([id]));
            } }}>
          <PalettePreviewContext.Provider value={palettes}>
          <MetadataPreviewContext.Provider value={metadataResults}>
          <FileFilterPortsContext.Provider value={fileFilterPorts}>
          <EditorImagesContext.Provider value={editorSources}>
          <LayoutPreviewInputs.Provider value={layoutInputs}>
          <ScopeSourceContext.Provider value={scopeSources}>
          <AudioScopeSourceContext.Provider value={audioScopeSources}>
          <WebSourcesContext.Provider value={webCollections}>
          <CalendarTasksContext.Provider value={calendarTasks}>
          <WorkflowActionsContext.Provider value={{ status: workflowStatus, signalSchedules, busy: workflowBusy,
            signalLocked: projectLocked || savingToClose, linkedExportPaths, calendarSchedules, converterInputs, revision: revision.current,
            save: saveWorkflow, run: (id, afterWrites) => void runWorkflow(id, afterWrites) }}>
          <LiveDatasets.Provider value={datasetWorkbooks}>
          <NoteInputContext.Provider value={noteInputScope}>
          <SpaceArrowEdit.Provider value={(id, drawing) => {
            const { position, size, arrow } = arrowGeometry(drawing);
            applySpaceChange({ kind: 'editArrow', id, position, size, payload: JSON.stringify(arrow) }, true);
          }}>
          <InlineEditingContext.Provider value={{ active: inlineCard, notes: noteDrafts, checklists: checklistDrafts,
            busy: pendingWrites > 0 || savingToClose || working, updateNote: updateNoteDraft, updateChecklistDraft,
            saveChecklistDraft: (id, data) => { void saveChecklistDraft(id, data); },
            updateChecklist: (id, data, afterSave) => { void updateChecklist(id, data, afterSave); }, finish: finishInlineEdit, blurNote }}>
          <ReactFlow<CardNode, Edge>
            nodes={nodes} edges={visibleEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
            defaultViewport={restoredViewport.current}
            onNodesChange={applyNodeChanges} onEdgesChange={applyEdgeChanges}
            isValidConnection={connection => {
              const target = portNodes.get(connection.target);
              const source = portNodes.get(connection.source);
              return !!source && !!target &&
                compatiblePorts(source, connection.sourceHandle ?? '', target, connection.targetHandle ?? '', source.id, target.id);
            }}
            onConnect={connection => {
              if (connection.sourceHandle && connection.targetHandle) {
                connectPorts({ nodeId: connection.source, portId: connection.sourceHandle }, { nodeId: connection.target, portId: connection.targetHandle });
              }
            }}
            onConnectEnd={(event, connection) => {
              if (!canEditGraph || connection.isValid === true || !connection.fromNode || !connection.fromHandle.id) return;
              const point = 'changedTouches' in event ? event.changedTouches[0] : event;
              if (!point || !document.elementFromPoint(point.clientX, point.clientY)?.classList.contains('react-flow__pane')) return;
              setSpaceMenu({ mode: 'compatible', screen: { x: point.clientX, y: point.clientY },
                port: { nodeId: connection.fromNode.id, portId: connection.fromHandle.id }, direction: connection.fromHandle.type });
            }}
            onNodeDoubleClick={(event, node) => openCard(node, event.currentTarget as HTMLElement)}
            onNodeClick={(event, node) => {
              if (event.detail === 0) openCard(node, event.currentTarget as HTMLElement);
              else {
                (event.currentTarget as HTMLElement).focus({ preventScroll: true });
                if (!event.shiftKey && inlineCardRef.current !== node.id) dismissInlineEditor();
              }
            }}
            onPaneClick={() => { dismissInlineEditor(); closeSpaceMenu(true); }}
            onSelectionStart={() => { dismissInlineEditor(); setSpaceMenu(undefined); }}
            onEdgeClick={(event, edge) => {
              if (event.button !== 0 || !event.ctrlKey || !canEditGraph || arrowDrawing) return;
              event.preventDefault();
              closeSpaceMenu(true);
              removeLink(edge.id);
            }}
            onEdgeContextMenu={(event, edge) => {
              if (!wireLinks.some(link => link.id === edge.id)) return;
              event.preventDefault();
              setArrowDrawing(undefined);
              setSpaceMenu({ mode: 'link', linkId: edge.id, screen: { x: event.clientX, y: event.clientY } });
            }}
            onNodeContextMenu={(event, node) => {
              event.preventDefault();
              event.stopPropagation();
              if (!selection.some(item => item.id === node.id)) setNodes(current => current.map(item => ({
                ...item, selected: item.id === node.id,
              })));
              showSpaceMenu('selection', { x: event.clientX, y: event.clientY }, node.id);
            }}
            onSelectionContextMenu={event => {
              event.preventDefault();
              showSpaceMenu('selection', { x: event.clientX, y: event.clientY });
            }}
            onNodeDragStart={startDrag}
            onNodeDrag={copyDrag.move}
            onNodeDragStop={(event, node, draggingNodes) => {
              const copy = copyDrag.finish(event);
              if (copy) void duplicateSpace(copy.ids, copy.offset);
              else stopDrag(draggingNodes.length ? draggingNodes : [node]);
            }}
            onMoveStart={(event, viewport) => { if (event) zoomGestureStart.current = viewport.zoom; }}
            onMove={(_event, viewport) => setZoom(viewport.zoom)}
            onMoveEnd={finishMove}
            nodeDragThreshold={0} snapToGrid={snap} snapGrid={[spaceGrid, spaceGrid]} defaultEdgeOptions={defaultEdgeOptions}
            zoomOnDoubleClick={false} panActivationKeyCode={null} panOnDrag={spacePanning ? [0, 1, 2] : [1, 2]}
            panOnScroll={spacePanning} panOnScrollSpeed={1}
            selectionOnDrag={!spacePanning} selectionMode={SelectionMode.Full} selectionKeyCode={null} multiSelectionKeyCode="Shift" minZoom={0.05} maxZoom={8}
            nodesDraggable={!spacePanning && (!realProject || pendingWrites === 0)}
            nodesConnectable={!spacePanning && realProject && pendingWrites === 0} deleteKeyCode={realProject || noteDrafts.size ? null : ['Backspace', 'Delete']} proOptions={{ hideAttribution: true }}
          >
            {agentPreview?.plan.canvasId === 'space' && <AgentViewport preview={agentPreview} />}
          </ReactFlow>
          {arrowDrawing?.pointer && <ArrowDraft points={[...arrowDrawing.points, arrowDrawing.pointer]} />}
          {copyDrag.preview && <CanvasCopyPreview preview={copyDrag.preview} />}
          </InlineEditingContext.Provider>
          </SpaceArrowEdit.Provider>
          </NoteInputContext.Provider>
          </LiveDatasets.Provider>
          </WorkflowActionsContext.Provider>
          </CalendarTasksContext.Provider>
          </WebSourcesContext.Provider>
          </AudioScopeSourceContext.Provider>
          </ScopeSourceContext.Provider>
          </LayoutPreviewInputs.Provider>
          </EditorImagesContext.Provider>
          </FileFilterPortsContext.Provider>
          </MetadataPreviewContext.Provider>
          </PalettePreviewContext.Provider>
          </GroupEditingContext.Provider>
          </CardResizeContext.Provider>
          {desktopPreferences.resourceIndicators && realProject && canvasShown && <SpaceProjectResources key={projectId.current} projectId={projectId.current} />}
          {desktopPreferences.minimap && <SpaceMinimap nodes={visibleNodes} edges={visibleEdges} navigate={point => changeView(setCenter(point.x, point.y, { zoom: getViewport().zoom }))} />}
          {drawingGroup && <>
            <SpaceGroupDraw screenToPosition={point => screenToFlowPosition(point, { snapToGrid: false })}
              positionToScreen={flowToScreenPosition} grid={snap ? spaceGrid : undefined}
              onCreate={createGroup} onCancel={() => setDrawingGroup(false)} />
            <div className="arrow-instruction space-group-instruction" role="status">Drag to draw a group <kbd>Esc to cancel</kbd></div>
          </>}
          {arrowDrawing && <div className="arrow-instruction" role="status">
            {arrowInstruction(arrowDrawing)}
            <kbd>{arrowDrawing.kind === 'bezier' ? 'Shift to extend · Esc to cancel' : 'Esc to cancel'}</kbd>
          </div>}
          {spaceMenu && <SpaceCommandMenu title={spaceMenu.mode === 'color' ? 'Object color' : spaceMenu.mode === 'link' ? 'Link actions' : spaceMenu.mode === 'selection' ? 'Object actions' : spaceMenu.mode === 'context' ? 'Space actions' : spaceMenu.mode === 'compatible' ? 'Compatible nodes' : 'New node'}
            screen={spaceMenu.screen} commands={popupCommands}
            canvasItems={spaceMenu.mode === 'objects'} recentScope={spaceMenu.mode === 'objects' ? 'space' : undefined}
            templates={spaceMenu.mode === 'objects' && canEditGraph ? templates.commands('space', async (id, _graph, point, impulse) => {
              const position = screenToFlowPosition(point ?? spaceMenu.screen, { snapToGrid: snap && !point });
              return applySpaceChange({ kind: 'insertTemplate', templateId: id, position }, false, view => {
                if (!impulse) return;
                const group = view.space.groups?.find(item => !nodes.some(node => node.id === item.id));
                if (!group) return;
                const ids = new Set([group.id, ...group.members]);
                for (const link of view.space.links ?? []) {
                  if (ids.has(link.source.nodeId) && ids.has(link.target.nodeId)) ids.add(link.id);
                }
                landing.current = { ids, impulse };
              });
            }) : undefined}
            search={spaceMenu.mode === 'objects' || spaceMenu.mode === 'compatible'}
            twoColumns={spaceMenu.mode === 'objects' || spaceMenu.mode === 'compatible'} onClose={closeSpaceMenu}
            onSelect={(command, point, impulse) => { closeSpaceMenu(true); command.run?.(point, impulse); }} />}
          <div className="tools" aria-label="Canvas controls"
            onClick={event => { if (event.detail > 0) canvasElement.current?.focus({ preventScroll: true }); }}>
            <button aria-label="Pan canvas" title="Pan canvas (Space)" aria-pressed={spaceKey.hand}
              disabled={!spacePanAvailable} onClick={spaceKey.toggleHand}><Hand size={15} /></button>
            <button aria-label="Snap to grid" title="Snap to grid" aria-pressed={snap} disabled={!settings.canToggle} onClick={() => { void settings.toggleSnap(); }}><Grid2X2 size={15} /></button>
            <button aria-label="Fit all" title={'Fit all (' + fitShortcutLabel + ')'} onClick={fitAll}><Maximize size={15} /></button>
            <button aria-label="Reset view" title="Reset view" onClick={() => changeView(setViewport({ x: 0, y: 0, zoom: 1 }))}><Crosshair size={15} /></button>
          </div>
          {linkPanel && <LinkPanel nodes={linkNodes} links={wireLinks} busy={pendingWrites > 0}
            onConnect={connectPorts} onRemove={removeLink} onClose={() => setLinkPanel(false)} />}
        </div>
        {openedNode?.data.kind === 'asset' && openedNode.data.asset ? <FileViewer key={openedNode.id} projectId={projectId.current} nodeId={openedNode.id}
          asset={openedNode.data.asset} onClose={() => leaveCard(true)} embedded /> :
          openedNode && <PlainPane key={openedNode.id} id={openedNode.id} title={openedNode.data.title}
          site={Boolean(openedNode.data.site || openedNode.data.cinema)} assetVersion={openedNode.data.asset?.versionId}
          mediaDrop={realProject && openedNode.data.kind === 'gallery' && !projectLocked && pendingWrites === 0 && !projectDialog && !closeIntent}
          onWheelBack={leaveCardFromWheel} wheelEnabled={destination === 'Space' && openMenuCount === 0 && !projectDialog && !closeIntent}
          onDirty={markPlainDirty}>
          {setPaneDirty => renderPlain(openedNode, setPaneDirty, destination === 'Space' && openMenuCount === 0 && !projectDialog && !closeIntent)}
        </PlainPane>}
      </main>
      </ComparisonSources.Provider>
      {canvasShown && <CanvasStatusBar canvas="Space" objects={visibleNodes.filter(node => node.data.kind !== 'group').length}
        links={edges.length} zoom={zoom} onZoomOut={() => changeView(zoomOut())} onZoomIn={() => changeView(zoomIn())} />}
    </>}

    {destination === 'Settings' && <SettingsWorkspace section={settingsSection} query={sectionQuery} onSearch={setSectionQuery} onSection={section => navigate('Settings', { settings: section })} settings={settings}
      selectedComponent={selectedComponent} componentReturn={selectedComponent ? {
        label: openedNode?.data.title ?? 'Space',
        open: goBack,
      } : undefined}
      gpu={gpu} hotkeys={hotkeys} busy={pendingWrites > (activeImport.current ? 1 : 0) || working} version={appVersion} channel={appChannel}
      project={realProject ? { projectId: projectId.current, baseRevision: revision.current } : undefined}
      onOpenLogs={logQuery => navigate('Logs', { logQuery })}
      onOpenAgents={() => navigate('Agents', { agent: 'agent-bridge' })}
      onOpenGuide={section => navigate('Documentation', { documentation: 'settings-' + section })} notify={notify} />}
    <TemplateDialog library={templates} onComponent={openComponentSettings} />
    {destination === 'Agents' && <AgentsWorkspace onAI={() => navigate('Settings', { settings: 'ai' })} onLogs={() => navigate('Logs', { logQuery: 'component:agents' })}
      page={agentPage} onPage={agent => navigate('Agents', { agent })}
      onGuide={documentation => navigate('Documentation', { documentation })} />}
    {destination === 'Templates' && <TemplatesWorkspace library={templates}
      canvas={templateCanvas} onCanvas={library => navigate('Templates', { library })} onComponent={openComponentSettings} />}
    {destination === 'Documentation' && <DocumentationWorkspace page={documentationPage} anchor={documentationAnchor} query={sectionQuery} onSearch={setSectionQuery}
      onPage={(documentation, documentationAnchor) => navigate('Documentation', { documentation, documentationAnchor })} onAction={action => {
        if (action === 'agents') {
          navigate('Agents', { agent: documentationPage.startsWith('agent-') ? documentationPage : agentPage });
        } else if (action === 'logs') navigate('Logs');
        else navigate('Settings', { settings: action });
      }} />}
    {destination !== 'Space' && destination !== 'Welcome' && destination !== 'Settings' && destination !== 'Documentation' && destination !== 'Templates' && destination !== 'Agents' && <main className={'secondary' + (destination === 'Logs' ? ' logs-page' : '')}>
      {destination !== 'Logs' && <div className="eyebrow">Forge</div>}<h1>{destination}</h1>
      {destination === 'Projects' && <section className="panel projects">
        <form onSubmit={event => { event.preventDefault(); void chooseProject('create'); }}>
          <label>Project name<input value={requestedTitle} maxLength={240} onChange={event => setRequestedTitle(event.currentTarget.value)} /></label>
          <button className="primary" disabled={working || !requestedTitle.trim()}>Create project</button>
        </form>
        <button disabled={working} onClick={() => { void chooseProject('open'); }}>Open project <ArrowUpRight size={15} /></button>
        {recentMessage && <p role="alert">{recentMessage}</p>}
        {recoverableDrafts.length > 0 && <section aria-labelledby="drafts-label">
          <h2 id="drafts-label">Unsaved projects</h2>
          <ul className="project-list">{recoverableDrafts.map(item => <li key={item.id}>
            <button disabled={working} onClick={event => openProjectCard(item.id, true, event.ctrlKey)}>{item.title} <ArrowUpRight size={15} /></button>
          </li>)}</ul>
        </section>}
        {recent.length > 0 && <section className="recent-projects" aria-labelledby="recent-label">
          <h2 id="recent-label">Recent projects</h2>
          <ul className="project-list">{recent.map(item => <li key={item.id}>
            <button disabled={working} aria-haspopup="menu" onContextMenu={event => showRecentMenu(event, item)}
              onClick={event => openProjectCard(item.id, false, event.ctrlKey)}>{item.title} <ArrowUpRight size={15} /></button>
            <time dateTime={item.openedAt}>{new Date(item.openedAt).toLocaleDateString()}</time>
          </li>)}</ul>
        </section>}
        {realProject && <form onSubmit={event => {
          event.preventDefault();
          void saveProjectName();
        }}>
          <label>Current project name<input value={renameTitle} maxLength={240} onChange={event => {
            const value = event.currentTarget.value;
            nameDraft.current = value === projectTitle ? undefined : value;
            setRenameTitle(value);
          }} /></label>
          <button disabled={working || pendingWrites > 0 || !renameTitle.trim() || renameTitle === projectTitle}>Rename project</button>
        </form>}
      </section>}
      {destination === 'Logs' && <DiagnosticsLogs initialQuery={initialLogsQuery} onDetail={setLogDetail} onQueryChange={setInitialLogsQuery} backRef={logsBack} health={diagnosticHealth}
        busy={pendingWrites > (activeImport.current ? 1 : 0) || working}
        onOpenGuide={() => navigate('Documentation', { documentation: 'diagnostic-logs' })} notify={notify} />}
    </main>}
    </div>
  </div></MediaPlayback></DesktopPreferencesContext.Provider>;
}

createRoot(document.getElementById('root')!).render(<ReactFlowProvider><Workspace /><ControlHelp /></ReactFlowProvider>);
