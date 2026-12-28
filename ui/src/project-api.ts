import type { LayoutExportRequest } from '../../apps/desktop/layout-export-config.mjs';

export type ProjectPosition = { x: number; y: number };
export type ProjectNodeSize = { width: number; height: number };
export type ProjectViewport = ProjectPosition & { zoom: number };
export type ProjectResourceUsage = {
  cpuPercent: number | null;
  ramBytes: number | null;
  disk: { bytes: number; partial: boolean } | null;
};
export type ChecklistItem = {
  id: string; label: string; done: boolean; groupId?: string; completion?: { occurredAt: string; revision: number };
};
export type ChecklistGroup = { id: string; label: string };
export type ChecklistData = { items: ChecklistItem[]; groups?: ChecklistGroup[] };
export type ChecklistRecordPage = { sourceRevision: string; total: number; nextOffset: number | null; groups: ChecklistGroup[]; rows: ChecklistItem[] };
export type DatasetDelimiter = 'comma' | 'tab';
export type DatasetKind = 'string' | 'number' | 'boolean' | 'date';
export type DatasetOptions = { delimiter: DatasetDelimiter; header: boolean; types: DatasetKind[] };
export type DatasetColumn = { name: string; kind: DatasetKind };
export type DatasetIssue = { line: number; column: number | null; message: string };
export type DatasetPreview = {
  columns: DatasetColumn[]; rows: { line: number; cells: string[] }[]; total: number; issues: DatasetIssue[]; issueCount: number;
};
export type DatasetTextFile = { name: string; delimiter: DatasetDelimiter; text: string };
export type DatasetFile = DatasetTextFile | { name: string; workbook: DatasetWorkbook };
export type DatasetAttachment = { row: number; column: number; asset: AssetRef };
export type DatasetCellEdit = { row: number; column: number; value: string; clearAttachment?: boolean; attachment?: AssetRef };
export type DatasetAttachmentSource = { kind: 'files' | 'image'; token: string };
export type DatasetSheet = {
  name: string; header: boolean; columns: DatasetColumn[]; rows: { id: string; cells: string[] }[];
  widths?: Record<number, number>; heights?: Record<number, number>;
  sourceLinkId?: string;
  publicReport?: true;
  attachments?: DatasetAttachment[];
};
export type DatasetWorkbook = { title: string; sheets: DatasetSheet[] };
export type DatasetCellAddress = { nodeId: string; sheet: number; row: number; column: number };
export type DatasetWorkbookRead = { sourceRevision: string; workbook: DatasetWorkbook };
export type DatasetWorkbookEdit =
  | { kind: 'rename'; title: string }
  | { kind: 'replace'; workbook: DatasetWorkbook }
  | { kind: 'importText'; title: string; text: string; options: DatasetOptions }
  | { kind: 'setCells'; sheet: number; row: number; column: number; values: string[][]; clearAttachments?: boolean; attachments?: DatasetAttachment[] }
  | { kind: 'paste'; sheet: number; row: number; column: number; text: string }
  | { kind: 'patchCells'; sheet: number; cells: DatasetCellEdit[] }
  | { kind: 'resize'; sheet: number; axis: 'row' | 'column'; index: number; pixels: number }
  | { kind: 'removeAttachment'; sheet: number; row: number; column: number; versionId: string }
  | { kind: 'addSheet' }
  | { kind: 'removeSheet'; sheet: number };
export type DatasetQuery = { offset: number; limit: number; sourceRevision?: string; filter?: string; sort?: { column: number; descending: boolean } };
export type DatasetPage = {
  columns: DatasetColumn[]; rows: { id: string; ordinal: number; cells: { raw: string; value: string | number | boolean | null }[] }[];
  sourceRevision: string; total: number; nextOffset: number | null;
};
export type DatasetChange =
  | { kind: 'importDataset'; text: string; options: DatasetOptions }
  | { kind: 'editDatasetCell'; rowId: string; column: number; raw: string };
export type Rgba = [number, number, number, number];
export type EditorFrame = { width: number; height: number };
export type EditorBackground =
  | { mode: 'solid'; color: Rgba }
  | { mode: 'horizontal' | 'vertical'; start: Rgba; end: Rgba }
  | { mode: 'fourCorner'; topLeft: Rgba; topRight: Rgba; bottomLeft: Rgba; bottomRight: Rgba }
  | { mode: 'gradient'; angle: number; stops: { position: number; color: Rgba }[] };
export type EditorTransform = { units: 'relative' | 'pixels'; center: [number, number]; pivot: [number, number];
  sizeAspect: boolean; size: number; aspect: number; angle: number; flipX: boolean; flipY: boolean };
export type EditorBlendMode = 'normal' | 'screen' | 'dissolve' | 'darken' | 'multiply' | 'colorBurn' | 'linearBurn'
  | 'darkerColor' | 'lighten' | 'colorDodge' | 'linearDodge' | 'lighterColor' | 'overlay' | 'softLight' | 'hardLight'
  | 'vividLight' | 'linearLight' | 'pinLight' | 'difference' | 'exclusion' | 'hue' | 'saturation' | 'color' | 'luminosity'
  | 'hypotenuse' | 'geometric';
export type EditorOperator = 'over' | 'in' | 'heldOut' | 'atop' | 'xor' | 'conjoint' | 'disjoint' | 'mask' | 'stencil' | 'under';
export type EditorMerge = { mode: EditorBlendMode; operator: EditorOperator; additive: number; alphaGain: number; burnIn: number; blend: number };
export type EditorFontStyle = { weight: number; slant: 'normal' | 'italic' | 'oblique' };
export type EditorFontFamily = { name: string; styles: EditorFontStyle[] };
export type EditorText = EditorFontStyle & {
  content: string; font: string; color: [number, number, number, number];
  size: number; tracking: number; lineSpacing: number;
  hAnchor: number; vAnchor: number; hJustify: number; vJustify: number;
  direction: 'automatic' | 'leftToRight' | 'rightToLeft' | 'vertical';
  lineDirection: 'automatic' | 'forward' | 'reverse';
  underline: boolean; strikethrough: boolean;
};
export type EditorTone = { contrast: number; gain: number; lift: number; gamma: number; brightness: number };
export type EditorLevels = { inputLow: number; inputMid: number; inputHigh: number; outputLow: number; outputHigh: number };
export type EditorGrade = {
  hue: number; saturation: number; tint: number; strength: number; tintMode: 'fast' | 'full' | 'better';
  tone: EditorTone[]; levels: EditorLevels[]; suppression: number[]; suppressionAngle: number;
};
export type EditorHistogramMode = 'keep' | 'equalize' | 'match';
export type EditorCorrector = { ranges: EditorGrade[]; histogram: EditorHistogramMode[] };
export type EditorCorrectorScopes = { input: number[][]; output: number[][]; reference: number[][] | null; curve: number[][] };
export type CurveColorSpace = 'rgb' | 'yuv' | 'hls' | 'yiq' | 'cmy';
export type CurvePoint = [number, number];
export type EditorCurves = { colorSpace: CurveColorSpace; channels: CurvePoint[][][]; alpha: CurvePoint[] };
export type EditorRgbaMask = [boolean, boolean, boolean, boolean];
export type EditorContrast = {
  channels: EditorRgbaMask;
  gain: number; lift: number; gamma: number; contrast: number; brightness: number; saturation: number;
  low: number; high: number; direction: 'forward' | 'reverse'; clipBlack: boolean; clipWhite: boolean; preDivide: boolean;
};
export type EditorBlurFilter = 'box' | 'bartlett' | 'multiBox' | 'gaussian' | 'fastGaussian';
export type EditorBlur = {
  filter: EditorBlurFilter; channels: EditorRgbaMask; lockXy: boolean;
  sizeX: number; sizeY: number; passes: number; blend: number;
};
export type EditorMaskKind = 'rectangle' | 'ellipse' | 'polygon';
export type EditorMaskPoint = [number, number];
export type EditorMaskGeometry =
  | { kind: 'rectangle' | 'ellipse'; center: EditorMaskPoint; size: EditorMaskPoint; rotation: number }
  | { kind: 'polygon'; points: EditorMaskPoint[] };
export type EditorShapeMask = { geometry: EditorMaskGeometry; feather: number; opacity: number; invert: boolean };
export type EditorCurveInput = { kind: 'image'; src: string } | { kind: 'sample'; values: [number, number, number, number] };
export type PipelineComponentId = 'biRefNetV2' | 'sam3' | 'parallax' | 'owlVit' | 'whisper' | 'openUsd';
export type PipelineComponentsStatus = {
  id: PipelineComponentId; title: string; detail: string; bytes: number; minRamGiB: number;
  builtIn: boolean; runtimeNeeded: boolean; runtimeDiskReserve?: number;
  state: 'available' | 'unavailable' | 'preparing' | 'downloading' | 'verifying' | 'finishing' | 'canceling' | 'removing' | 'failed' | 'installed';
  received?: number; message?: string; hasDownload: boolean;
};
export type SelectionPoint = { x: number; y: number; include: boolean };
export type PipelineComponentSettings =
  | { kind: 'autoMask' }
  | { kind: 'selectObject'; prompt: string; points: SelectionPoint[]; candidate: number }
  | { kind: 'parallax'; strength: number; x: number; y: number };
export type EditorInputPort = 'depth' | 'image' | 'reference' | 'background' | 'foreground' | 'mask' | 'controls' | 'audio'
  | 'luma' | 'blueDifference' | 'redDifference' | 'alpha';
export type EditorCrop = { top: number; right: number; bottom: number; left: number; rotation: number };
export type PipelineMediaPort = 'mediaA' | 'mediaB';
export type PipelineChromaRepresentation = 'constantLuma' | 'complementary';
export type PipelineInverseMatrix = 'ycbcr709' | 'yuv601';
export type EditorGradeSettings = {
  gain: number; lift: number; gamma: number; contrast: number; brightness: number; inputLow: number; inputHigh: number;
  outputLow: number; outputHigh: number; hue: number; saturation: number; tint: number; suppression: number[];
  histogram: 'keep' | 'equalize' | 'match';
};
export type EditorProcessingControls = {
  channels: boolean[]; range: 'master' | 'shadows' | 'midtones' | 'highlights'; clipBlack: boolean;
  clipWhite: boolean; reverse: boolean; alpha: 'preserve' | 'grade' | 'unpremultiply';
};
export type EditorRawDevelop = { balance: 'asShot' | 'auto' | 'daylight'; exposure: number };
export type PipelineSourceInfo = {
  raw?: { camera: string; profile: string; whiteBalance: boolean; width: number; height: number };
  exr?: { deepParts: number; passes: { id: string; label: string; channels: string[]; width: number; height: number; color: boolean }[] };
};
export type SchemeKind = 'rectangle' | 'ellipse' | 'diamond' | 'text' | 'line' | 'note' | 'checklist' | 'asset' | 'arrow' | 'import' | 'export' | 'view' | 'crop' | 'vectorscope' | 'histogram' | 'rgbParade' | 'waveform' | 'wavelength' | 'falseColor' | 'stopZone' | 'zebra' | 'frequencySpectrum' | 'spectrogram' | 'audioWaveform' | 'oscilloscope' | 'background' | 'frame' | 'transform' | 'merge' | 'editorText' | 'corrector' | 'curves' | 'contrast' | 'blur' | 'lens' | 'shapeMask' | 'channels' | 'inverseMatrix' | 'invert' | 'tonalAdjustment' | 'chromaticAdjustment' | 'statisticalAdjustment' | 'processingControls' | 'rawDevelop' | 'exrSlicer' | 'autoMask' | 'selectObject' | 'parallax' | 'junction';
export type SchemeElement = {
  id: string; kind: SchemeKind; position: ProjectPosition; width: number; height: number; text: string; angle?: number;
  color?: SpaceColor;
  asset?: AssetRef;
  label?: string;
  items?: ChecklistItem[];
  checklistGroups?: ChecklistGroup[];
  background?: EditorBackground;
  frame?: EditorFrame;
  transform?: EditorTransform;
  crop?: EditorCrop;
  merge?: EditorMerge;
  editorText?: EditorText;
  corrector?: EditorCorrector;
  curves?: EditorCurves;
  contrast?: EditorContrast;
  blur?: EditorBlur;
  lens?: import('./editor-lens').EditorLens;
  shapeMask?: EditorShapeMask;
  channels?: EditorRgbaMask;
  chroma?: PipelineChromaRepresentation;
  premultipliedAlpha?: boolean;
  inverseMatrix?: PipelineInverseMatrix;
  grade?: EditorGradeSettings;
  controls?: EditorProcessingControls;
  rawDevelop?: EditorRawDevelop;
  component?: PipelineComponentSettings;
  exposure?: import('./exposure-analysis').ExposureSettings;
  delivery?: 'auto' | 'sdrPng' | 'linearExr';
  arrow?: { kind: 'straight' | 'bezier'; points: ProjectPosition[]; from?: string; to?: string };
};
export type PipelineColorChannel = 'r' | 'g' | 'b' | 'y' | 'cb' | 'cr' | 'u' | 'v' | 'a';
export type SchemeConnection = { id: string; from: string; to: string; route: 'straight' | 'orthogonal'; text: string;
  sourcePort?: 'text' | 'image' | 'mask' | 'depth' | 'controls' | 'routed' | PipelineMediaPort | { layer: string } | { channel: PipelineColorChannel }; targetPort?: EditorInputPort };
export type SchemeGraph = { elements: SchemeElement[]; lines: SchemeConnection[]; groups?: ProjectGroup[] };
export type SchemeDocument = SchemeGraph & { viewport: ProjectViewport };
export type VideoFormat = 'webm' | 'mp4' | 'mov' | 'mkv';
export type ModelFormat = 'obj' | 'fbx' | 'gltf' | 'glb' | 'usd' | 'abc' | 'step';
export type ModelAsset = { id: string; src: string; base: string; animation?: { start: number; count: number; rate: number } };
export type AssetFormat = 'png' | 'jpeg' | 'webp' | 'gif' | 'exr' | 'raw' | 'tiff' | 'heic' | 'avif' | 'psd' | 'psb'
  | 'txt' | 'py' | 'md' | 'html' | 'json' | 'svg' | 'svgz' | 'pdf' | 'ai' | 'eps' | 'docx' | 'odt' | 'pptx' | 'csv' | 'tsv' | 'xlsx'
  | 'wav' | 'mp3' | 'flac' | 'aac' | 'm4a' | 'zip' | '7z' | 'rar' | 'exe' | 'dll'
  | 'ttf' | 'otf' | 'ttc' | 'woff' | 'woff2' | 'opaque' | VideoFormat | ModelFormat;
export type AssetRef = { assetId: string; versionId: string; name: string; format: AssetFormat; bytes: number; sha256: string };
export type ClipboardFile = { asset: AssetRef; base64: string };
export type GalleryItem = Pick<AssetRef, 'assetId' | 'versionId'>;
export type AssetPage = { sourceRevision: string; total: number; nextOffset: number | null; items: AssetRef[]; imageDimensions?: Record<string, [number, number]> };
export type DocumentaryPage = AssetPage & { archiveName: string | null; savedAt: string | null };
export type DirectoryFile = Omit<AssetRef, 'format' | 'sha256'> & {
  relativePath: string[]; fingerprint: string; format: AssetFormat | null; sha256: string | null;
};
export type SourceFile = AssetRef | DirectoryFile;
export type LinkedFilePage = Omit<AssetPage, 'items'> & { items: SourceFile[]; unavailableCount?: number };
export type FileFilterPort = { id: string; label: string; count: number };
export type FileFilterPorts = Record<string, { outputs: FileFilterPort[]; revision: string; error?: string }>;
export type DataType = 'FileCollection' | 'ImageCollection' | 'TextContent' | 'ColorPalette' | 'MetadataCollection' | 'ComparisonResult' | 'ChecklistCompletionRecords' | 'TabularData' | 'TableSource' | 'GraphData' | 'ResearchSources' | 'CalendarRecords' | 'CalendarTasks' | 'CalendarSchedules' | 'LinkCollection' | 'Signal' | 'ExportPath';
export type LinkPort = { nodeId: string; portId: string };
export type DataLink = { id: string; source: LinkPort; target: LinkPort; dataType: DataType; contractVersion: number; access: 'readOnly' };
export type PaletteColors = 2 | 4 | 6 | 8 | 10 | 12 | 14 | 16 | 18 | 20;
export type Swatch = { hex: string; basisPoints: number };
export type AnalysisTarget = { projectId: string; targetId: string };
export type MetadataCleanerStatus = {
  total: number;
  needsOpenUsd?: boolean;
  last: { id: string; mode: 'balance' | 'full' | 'safe' | 'uncompromising'; total: number; cleaned: number; failed: number; partial?: number } | null;
  plan?: {
    candidates: number; blocked: number; knownInputBytes: number; verifiedBatchLimit: number;
    formats: { input: string; output: string | null; warning: string | null; candidates: number; blocked: number; reasons?: Record<string, number> }[];
  };
};
export type RedactionRegion = { x0: number; y0: number; x1: number; y1: number };
export type RedactionDraft = { binding: string; revision: string; regions: RedactionRegion[]; canUndo: boolean; canRedo: boolean };
export type RedactionDraftAction = { kind: 'replace'; regions: RedactionRegion[] } | { kind: 'undo' | 'redo' };
export type RedactionCopyDestination = { kind: 'selected'; pages: number[] } | { kind: 'all' };
export type RedactionCopyResult = { changedPages: number[]; unchangedPages: number[] };
export type RedactionMaskSearch = { kind: 'text'; query: string } | { kind: 'faces' };
export type RedactionSuggestions = {
  kind: RedactionMaskSearch['kind'];
  status: 'complete' | 'incomplete' | 'unavailable' | 'unsupported';
  suggestions: { region: RedactionRegion; label?: string }[];
  alternativeText?: 'different' | 'matches' | 'unchecked';
};
export type RedactionDocumentSearch = { source: string; pageCount: number; quick: boolean;
  pages: { page: number; result: RedactionSuggestions | null; pixelSha256?: string; textLayerOnly?: boolean }[] };
export type RedactionThumbnail = { source: string; png: string };
export type RedactionThumbnails = { source: string; thumbnails: { page: number; png: string }[]; stopped?: 'render' | 'limit' };
export type RedactionInput = { sourceVersion: string; name: string; format: AssetFormat | null; supported: boolean; paginated: boolean; regions: RedactionRegion[] | null;
  pageCount?: number; edited: boolean; editedPages?: number[]; reviewedPages?: number[]; outdatedPages?: number[]; animated?: boolean; animationRelease?: boolean };
export type RedactionPreview = { png: string; width: number; height: number; approvalToken: string; approvalOutdated: boolean;
  pixelSha256?: string;
  pageCount?: number; outdatedPages?: number[]; approvedRegions?: RedactionRegion[] | null; animated?: boolean; rasterOutput?: 'png' | 'pdf';
  thumbnail?: RedactionThumbnail;
  contextReviewRequired?: boolean;
  draft: RedactionDraft;
  qrReview: { findings: { mask: RedactionRegion; requiresFullMask: boolean }[]; blocking: boolean; downsampled: boolean; limited: boolean } };
type RedactionRequest = AnalysisTarget & { sourceVersion: string; page?: number };
export type SemanticFactClass = 'document.processing_status' | 'document.receipt_confirmation';
export type SemanticReportOrder = 'processing-first' | 'receipt-first';
export type SemanticRecipient = 'private-team' | 'trusted-external' | 'public-unknown' | 'known-background-facts';
export type SemanticBackground = 'unique-processing-event' | 'unique-receipt' | 'known-source-membership'
  | 'unique-role-event' | 'known-linked-records';
export type SemanticPolicy = {
  policyId: string; audience: string; purpose: string;
  allowedFacts: SemanticFactClass[]; forbiddenFacts: string[]; recipientKnowledgeModel: SemanticRecipient;
  knownBackgroundFacts: SemanticBackground[]; outputLanguage: 'ru' | 'en';
  reportOrder?: SemanticReportOrder;
  placeholder: { token: string; lengthMode: string; scope: 'omit' | 'section-if-needed' };
  [key: string]: unknown;
};
export type SemanticReview = {
  policy: SemanticPolicy; coverage: string; inferenceRisk: string; counterfactual: string;
  sources: { source: number; format: AssetFormat | null; coverage: string; issue: string | null;
    version?: string;
    pages?: { number: number; width: number; height: number; nativeTextDiffers: boolean; lineCount: number }[];
    evidence: { line: number; excerpt: string; fact: { kind: 'processing' | 'processing-negated' | 'receipt'; value: string | boolean };
      assertion?: { language: 'ru' | 'en'; antecedentLine?: number; antecedentVisual?: SemanticVisualLocation };
      visual?: SemanticVisualLocation; table?: SemanticTableLocation }[] }[];
  visualReviewRequired: { sourceVersion: string; page: number; viewed: boolean }[];
  blocked: string | null; linkIndicators: number; rareRole: boolean;
  linkAudit: {
    findings: { kind: 'contact' | 'person' | 'competing-actors' | 'personnel-id' | 'event-reference' | 'unique-role'
        | 'role-and-unit' | 'role-unit-and-age' | 'unit-and-date';
      relation: 'observed' | 'observed-match' | 'hypothesis' | 'ambiguous';
      evidence: { source: number; anchors: { line: number; field?: string; excerpt: string; visual?: SemanticVisualLocation; table?: SemanticTableLocation }[] }[] }[];
    components: { sources: number[]; relatedFacts: SemanticFactClass[] }[];
    omittedFindings: number; uncertainVisualClues: number; ambiguousActorRecords: number; blockReason: SemanticBackground | null;
  };
  png?: string; approved?: boolean; approvalToken?: string; canSuggestOrder?: boolean;
};
type SemanticVisualLocation = { page: number; box: [number, number, number, number]; confidence: number };
export type SemanticTableLocation = { sheet?: number; row: number; column: number };
export type AnalysisRun = AnalysisTarget & { operationId: string; baseRevision: number };
export type EditorSelection = { linkId: string; sourceRevision: string; versionId: string };
export type EditorOperation =
  | { kind: 'crop'; x: number; y: number; width: number; height: number }
  | { kind: 'resize'; width: number; height: number }
  | { kind: 'exposure'; quarterStops: number }
  | { kind: 'color'; red: number; green: number; blue: number };
export type EditorStep = { id: string; input: string | null; operation: EditorOperation };
export type EditorGraph = { nodes: EditorStep[]; output: string | null };
export type EditorRecipe = { graph: EditorGraph; source: AssetRef };
export type EditorFormat = 'png' | 'jpeg';
export type EditorDocument = {
  canvas?: SchemeDocument;
  generated?: AssetRef;
  recipe: EditorRecipe | null;
  exports: { asset: AssetRef & { format: EditorFormat }; recipe: EditorRecipe }[];
};
export type EditorPreview = { width: number; height: number; src: string };
export type EditorExportInput = AnalysisRun & { name: string; format: EditorFormat; repeatVersion?: string };
export type AnalysisProvenance = {
  id: string; projectRevision: number; calculatedAt: string; algorithm: string; resultDigest: string;
  source: { linkId: string; nodeId: string; portId: string; revision: string; contractVersion: number };
};
export type PaletteFrame = {
  versionId: string; timeUs: number; width: number; height: number; rgba: Uint8ClampedArray;
};
export type PaletteSummary = AnalysisProvenance & {
  colors: PaletteColors; aggregate: Swatch[]; itemCount: number; transparentCount: number;
  skippedVideos?: number; frameTimeUs?: number;
};
export type AnalysisStatus<T> = {
  state: 'notCalculated' | 'current' | 'stale' | 'sourceUnavailable';
  message: string | null; checkedAt: string; latest: T | null;
};
export type AnalysisHistoryItem<T> = { cursor: number; summary: T };
export type MetadataDistribution = Record<string, number>;
export type MetadataCollection = {
  totalBytes: number;
  formats: MetadataDistribution; sizeRanges: MetadataDistribution;
  dimensions: MetadataDistribution; orientations: MetadataDistribution;
  cameras: MetadataDistribution; lenses: MetadataDistribution; focalLengths: MetadataDistribution;
  captureMonths: MetadataDistribution; profiles: MetadataDistribution;
  gpsCount: number; gpsFiles: string[]; issueCount: number; missingCaptureCount: number; duplicateCount: number;
  duplicates: { sha256: string; count: number; names: string[] }[];
};
export type MetadataSummary = AnalysisProvenance & { itemCount: number; unavailableCount?: number; collection?: MetadataCollection };
export type MetadataAutoPass = 'basic' | 'origin' | 'deep' | 'rawTags' | 'structure' | 'embeddedAssets' | 'forensic' | 'intelligence' | 'privacyRisk';
export type MetadataAutoStatus = {
  completed: number; total: number; finished: boolean;
  stages: Record<MetadataAutoPass, {
    status: 'queued' | 'running' | 'ready' | 'partial' | 'unavailable' | 'failed' | 'unsupported' | 'canceled';
    detail?: string;
  }>;
  risks: { kind: string; observedBy: MetadataAutoPass; action: string;
    evidence?: { reportKind: 'forensic'; findingCode: string; confidence: 'hypothesis' | 'observed' | 'computed' | 'recorded' };
  }[];
};
export type MetadataOrigin = 'embedded' | 'filesystem' | 'derived';
export type MetadataProtection = 'source_embedded_path';
export type MetadataField = { group: string; origin: MetadataOrigin; label: string; value: string;
  sourceTag?: string; protection?: MetadataProtection };
export type MetadataReaderIssue = 'tool_missing' | 'input_limit' | 'output_limit' | 'timed_out' | 'reader_failed';
export type MetadataDeepStatus = 'complete' | 'notApplicable' | 'unavailable' | 'inputLimit' | 'outputLimit' | 'timedOut' | 'error';
export type MetadataDeep = {
  algorithm: string;
  fileSha256: string | null;
  extractors: { tool: string; status: MetadataDeepStatus; reason?: MetadataReaderIssue; version?: string;
    tags?: Record<string, unknown>; protectedPathTags?: string[] }[];
  structure?: MetadataStructure;
};
export type MetadataStructureStatus = 'complete' | 'partial' | 'malformed' | 'encrypted' | 'limit' | 'unavailable' | 'unsupported';
export type MetadataStructure = {
  version: number;
  observations: {
    file: string; group: string; property: string; value: unknown; dataType: string;
    evidence: {
      analyzer: string; key: string; acquisition: string;
      sourceClass?: 'source_bytes' | 'source_derived' | 'host_observation';
      certainty?: 'observed' | 'computed' | 'recorded' | 'verified' | 'hypothesis';
      protection?: MetadataProtection;
    };
  }[];
  blocks: { file: string; kind: string; offset: number; bytes: number }[];
  artifacts: { id: string; name: string; bytes: number | null; sha256: string | null; status: MetadataStructureStatus;
    reason?: string; detail?: string }[];
  relationships: { from: string; to: string; kind: string; role?: string }[];
  resources?: { id: string; name: string; kind: string; offset: number; bytes: number; visible?: boolean }[];
  diagnostics: { file: string; analyzer: string; status: MetadataStructureStatus; message: string; reason?: string }[];
  coverage: { file: string; analyzer: string; status: MetadataStructureStatus; reason?: MetadataReaderIssue }[];
};
export type MetadataObservation = {
  observedAt: string;
  state: {
    createdAt: number;
    modifiedAt: number;
    sidecars?: string[];
    zone: { status: 'present' | 'absent' | 'unsupported' | 'unreadable' | 'limit'; zoneId?: number; hostUrl?: string; referrerUrl?: string };
  };
};
export type MetadataImportOrigin = { file: string; first: MetadataObservation; last: MetadataObservation };
export type MetadataSelection = AnalysisTarget & { resultId: string; versionId: string };
export type MetadataReports = { deep: MetadataDeep; forensic: MetadataForensic; intelligence: MetadataIntelligence };
export type MetadataRuntimeStatus = { state: 'checking' | 'preparing' | 'ready' | 'unavailable' | 'notIncluded' | 'development' };
export type MetadataIntelligence = {
  algorithm: string;
  source: { sha256: string | null; versionId: string; name: string; sourceBytes: number; kind: string; status: string };
  units: { id: number; text: string; method: string; location: {
    line?: number; page?: number; sheet?: string; row?: number; startMs?: number; endMs?: number;
    timeMs?: number; track?: number; box?: number[]; language?: string | null;
  } }[];
  keywords: { term: string; count: number; evidence: number[] }[];
  entities: { type: string; value: string; evidence: number[] }[];
  categories: { label: string; method: string; confidence: 'inferred'; matched: string[]; evidence: number[] }[];
  language: { label: string; method: string; confidence: 'inferred' } | null;
  summary: number[];
  metrics: { textUnits: number; tokens: number };
  signals: { kind: string; method: string; [key: string]: unknown }[];
  checks: { name: string; status: string; detail: string; coverage?: {
    totalKnown: number | null; visited: number; textPages: number; ocrAttempted: number; ocrComplete: number; unreadable: number;
    ocrSkippedLimit?: number; ocrRasterFailed?: number; ocrNoResult?: number; pageLimitSkipped?: number | null;
    pageReadInterrupted?: number | null; readIssue?: 'passwordRequired' | 'readTimeout' | 'readFailed';
  } }[];
  timeline?: {
    status: string; durationMs: number | null; visualMode: 'everyFrame' | 'sampled'; exportable: boolean; speechLimitMs?: number | null;
    tracks: { index: number; kind: string; codec: string; status: string; frames: number; detectionFrames: number;
      ocrFrames: number; audioWindows: number; transcriptWindows: number; cues: number; lastMs: number | null;
      speech?: { status: 'notRequested' | 'partial' | 'complete'; decodedMs: number; asrMs: number; silenceMs: number;
        unavailableMs: number; skippedLimitMs: number } }[];
  };
};
export type MetadataIntelligenceProgress = {
  phase: string; track?: number; trackNumber?: number; tracks?: number; timeMs?: number; durationMs?: number | null;
};
export type MetadataForensic = {
  pdfLayers?: { pages: number; scannedPages: number; rasterOnlyPages?: number; comparablePages: number; partial: boolean;
    changedPages?: number[];
    regions: { page: number; box: [number, number, number, number]; label?: string; beforeText?: string; afterText?: string }[] };
  pdfLayerImages?: { before: string; after: string }[];
  algorithm: string;
  fileSha256: string | null;
  findings: {
    code: string;
    title: string;
    confidence: 'observed' | 'computed' | 'recorded' | 'verified' | 'hypothesis';
    source: string;
    evidence: Record<string, unknown>;
  }[];
  checks: { name: string; status: 'complete' | 'partial' | 'unsupported' | 'limit' | 'unavailable';
    detail: string; reason?: MetadataReaderIssue }[];
  recovered: { id: string; format: string; name: string; offset: number; bytes: number; sha256: string }[];
  origin: {
    firstObservedAt: string; lastObservedAt: string; zoneStatus: MetadataObservation['state']['zone']['status'];
    zoneChanged: boolean; timesChanged: boolean; sidecarsChanged: boolean;
  }[];
};
export type MetadataComparisonSide = { kind: 'current' } | { kind: 'version' | 'thumbnail' | 'pdfRevision'; id: string };
export type MetadataArchiveEntry = { name: string; bytes: number | null; packedBytes: number | null; encrypted: boolean };
export type FileInspection = {
  format: string; mime: string; dimensions?: [number, number]; fields: MetadataField[]; location: boolean;
  embeddedImage?: string; archiveEntries?: MetadataArchiveEntry[];
  coverage?: { sourceBytes?: { status: 'complete' | 'partial' | 'unknown'; totalKnown: number | null; visited: number; verified: number } };
};
export type ImageMetadata = {
  width: number; height: number; exif: 'absent' | 'available' | 'unreadable';
  fields: { label: string; value: string; protection?: MetadataProtection }[]; locationAvailable: boolean;
};
export type MetadataFile = { asset: SourceFile; image: ImageMetadata | null; inspection?: FileInspection; issue?: string };
export type MetadataPage = { total: number; nextOffset: number | null; files: MetadataFile[] };
export type ExifLocation = { latitude: number; longitude: number; altitude?: number; direction?: number; directionReference?: string };
export type ComparisonChoice = { name: string; asset: SourceFile | null };
export type ComparisonMediaSelection = AnalysisTarget & { linkId: string; sourceRevision: string; versionId: string; format: AssetFormat };
export type ComparisonVideoFrames = { rate: number; count?: number; estimated: boolean };
export type PixelComparison = { state: 'compared'; width: number; height: number; changedPixels: number }
  | { state: 'dimensionsDiffer' | 'pixelLimit' };
export type ComparisonSelection = { linkId: string; sourceRevision: string; versionId: string | null };
export type ComparisonChoices = { sourceRevision: string; total: number; nextOffset: number | null; items: ComparisonChoice[]; unavailableCount?: number };
export type ComparisonSummary = AnalysisProvenance & {
  pair: [{ source: AnalysisProvenance['source']; choice: ComparisonChoice }, { source: AnalysisProvenance['source']; choice: ComparisonChoice }];
  mode: 'text' | 'images'; rows: number; added: number; removed: number; alignmentLimited: boolean;
  pixelComparison?: PixelComparison;
};
export type ComparisonLines = {
  total: number; nextOffset: number | null;
  lines: { kind: 'context' | 'added' | 'removed'; leftLine: number | null; rightLine: number | null; text: string; terminated: boolean }[];
};
export type PalettePage = { total: number; nextOffset: number | null; files: { asset: SourceFile; swatches: Swatch[] }[] };
type AudioTrackInfo = { duration: number; sampleRate: number; channels: number; sourceChannels: number };
export type AudioScopeData = AudioTrackInfo & {
  fftSize: number; hopSize: number; columns: number; bands: number; spectrumSeries: number;
  envelopeStep: number; envelopeColumns: number; envelopeSeries: number;
  peaks: { sample: number; value: number; over: number }[];
  spectrum: string; envelope: string;
};
export type OscilloscopeData = AudioTrackInfo & { firstSample: number; samples: string };
export type AssetSelection = { projectId: string; nodeId: string; versionId: string };
export type VideoSelection = AssetSelection & { format: VideoFormat; sourceRevision?: string };
export type VideoPlayback = { compatibility?: 'poster' | 'scope' | 'playback' | 'scopePlayback' };
export type DocumentEditState = { stale: boolean };
export type DirectoryEntry = { name: string; kind: 'file' | 'folder' | 'unavailable'; bytes: number | null; version: string | null };
export type DirectoryListing = { folderVersion: string; entries: DirectoryEntry[] };
export type DirectorySelection = { parent: string[]; name: string; version: string };
export type DirectoryMedia = { projectId: string; nodeId: string; entry: DirectorySelection };
export type DirectoryVideoSelection = DirectoryMedia & { format: VideoFormat };
export type GitChange = 'added' | 'modified' | 'deleted' | 'typeChanged';
export type GitSide = 'staged' | 'unstaged';
export type GitSnapshot = {
  repositoryName: string; branch: string | null; head: string | null;
  branches: { name: string; commit: string }[];
  history: { id: string; subject: string; author: string; timeSeconds: number }[];
  historyHasMore: boolean;
  entries: { path: string; staged: GitChange | null; unstaged: GitChange | null; conflicted: boolean }[];
  conflicted: boolean; operationInProgress: boolean; revision: string;
};
export type GitCard = { projectId: string; nodeId: string };
export type GitAction =
  | { kind: 'stage' | 'unstage'; path: string }
  | { kind: 'commit'; authorName: string; authorEmail: string; message: string }
  | { kind: 'switchBranch'; branch: string };
export type GitPatch = { text: string; truncated: boolean };
export type DirectoryChange =
  | { kind: 'createFolder' | 'createFile'; parent: string[]; folderVersion: string; name: string }
  | { kind: 'copy'; entry: DirectorySelection; destination: string[]; destinationVersion: string; newName: string }
  | (DirectorySelection & (
      { kind: 'rename'; newName: string }
      | { kind: 'move'; destination: string[]; destinationVersion: string }
      | { kind: 'delete' }
    ));
export type AssetPreview = { kind: 'text'; text: string; truncated: boolean } | { kind: 'image'; src: string }
  | { kind: 'svg' | 'pdf'; base64: string } | { kind: 'document' };
export type ViewerTablePage = {
  sheets: string[]; rowCount: number; columnCount: number; pageRows: number; pageColumns: number; rows: string[][];
};
export type MetadataPreview =
  | { kind: 'image'; src: string }
  | { kind: 'pdf'; base64: string }
  | { kind: 'svg' | 'font'; base64: string }
  | { kind: 'text'; text: string }
  | { kind: 'table'; rows: string[][] };
export type ImportResult = {
  revision: number;
  items: { name: string; asset: AssetRef | null; nodeId: string | null; errorCode: string | null; message: string | null }[];
};
export type ImportProgress = { operationId: string; totalFiles: number } & (
  { phase: 'copying'; fileIndex: number; bytes: number; fileBytes: number }
  | { phase: 'committing' }
);
export type ProjectContent =
  | { kind: 'note'; text: string }
  | { kind: 'asset'; asset: AssetRef }
  | { kind: 'portal'; plainId: string; typeId: string; schemaVersion: number; payload: string };
export type SpaceColor = 'red' | 'amber' | 'green' | 'teal' | 'blue' | 'violet';
export type ProjectNode = { id: string; label: string; position: ProjectPosition; size?: ProjectNodeSize; color?: SpaceColor; content: ProjectContent };
export type ProjectGroupFrame = { position: ProjectPosition; size: ProjectNodeSize };
export type GroupMembership = { id: string; members: string[] };
export type ProjectGroup = GroupMembership & { label?: string; frame?: ProjectGroupFrame; color?: SpaceColor };
export type ProjectView = {
  space: { projectId: string; title: string; nodes: ProjectNode[]; groups?: ProjectGroup[]; links?: DataLink[] };
  revision: number;
  viewport: ProjectViewport;
  canUndo: boolean;
  canRedo: boolean;
  datasetSheetSources?: Record<string, Record<number, string>>;
  editorOutputs?: Record<string, AssetRef>;
  pipelineInputs?: Record<string, [string, AssetRef]>;
  resolvedLinks?: DataLink[];
  missingAssets?: { versionId: string; name: string; nodes: string[] }[];
  signalSchedules?: Record<string, number>;
  folderName?: string;
  temporary?: boolean;
};
export type ProjectChange =
  | { kind: 'buildGraph'; changes: ProjectChange[] }
  | { kind: 'add'; node: ProjectNode }
  | { kind: 'addConnected'; node: ProjectNode; id: string; source: LinkPort; target: LinkPort }
  | { kind: 'move'; id: string; position: ProjectPosition }
  | { kind: 'moveSelection'; placements: { id: string; position: ProjectPosition }[];
      previousGroupMembership?: GroupMembership[]; groupMembership?: GroupMembership[] }
  | { kind: 'resizeNode'; id: string; size: ProjectNodeSize; groupMembership?: GroupMembership[] }
  | { kind: 'setSpaceColor'; id: string; color: SpaceColor | null }
  | { kind: 'setSpaceColors'; ids: string[]; color: SpaceColor | null }
  | { kind: 'renameProject'; title: string }
  | { kind: 'editNote'; id: string; text: string }
  | { kind: 'editArrow'; id: string; position: ProjectPosition; size: ProjectNodeSize; payload: string }
  | { kind: 'setDirectoryFolder'; id: string; folder: string[] }
  | { kind: 'setDirectoryExclusion'; id: string; folder: string[]; excluded: boolean }
  | ({ kind: 'editChecklist'; id: string } & ChecklistData)
  | ({ id: string } & DatasetChange)
  | { kind: 'editDataset'; id: string; edit: DatasetWorkbookEdit }
  | { kind: 'editScheme'; id: string; document: SchemeDocument; pastedFromSpace?: true }
  | { kind: 'editTypingTrainer'; id: string; document: import('./typing-training').TypingDocument }
  | { kind: 'editTranslationTrainer'; id: string; document: import('./translation-training').TranslationDocument }
  | { kind: 'editWorkflow'; id: string; config: import('./workflow-controls').WorkflowConfig | import('./exposure-analysis').ExposureSettings }
  | { kind: 'editCalendar'; id: string; entries: CalendarEntry[] }
  | { kind: 'editSources'; id: string; links: SourceBookmark[] }
  | { kind: 'editLinkInspection'; id: string; report: LinkInspectionReport }
  | { kind: 'editSite'; id: string; site: SiteData }
  | { kind: 'editResearch'; id: string; action: ResearchAction }
  | { kind: 'editEditor'; id: string; graph: EditorGraph; selection?: EditorSelection }
  | { kind: 'editEditorCanvas'; id: string; document: SchemeDocument; templateId?: string }
  | { kind: 'insertTemplate'; templateId: string; position: ProjectPosition }
  | { kind: 'editGallery'; id: string; items: GalleryItem[] }
  | { kind: 'setPaletteColors'; id: string; colors: PaletteColors }
  | { kind: 'setMetadataData'; id: string; detailed: boolean }
  | { kind: 'connect'; id: string; source: LinkPort; target: LinkPort }
  | { kind: 'disconnect'; id: string }
  | { kind: 'deleteSelection'; ids: string[]; groupMembership?: GroupMembership[] }
  | { kind: 'groupSelection'; ids: string[]; id?: string; frame?: ProjectGroupFrame; groupMembership?: GroupMembership[] }
  | { kind: 'renameGroup'; id: string; label: string | null }
  | { kind: 'resizeGroup'; id: string; frame: ProjectGroupFrame; members: string[]; groupMembership?: GroupMembership[] }
  | { kind: 'ungroup'; id: string }
  | { kind: 'paste'; nodes: ProjectNode[]; groups: ProjectGroup[]; links?: DataLink[]; clipboardFiles?: ClipboardFile[]; captureEditorPresets?: true; pastedFromSchematic?: true }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'restoreRevision'; revision: number };
type ProjectError = { code: string; message: string; currentRevision?: number; correlationId?: string };
export type ProjectRevision = { revision: number; actor: string; reason: string; occurredAt: string; digest: string };
export type RecentCanvasBox = ProjectPosition & ProjectNodeSize & { id: string; color?: SpaceColor };
export type RecentProject = { id: string; title: string; openedAt: string; createdAt?: string; revisedAt?: string;
  graph?: { nodes: (RecentCanvasBox & { label?: string; kind?: string; arrow?: { points: ProjectPosition[] } })[]; groups?: RecentCanvasBox[]; links: [string, string][] }; };
export type TemplateCanvas = 'space' | 'pipeline';
export type GroupTemplate = {
  id: string; canvas: TemplateCanvas; name: string; preview: NonNullable<RecentProject['graph']>;
  files: number; components: PipelineComponentId[]; inputs: string[];
};
export type TemplateSnapshot = { projectId: string; baseRevision: number; inputs: string[] } & (
  | { canvas: 'space'; graph: { nodes: ProjectNode[]; groups: ProjectGroup[]; links: DataLink[] }; sizes: Record<string, ProjectNodeSize> }
  | { canvas: 'pipeline'; graph: SchemeGraph; nodeId: string }
);
export type Reply<T> = { ok: true; value: T; warning?: string } | { ok: false; error: ProjectError };
export type FileDrop = { clientX: number; clientY: number; galleryId?: string; schemeId?: string; layoutId?: string; datasetCell?: DatasetCellAddress; reply: Reply<string> };
export type BackupInfo = {
  title: string; revision: number; createdAt: string; sourceVersion: string;
  archiveBytes: number; files: number; revisions: number; analyses: number;
};
export type DesktopPreferences = {
  startup: 'home' | 'lastProject'; gridStep: number; minimap: boolean; resourceIndicators: boolean;
  refreshImportedFiles?: boolean;
  previewQuality: 'fast' | 'balanced' | 'detail'; playbackVolume: number; loopMedia: boolean;
};
export type Preferences = { snapToGrid: boolean; desktop: DesktopPreferences };
export type ProjectLocation = { folder: string | null; available: boolean };
export type PreferencesPatch = { snapToGrid?: boolean; desktop?: Partial<DesktopPreferences> };
export type SettingsState = { revision: number; preferences: Preferences };
export type HardwareAcceleration = { enabled: boolean; restartRequired: boolean };
export type UpdateCandidate = { version: string; notes: string; packageBytes: number; packageSha256: string; canStage: boolean };
export type UpdateSelection = Pick<UpdateCandidate, 'version' | 'packageSha256'>;
export type UpdateJob = {
  id: string; sourceVersion: string; targetVersion: string; message: string | null; recoveryMessage: string | null; canRollBack: boolean;
  phase: 'preparing' | 'backupSaved' | 'downloading' | 'verifying' | 'staged' | 'failed' | 'interrupted' |
    'starting' | 'healthy' | 'rollingBack' | 'rolledBack' | 'manualRollingBack' | 'manualRolledBack' | 'recoveryRequired';
};
export type UpdateStatus = { installedVersion: string; lastJob?: UpdateJob | null } & (
  | { state: 'ready' | 'upToDate' | 'offline' }
  | { state: 'unavailable'; message: string; correlationId?: string }
  | { state: 'incompatible'; version: string }
  | { state: 'available'; candidate: UpdateCandidate }
  | { state: 'latestMatchesInstalled'; message: string; retryAfterSeconds: number; correlationId?: string }
  | { state: 'error'; code: string; message: string; retryAfterSeconds?: number; correlationId?: string }
);
export type SettingsBackupInfo = {
  name: string; archiveBytes: number; createdAt: string; sourceVersion: string; schemaVersion: number; snapToGrid: boolean;
  desktop?: DesktopPreferences;
};
export type AgentGrant = { client: 'Codex' | 'Antigravity'; access: boolean; workflows: boolean; running: boolean };
export type LogsCursor = { occurredAt: number; sequence: number };
export type LogLevel = 'debug' | 'info' | 'warning' | 'error';
export type LogStorage = { eventCount: number; bytes: number; retentionDays: number; maxEvents: number; maxBytes: number };
export type LogsFilter = { before: LogsCursor | null; level?: LogLevel; query?: string; limit?: number };
export type LogsMaintenance = { action: 'clear' | 'prune' } | { action: 'retention'; days: number };
export type LogsCleanup = { removedEvents: number; reclaimedBytes: number; storage: LogStorage };
export type LogsRow = {
  id: string; occurredAt: number; outcome: 'success' | 'canceled' | 'error' | 'denied' | 'warning';
  summary: string; actor: string; target: string; targetId: string | null; correlationId: string;
  severity: LogLevel; action: string; appVersion: string | null; component: string; transport: string;
  details: { operation?: string; durationMs?: number; revision?: number; nodeId?: string; completed?: number; failed?: number;
    cleaningMode?: 'balance' | 'full' | 'safe' | 'uncompromising';
    trigger?: 'agent' | 'manual' | 'signal-button' | 'scheduled-date' | 'scheduled-interval' | 'timer-once' | 'timer-repeat';
    renderBackend?: 'nvenc-cuda' | 'nvenc' | 'cpu-cuda' | 'cpu'; renderFallback?: boolean;
    monitorKind?: 'falseColor' | 'stopZone' | 'zebra' | 'wavelength'; groupsChanged?: number } | null;
  context: { stage: string; code: string; http?: { status: number; endpoint: string };
    retryAfterSeconds?: number; installedVersionVerified?: boolean } | null;
  error: { code: string; message?: string | null } | null;
};
export type LogsHealth = { recordingIssue: boolean; spaceLow: boolean };
export type SitePage = { url: string; title: string };
export type SiteReference = SitePage & { quote: string };
export type CalendarEntry = {
  id: string; date: string; label: string; color: 'red' | 'amber' | 'green' | 'blue' | 'violet'; task: boolean;
  scheduleTime?: string;
  done?: boolean; completion?: ChecklistItem['completion'];
};
export type SiteData = { reference: SiteReference | null; url?: string; anonymous?: boolean };
export type CinemaClock = 'htmlVideo' | 'playerApi' | 'accessibleClock';
export type CinemaCapture = 'videoRegion' | 'videoFrame' | 'pageRegion';
export type CinemaEntry = { id: string; occurredAt?: string } & (
  { kind: 'note'; timeMs: number | null; text: string } |
  { kind: 'capture'; timeMs: number | null; name: string; image: GalleryItem } |
  { kind: 'test'; clock: CinemaClock | null; capture: CinemaCapture | null; protected: boolean });
export type CinemaJournal = { url: string | null; patch?: GalleryItem; sessions: { url: string; entries: CinemaEntry[]; markdown: GalleryItem }[] };
export type CinemaAction = { kind: 'open' | 'capture' | 'test' } | { kind: 'note'; text: string } |
  { kind: 'delete'; id: string } | { kind: 'setTime'; id: string; timeMs: number };
export type SourceBookmark = { url: string; title?: string };
export type TranscriptSegment = { startMs: number; endMs: number; text: string };
export type TranscriptionLanguage = 'auto' | 'en' | 'ru';
export type TranscriptOrigin = { provider: 'whisper.cpp'; sourceRevision: string; requestedLanguage: TranscriptionLanguage;
  detectedLanguage: string; completedAt: number; responseSha256: string };
export type AudioMaterial = { kind: 'audio'; asset: AssetRef; durationMs: number; segments: TranscriptSegment[]; transcriptOrigin?: TranscriptOrigin };
export type TranscriptionReview = { id: string; provider: 'whisper.cpp'; endpoint: string; transport: 'installed' | 'external'; sourceId: string; revision: string;
  asset: AssetRef; durationMs: number; language: TranscriptionLanguage };
export type TranscriptionResult = { id: string; sourceId: string; segments: TranscriptSegment[]; origin: TranscriptOrigin };
export type ResearchMaterial = { kind: 'text'; text: string; includesSiteQuote?: boolean } | { kind: 'site'; reference: SiteReference } |
  { kind: 'file'; asset: AssetRef; text: string | null } |
  { kind: 'pdf'; asset: AssetRef; text: string; extraction: 'textLayerV1' | 'manual' } | AudioMaterial;
export type ResearchVersion = { revision: string; upstreamRevision: string | null; title: string; material: ResearchMaterial };
export type ResearchSource = {
  id: string; activeRevision: string; versions: ResearchVersion[];
  projectOnly?: boolean;
  origin: { kind: 'manual' } | { kind: 'linked'; linkId: string; nodeId: string; assetId: string | null };
};
export type ResearchCitation = { id: string; sourceId: string; revision: string; start: number; end: number };
export type ResearchDocument = {
  sources: ResearchSource[]; citations: ResearchCitation[];
  conclusions: { id: string; text: string; citationIds: string[]; contextRevision: string }[];
};
export type ResearchStatus = { contextRevision: string; sources: { id: string; state: 'current' | 'changed' | 'unavailable' }[] };
type ManualPdfText = { versionId: string; text: string };
export type ResearchAction =
  | { kind: 'capture'; linkId: string; assetId: string | null; pdfText?: ManualPdfText }
  | { kind: 'refresh'; sourceId: string; pdfText?: ManualPdfText }
  | { kind: 'manual'; sourceId: string | null; title: string; text: string }
  | { kind: 'cite'; sourceId: string; revision: string; start: number; end: number }
  | { kind: 'setTranscript'; sourceId: string; revision: string; segments: TranscriptSegment[] }
  | { kind: 'setProjectOnly'; sourceId: string; projectOnly: boolean }
  | { kind: 'conclude'; text: string; citationIds: string[] };
export type ModelPick = { kind: 'palette' | 'scheme' | 'site' | 'text' } | { kind: 'research'; sourceIds: string[] } |
  { kind: 'dataset'; offset: number; limit: number };
export type ModelSelection = { linkId: string; nodeId: string; pick: ModelPick };
export type ModelManifestItem = {
  linkId: string; nodeId: string; itemId: string | null; title: string; kind: string; revision: string;
  extraction: string; bytes: number; contentSha256: string; citations: { id: string; start: number; end: number }[];
};
export type ModelProvider = 'forge-test' | 'ollama';
export type ModelReview = {
  id: string; provider: ModelProvider; model: string; endpoint: string | null; bytes: number; limit: number; digest: string;
  requiresSiteApproval: boolean; materials: { manifest: ModelManifestItem; text: string }[];
};
export type ModelResult = { id: string; occurredAt: number; provider: ModelProvider; model: string; digest: string;
  responseSha256: string; text: string; materials: ModelManifestItem[] };
export type LinkLevel = 'green' | 'yellow' | 'red';
export type LinkReportRow = {
  host: string; level: LinkLevel; coverage: 'Local' | 'Page' | 'Incomplete'; checked: number; findings: string[];
};
export type LinkInspectionReport = { sourceRevision: string; rows: LinkReportRow[] };
export type LinkReport = Omit<LinkReportRow, 'findings'> & {
  approval?: string; unicode: string; address: string; scheme: string; port: string; targets: string[]; sensitive: boolean;
  findings: { level: LinkLevel; category: string; confidence: string; message: string }[];
  redirects?: { host: string; blocked: boolean }[]; network?: { host: string; type: string; blocked: boolean }[];
  page?: { forms: number; fields: number; scripts: number; frames: number; links: number; passwords: number; codes: number; actionHosts: string[] };
  httpStatus?: number; mime?: string; finalHost?: string; image?: string;
};
export type LinkOrigin = { nodeId: string; sourceId?: string; sourceUrl?: string };
export type LinkInspectionInput = { urls: string[]; sourceRevision: string; revision: number; rows: LinkReport[]; report: LinkReportRow[] };
export type SiteBounds = { x: number; y: number; width: number; height: number };
export type SiteAction = 'cinema-play' | 'cinema-pause' | 'back' | 'forward' | 'reload' | 'hard-reload' | 'mute' | 'disable-proxy' | 'login' | 'discard-login' | 'save-download' | 'cancel-download' | 'dismiss-download' | 'clear';
export type SiteCommand = { action: 'link-decision'; id: string; open: boolean } | { action: 'go'; address: string } | { action: 'set-proxy'; link: string } |
  { action: 'cinema-focus'; journal: boolean } | { action: 'cinema-notice'; png: string } |
  { action: 'cinema-expand' | 'cinema-restore' } | { action: SiteAction };
export type SiteState = {
  inspection?: LinkReport; confirmation?: string; pendingAddress?: string;
  address: string; publicUrl: string | null; muted: boolean; proxy: 'off' | 'connecting' | 'on' | 'error'; title: string; status: string; level: 'ready' | 'error' | 'loading';
  canBack: boolean; canForward: boolean; hasPage: boolean; cinemaFullscreen: boolean; loginOrigin: string | null; loginOpen: boolean; clearing: boolean;
  download: { phase: 'approval' | 'choosing' | 'saving' | 'saved' | 'error' | 'canceled'; message: string; name: string | null; bytes: number | null } | null;
};
export type LogsPage = LogsHealth & { rows: LogsRow[]; older: LogsCursor | null; storage: LogStorage };

declare global {
  interface Window {
    forge?: {
      build: { version?: string; channel?: string; managed?: boolean; user?: string };
      windowAction(action: 'minimize' | 'maximize' | 'fullscreen' | 'close' | 'quit'): Promise<Reply<null>>;
      setGalleryImageFullscreen(active: boolean): Promise<Reply<null>>;
      onCloseRequested(listener: (action: 'close' | 'quit') => void): () => void;
      uninstall(): Promise<Reply<null>>;
      updates: {
        status(): Promise<Reply<UpdateStatus>>;
        check(): Promise<Reply<UpdateStatus>>;
        openDownloads(): Promise<Reply<null>>;
        stage(selection: UpdateSelection): Promise<Reply<UpdateJob | null>>;
        restart(id: string): Promise<Reply<null>>;
        rollback(id: string): Promise<Reply<null>>;
        onRestarted(listener: () => void): () => void;
      };
      project: {
        create(title: string): Promise<Reply<ProjectView | null>>;
        createDraft(): Promise<Reply<ProjectView>>;
        drafts(): Promise<Reply<RecentProject[]>>;
        openDraft(id: string): Promise<Reply<ProjectView>>;
        discardDraft(id: string): Promise<Reply<null>>;
        open(): Promise<Reply<ProjectView | null>>;
        recent(withPreview?: boolean): Promise<Reply<RecentProject[]>>;
        recentMeasure(input: { projectId: string; boxes: RecentCanvasBox[] }): Promise<Reply<boolean>>;
        openRecent(id: string): Promise<Reply<ProjectView>>;
        openInBackground(input: { id: string; draft: boolean }): Promise<Reply<{ id: string; title: string; folderName: string; temporary: boolean }>>;
        removeRecent(input: { id: string; mode: 'forget' | 'delete' }): Promise<Reply<{ removed: boolean; closed: boolean } | null>>;
        activate(id: string): Promise<Reply<ProjectView>>;
        saveAs(input: { projectId: string; baseRevision: number; title?: string }): Promise<Reply<ProjectView | null>>;
        merge(input: { projectId: string; baseRevision: number; agentRequestId?: string; directory?: string }): Promise<Reply<ProjectView | null>>;
        close(): Promise<Reply<null>>;
        resources(input: { projectId: string }): Promise<Reply<ProjectResourceUsage>>;
        view(options?: { renderEditorOutputs?: boolean }): Promise<Reply<ProjectView>>;
        archive(input: { projectId: string; baseRevision: number; agentRequestId?: string }): Promise<Reply<string>>;
        restoreArchive(): Promise<Reply<ProjectView | null>>;
        restoreDocumentation(): Promise<Reply<ProjectView | null>>;
        relinkDocumentation(projectId: string, folder?: boolean): Promise<Reply<{ count: number; view: ProjectView } | null>>;
        exportBackup(input: { projectId: string; baseRevision: number }): Promise<Reply<BackupInfo | null>>;
        inspectBackup(): Promise<Reply<{ token: string; info: BackupInfo } | null>>;
        restoreBackup(token: string): Promise<Reply<{ folder: string; projectId: string } | null>>;
        readSettings(): Promise<Reply<SettingsState>>;
        readProjectLocation(): Promise<Reply<ProjectLocation>>;
        changeProjectLocation(reset: boolean): Promise<Reply<ProjectLocation | null>>;
        readHardwareAcceleration(): Promise<Reply<HardwareAcceleration>>;
        saveHardwareAcceleration(enabled: boolean): Promise<Reply<HardwareAcceleration>>;
        saveSettings(input: { baseRevision: number } & ({ snapToGrid: boolean } | { preferences: PreferencesPatch })): Promise<Reply<SettingsState>>;
        exportSettingsBackup(): Promise<Reply<{ name: string } | null>>;
        inspectSettingsBackup(): Promise<Reply<{ token: string; info: SettingsBackupInfo } | null>>;
        restoreSettingsBackup(token: string): Promise<Reply<SettingsState | null>>;
        logsPage(request: LogsCursor | LogsFilter | null): Promise<Reply<LogsPage>>;
        cleanLogs(request: LogsMaintenance): Promise<Reply<LogsCleanup | null>>;
        onLogsChanged(listener: () => void): () => void;
        exportLogs(): Promise<Reply<true | null>>;
        onLogsHealth(listener: (health: LogsHealth) => void): () => void;
        chooseExportPath(input: { projectId: string; folder: string }): Promise<Reply<string | null>>;
        terminalSettings(): Promise<Reply<{ executable?: string }>>;
        stopTerminal(input: { projectId: string; nodeId: string }): Promise<Reply<boolean>>;
        runWorkflow(input: { projectId: string; nodeId: string; layoutExport?: LayoutExportRequest }): Promise<Reply<{ view: ProjectView; pulse: string; success: number; failed: number }>>;
        onWorkflow(listener: (event: import('./workflow-controls').WorkflowEvent) => void): () => void;
        onAgent(listener: (event: import('./agent-graph').AgentEvent) => void): () => void;
        agentReply(input: { id: string; result: unknown }): Promise<void>;
        agentRestore(input: { agentRequestId: string; archive: string; parent: string; documentation: boolean }): Promise<Reply<ProjectView | null>>;
        agentSite(input: { id: string; nodeId: string }): Promise<Reply<{ lease: string; cinema: boolean; status: { proxy: SiteState['proxy']; level: SiteState['level']; pendingApproval: boolean; muted: boolean; fullscreen: boolean; hasPage: boolean } }>>;
        agentComponent(input: { id: string; component: PipelineComponentId; operation: 'install' | 'remove' }): Promise<Reply<PipelineComponentsStatus[]>>;
        agentPermissions(): Promise<Reply<{ profile: string; clients: AgentGrant[] }>>;
        agentRevoke(input?: { client: AgentGrant['client']; workflowsOnly?: boolean }): Promise<Reply<AgentGrant[]>>;
        agentOpen(input: { id: string; directory: string }): Promise<Reply<ProjectView>>;
        agentCreate(input: { id: string; parent: string; title: string }): Promise<Reply<ProjectView>>;
        agentValidate(input: { id: string; envelope: import('./agent-graph').AgentEnvelope }): Promise<Reply<{ links: DataLink[] }>>;
        agentRun(input: { id: string; projectId: string; nodeId: string; client: string; baseRevision: number; layoutExport?: LayoutExportRequest }): Promise<Reply<{
          pulse: string; failed: number; success: number; steps: { nodeId: string; state: string; detail?: string; terminal?: { exitCode?: number; output: string } }[];
        }>>;
        apply(request: { agentRequestId?: string; projectId: string; operationId: string; baseRevision: number; change: ProjectChange }): Promise<Reply<{ revision: number }>>;
        listTemplates(): Promise<Reply<GroupTemplate[]>>;
        saveTemplate(input: TemplateSnapshot & { name: string }): Promise<Reply<GroupTemplate>>;
        loadTemplate(input: Pick<GroupTemplate, 'id' | 'canvas'>): Promise<Reply<{ graph?: SchemeGraph; inputs: string[]; missing: PipelineComponentId[] }>>;
        removeTemplate(input: Pick<GroupTemplate, 'id' | 'canvas'>): Promise<Reply<null>>;
        clipboardRead(projectId: string): Promise<Reply<{ kind: 'text'; text: string } | { kind: 'image'; token: string } | { kind: 'files'; token: string } | null>>;
        copyAssetImage(input: AssetSelection): Promise<Reply<boolean>>;
        clipboardWrite(projectId: string, text: string): Promise<Reply<null>>;
        datasetClipboardWrite(projectId: string, text: string): Promise<Reply<null>>;
        saveViewport(input: { projectId: string; viewport: ProjectViewport; nodeId?: string }): Promise<Reply<null>>;
        plainViewport(input: { projectId: string; nodeId: string }): Promise<Reply<ProjectViewport | null>>;
        history(before?: number): Promise<Reply<ProjectRevision[]>>;
        layoutAutoMask(input: AssetSelection & { agentRequestId?: string }): Promise<Reply<ImportResult>>;
        importAssets(input: { agentImport?: { id: string; paths: string[] }; projectId: string; operationId: string; baseRevision: number; position: ProjectPosition; dropToken?: string; galleryId?: string; schemeId?: string; layoutId?: string; datasetCell?: DatasetCellAddress; clipboardImageToken?: string }): Promise<Reply<ImportResult | null>>;
        galleryPage(input: { projectId: string; nodeId: string; sourceRevision?: string; offset: number; limit: number; includeImageDimensions?: boolean }): Promise<Reply<AssetPage>>;
        galleryPreview(input: { projectId: string; nodeId: string; sourceRevision: string; versionId: string; thumbnailEdge?: number }): Promise<Reply<AssetPreview>>;
        galleryOpenImage(input: AssetSelection & { sourceRevision: string; format: AssetFormat }): Promise<Reply<{ src: string }>>;
        videoOpen(input: VideoSelection & VideoPlayback & { viewer?: boolean; inline?: boolean; countFrames?: boolean; timeline?: boolean }):
          Promise<Reply<{ src: string; frames?: { rate: number; count?: number; estimated?: boolean };
            timeline?: { duration?: number; rate?: number; hasAudio: boolean } }>>;
        videoRelease(src: string): Promise<Reply<null>>;
        audioScope(input: AssetSelection & { fftSize?: number }): Promise<Reply<AudioScopeData>>;
        oscilloscopeSegment(input: AssetSelection & { second: number }): Promise<Reply<OscilloscopeData>>;
        mediaWaveform(src: string): Promise<Reply<{ peaks: string; sampleRate?: number } | null>>;
        modelOpen(input: AssetSelection & { thumbnail?: boolean }): Promise<Reply<ModelAsset>>;
        modelRelease(id: string): Promise<Reply<null>>;
        linkedAssets(input: { projectId: string; targetId: string; linkId: string; sourceRevision?: string; offset: number; limit: number }): Promise<Reply<LinkedFilePage>>;
        converterFormats(input: AnalysisTarget): Promise<Reply<import('./workflow-controls').ConverterFormat[]>>;
        documentaryFiles(input: AnalysisTarget & { sourceRevision?: string; offset: number; limit: number }): Promise<Reply<DocumentaryPage>>;
        documentaryPreview(input: AnalysisTarget & { sourceRevision: string; versionId: string }): Promise<Reply<MetadataPreview | null>>;
        linkedText(input: { projectId: string; targetId: string; linkId: string; sourceRevision?: string }): Promise<Reply<{ sourceRevision: string; text: string; displayText?: string }>>;
        researchStatus(input: AnalysisTarget): Promise<Reply<ResearchStatus>>;
        modelReview(input: AnalysisTarget & { provider: ModelProvider; model: string; outputTokens: number; prompt: string; selections: ModelSelection[]; datasetTargetId?: string }): Promise<Reply<ModelReview>>;
        modelSend(input: AnalysisTarget & { planId: string; approveSite: boolean }): Promise<Reply<ModelResult>>;
        modelCancel(input: AnalysisTarget): Promise<Reply<null>>;
        modelSave(input: AnalysisTarget & { baseRevision: number; operationId: string; resultId: string; datasetTargetId?: string }): Promise<Reply<{ revision: number }>>;
        transcriptionReview(input: AnalysisTarget & { sourceId: string; revision: string; provider: 'whisper.cpp'; transport?: 'installed' | 'external'; language: TranscriptionLanguage }): Promise<Reply<TranscriptionReview>>;
        transcriptionStart(input: AnalysisTarget & { planId: string; approve: boolean }): Promise<Reply<TranscriptionResult>>;
        transcriptionCancel(input: AnalysisTarget & { planId: string }): Promise<Reply<null>>;
        transcriptionSave(input: AnalysisTarget & { baseRevision: number; operationId: string; resultId: string }): Promise<Reply<{ revision: number }>>;
        researchPreview(input: AnalysisTarget & { sourceId: string; revision: string }): Promise<Reply<AssetPreview>>;
        researchAudio(input: AnalysisTarget & { sourceId: string; revision: string }): Promise<Reply<{ src: string }>>;
        releaseResearchAudio(src: string): Promise<Reply<null>>;
        checklistCompletions(input: { projectId: string; nodeId: string; sourceRevision?: string; offset: number; limit: number }): Promise<Reply<ChecklistRecordPage>>;
        datasetRead(input: { projectId: string }): Promise<Reply<DatasetFile | null>>;
        datasetPreview(input: { projectId: string; text: string; options: DatasetOptions }): Promise<Reply<DatasetPreview>>;
        datasetPage(input: { projectId: string; nodeId: string; query: DatasetQuery }): Promise<Reply<DatasetPage>>;
        datasetWorkbook(input: { projectId: string; nodeId: string }): Promise<Reply<DatasetWorkbookRead>>;
        linkedDataset(input: { projectId: string; targetId: string; linkId: string; sourceRevision?: string }): Promise<Reply<DatasetWorkbookRead>>;
        exportWorkbook(input: { projectId: string; nodeId: string; sourceRevision: string; sheet: number; title: string; agentRequestId?: string; destination?: string }): Promise<Reply<boolean>>;
        datasetAttachmentPreview(input: { projectId: string; cell: DatasetCellAddress; versionId: string }): Promise<Reply<AssetPreview>>;
        openDatasetAttachment(input: { projectId: string; cell: DatasetCellAddress; versionId: string; format: AssetFormat }): Promise<Reply<boolean>>;
        datasetExport(input: { projectId: string; nodeId: string; sourceRevision: string; delimiter: DatasetDelimiter; agentRequestId?: string; destination?: string }): Promise<Reply<boolean>>;
        schemeRead(input: { projectId: string }): Promise<Reply<{ name: string; document: SchemeDocument } | null>>;
        schemeGraph(input: { projectId: string; nodeId: string; sourceRevision?: string }): Promise<Reply<SchemeGraph & { sourceRevision: string }>>;
        schemeExport(input: { projectId: string; nodeId: string; baseRevision: number; agentRequestId?: string; destination?: string }): Promise<Reply<boolean>>;
        schemeExportPdf(input: { projectId: string; nodeId: string; baseRevision: number; agentRequestId?: string; destination?: string;
          width: number; height: number; svg: string }): Promise<Reply<boolean>>;
        siteAttach(input: { projectId: string; nodeId: string; lease: string; sourceUrl?: string; sourceId?: string; sourceDraft?: string }): Promise<Reply<boolean>>;
        siteDetach(lease: string): Promise<Reply<boolean>>;
        siteBounds(input: { lease: string; bounds: SiteBounds | null; cinemaChat?: boolean }): Promise<Reply<boolean>>;
        siteForeground(input: { lease: string; rectangles: SiteBounds[] }): Promise<Reply<boolean>>;
        cinemaPalette(input: { projectId: string; nodeId: string }): Promise<Reply<Swatch[]>>;
        cinemaEdit(input: { lease: string; action: CinemaAction }): Promise<Reply<{ revision: number; journal: CinemaJournal }>>;
        onCinemaShortcut(listener: (value: { lease: string; action: 'capture' | 'toggle' | 'compose' }) => void): () => void;
        siteCommand(input: { lease: string; agentRequestId?: string } & SiteCommand): Promise<Reply<boolean>>;
        blockedHosts(): Promise<Reply<string>>;
        saveBlockedHosts(text: string): Promise<Reply<string>>;
        checkLink(input: { projectId: string; address: string; sourceId?: string }): Promise<Reply<LinkReport>>;
        linkInspection(input: AnalysisTarget & { address?: string; expected?: string }): Promise<Reply<LinkInspectionInput>>;
        inspectPage(input: AnalysisTarget & { origin?: LinkOrigin; address: string; index: number; sourceRevision: string; runId: string }): Promise<Reply<{ row: LinkReport; report: LinkReportRow }>>;
        cancelInspection(runId: string): Promise<Reply<boolean>>;
        onInspectionProgress(listener: (event: { runId: string; phase: string; fraction: number }) => void): () => void;
        sitePreview(input: { projectId: string; nodeId: string; loaded?: boolean }): Promise<Reply<{ image: string; playing?: boolean } | null>>;
        sourceGateStatus(input: { projectId: string; nodeId: string }): Promise<Reply<NonNullable<SiteState['proxy']>>>;
        sourceGateSet(input: { agentRequestId?: string; projectId: string; nodeId: string; link: string | null }): Promise<Reply<NonNullable<SiteState['proxy']>>>;
        sourcePreview(input: { projectId: string; sourceId: string; nodeId: string; url: string }): Promise<Reply<{ image: string; title: string } | null>>;
        onSiteState(listener: (value: { lease: string; state: SiteState }) => void): () => void;
        onSiteEscape(listener: (lease: string) => void): () => void;
        onSiteWheelBack(listener: (lease: string) => void): () => void;
        runPalette(input: AnalysisRun & { colors: PaletteColors; frame?: PaletteFrame }): Promise<Reply<PaletteSummary>>;
        cancelAnalysis(input: { projectId: string; operationId: string }): Promise<Reply<boolean>>;
        paletteStatus(input: AnalysisTarget): Promise<Reply<AnalysisStatus<PaletteSummary>>>;
        paletteHistory(input: AnalysisTarget & { before?: number }): Promise<Reply<AnalysisHistoryItem<PaletteSummary>[]>>;
        paletteFiles(input: AnalysisTarget & { resultId: string; offset: number; limit: number }): Promise<Reply<PalettePage>>;
        runMetadata(input: AnalysisRun): Promise<Reply<MetadataSummary>>;
        metadataStatus(input: AnalysisTarget): Promise<Reply<AnalysisStatus<MetadataSummary>>>;
        metadataAutoStatus(input: MetadataSelection): Promise<Reply<MetadataAutoStatus | null>>;
        pipelineComponentsStatus(): Promise<Reply<PipelineComponentsStatus[]>>;
        openPipelineComponentTerms(id: PipelineComponentId): Promise<Reply<null>>;
        installPipelineComponent(id: PipelineComponentId): Promise<Reply<PipelineComponentsStatus[]>>;
        cancelPipelineComponent(id: PipelineComponentId): Promise<Reply<PipelineComponentsStatus[]>>;
        removePipelineComponent(id: PipelineComponentId): Promise<Reply<PipelineComponentsStatus[]>>;
        metadataRuntimeStatus(): Promise<Reply<MetadataRuntimeStatus>>;
        retryMetadataRuntime(): Promise<Reply<MetadataRuntimeStatus>>;
        metadataCleanerStatus(input: AnalysisTarget): Promise<Reply<MetadataCleanerStatus>>;
        redactionInputs(input: AnalysisTarget): Promise<Reply<{ files: RedactionInput[]; unavailable: number }>>;
        redactionPreview(input: RedactionRequest & { regions: RedactionRegion[]; operationId?: string; background?: boolean }): Promise<Reply<RedactionPreview>>;
        redactionCancelPreview(input: AnalysisTarget & { operationId: string }): Promise<Reply<boolean>>;
        redactionEditDraft(input: RedactionRequest & Pick<RedactionDraft, 'binding' | 'revision'> & { action: RedactionDraftAction; draftMode?: boolean }): Promise<Reply<RedactionDraft>>;
        redactionCopyMask(input: AnalysisTarget & { sourceVersion: string; operationId: string;
          request: Pick<RedactionDraft, 'binding' | 'revision'> & { page: number; index: number; destination: RedactionCopyDestination } }): Promise<Reply<RedactionCopyResult>>;
        redactionCancelCopy(input: AnalysisTarget & { operationId: string }): Promise<Reply<boolean>>;
        redactionFindMasks(input: RedactionRequest & RedactionMaskSearch & { operationId: string; binding: string }): Promise<Reply<RedactionSuggestions>>;
        redactionFindDocumentMasks(input: AnalysisTarget & RedactionMaskSearch & { sourceVersion: string; operationId: string; documentSource: string; quick?: true }): Promise<Reply<RedactionDocumentSearch>>;
        onRedactionSearchProgress(callback: (progress: AnalysisTarget & { operationId: string; processed: number; total: number }) => void): () => void;
        redactionCancelScan(input: AnalysisTarget & { operationId: string }): Promise<Reply<boolean>>;
        redactionThumbnails(input: AnalysisTarget & { sourceVersion: string; source: string; pages: number[]; operationId: string }): Promise<Reply<RedactionThumbnails>>;
        redactionCancelThumbnails(input: AnalysisTarget & { operationId: string }): Promise<Reply<boolean>>;
        semanticReview(input: AnalysisTarget): Promise<Reply<SemanticReview>>;
        semanticSuggestOrder(input: AnalysisTarget & { model: string }): Promise<Reply<{ order: SemanticReportOrder }>>;
        semanticSourcePage(input: AnalysisTarget & { sourceVersion: string; page: number }): Promise<Reply<{ png: string; width: number; height: number }>>;
        semanticApprove(input: AnalysisTarget & { approvalToken: string; riskAccepted: boolean }): Promise<Reply<{ approved: boolean }>>;
        semanticRevoke(input: AnalysisTarget): Promise<Reply<object>>;
        redactionApprove(input: RedactionRequest & { regions: RedactionRegion[]; approvalToken: string; contextReviewed?: boolean }): Promise<Reply<object>>;
        redactionRevoke(input: RedactionRequest): Promise<Reply<{ warning?: string | null }>>;
        metadataHistory(input: AnalysisTarget & { before?: number }): Promise<Reply<AnalysisHistoryItem<MetadataSummary>[]>>;
        metadataFiles(input: AnalysisTarget & { resultId: string; offset: number; limit: number }): Promise<Reply<MetadataPage>>;
        metadataPreview(input: AnalysisTarget & { resultId: string; versionId: string; embedded?: boolean }): Promise<Reply<MetadataPreview | null>>;
        metadataComparisonPreview(input: MetadataSelection & { fileSha256: string; side: MetadataComparisonSide }): Promise<Reply<MetadataPreview>>;
        metadataLayerPage(input: MetadataSelection & { fileSha256: string; page: number }): Promise<Reply<{ before: string; after: string }>>;
        metadataLocation(input: AnalysisTarget & { resultId: string; versionId: string }): Promise<Reply<ExifLocation | null>>;
        metadataDeep(input: MetadataSelection): Promise<Reply<MetadataDeep>>;
        metadataProtectedTag(input: MetadataSelection & { fileSha256: string; reader: string; key: string }): Promise<Reply<unknown>>;
        metadataReport<K extends keyof MetadataReports>(input: MetadataSelection & { reportKind: K }): Promise<Reply<MetadataReports[K] | null>>;
        onMetadataReport(listener: (projectId: string) => void): () => void;
        metadataForensic(input: MetadataSelection): Promise<Reply<MetadataForensic>>;
        metadataIntelligence(input: MetadataSelection & { language: 'auto' | 'en' | 'ru'; transcribe: boolean;
          fullVideo?: boolean; visualMode?: 'everyFrame' | 'sampled'; objectQueries?: string[];
          speechLimitMs?: number; defaultProfile?: boolean }): Promise<Reply<MetadataIntelligence>>;
        cancelMetadataIntelligence(input: MetadataSelection): Promise<Reply<null>>;
        metadataIntelligenceProgress(input: MetadataSelection): Promise<Reply<MetadataIntelligenceProgress | null>>;
        exportMetadataVideoTimeline(input: MetadataSelection): Promise<Reply<boolean>>;
        exportMetadataIntelligence(input: MetadataSelection): Promise<Reply<boolean>>;
        exportMetadataForensic(input: MetadataSelection): Promise<Reply<boolean>>;
        exportMetadataRecovered(input: MetadataSelection & { resourceId: string; name: string }): Promise<Reply<boolean>>;
        exportMetadataArtifact(input: MetadataSelection & { artifactId: string; name: string }): Promise<Reply<boolean>>;
        metadataOrigin(input: MetadataSelection): Promise<Reply<MetadataImportOrigin[]>>;
        exportMetadataDeep(input: MetadataSelection): Promise<Reply<boolean>>;
        comparisonChoices(input: AnalysisTarget & { linkId: string; sourceRevision?: string; offset: number; limit: number }): Promise<Reply<ComparisonChoices>>;
        comparisonMedia(input: AnalysisTarget & { linkId: string }): Promise<Reply<{ sourceRevision: string; items: (SourceFile & { format: AssetFormat })[] }>>;
        comparisonThumbnail(input: ComparisonMediaSelection): Promise<Reply<AssetPreview>>;
        comparisonMediaOpen(input: ComparisonMediaSelection & VideoPlayback & { countFrames?: boolean }):
          Promise<Reply<{ src: string; frames?: ComparisonVideoFrames }>>;
        runComparison(input: AnalysisRun & { left: ComparisonSelection; right: ComparisonSelection }): Promise<Reply<ComparisonSummary>>;
        editorPreview(input: AnalysisRun & { graph: EditorGraph; selection?: EditorSelection }): Promise<Reply<EditorPreview>>;
        editorExport(input: EditorExportInput): Promise<Reply<ImportResult | null>>;
        comparisonStatus(input: AnalysisTarget): Promise<Reply<AnalysisStatus<ComparisonSummary>>>;
        comparisonHistory(input: AnalysisTarget & { before?: number }): Promise<Reply<AnalysisHistoryItem<ComparisonSummary>[]>>;
        comparisonLines(input: AnalysisTarget & { resultId: string; offset: number; limit: number }): Promise<Reply<ComparisonLines>>;
        comparisonPreview(input: AnalysisTarget & { resultId: string; side: 'left' | 'right' | 'difference' }): Promise<Reply<AssetPreview>>;
        cancelImport(input: { projectId: string; operationId: string }): Promise<Reply<boolean>>;
        onImportProgress(listener: (progress: ImportProgress) => void): () => void;
        directoryList(input: { projectId: string; nodeId: string; folder: string[]; metadataOnly?: boolean }): Promise<Reply<DirectoryListing>>;
        onDirectoryChanged(listener: (projectId: string) => void): () => void;
        onImportedFilesChanged(listener: (projectId: string, view: ProjectView) => void): () => void;
        directorySelectionVersion(input: DirectoryMedia): Promise<Reply<string>>;
        directoryPreview(input: DirectoryMedia): Promise<Reply<AssetPreview>>;
        directoryVideoOpen(input: DirectoryVideoSelection & VideoPlayback): Promise<Reply<{ src: string }>>;
        gitBind(input: GitCard & { agentRequestId?: string; directory?: string }): Promise<Reply<GitSnapshot | null>>;
        gitUnbind(input: GitCard): Promise<Reply<null>>;
        gitRead(input: GitCard): Promise<Reply<GitSnapshot | null>>;
        gitDiff(input: GitCard & { path: string; side: GitSide; revision: string }): Promise<Reply<GitPatch>>;
        gitMutate(input: GitCard & { action: GitAction; revision: string }): Promise<Reply<GitSnapshot>>;
        changeDirectory(input: { projectId: string; nodeId: string; baseRevision: number; change: DirectoryChange }): Promise<Reply<boolean>>;
        pipelineScopePixels(input: { projectId: string; targetId: string; scopeId: string; draft?: SchemeDocument; sampleMode?: 'fullDisplay' | 'exposure' | 'native' }): Promise<Reply<{ src: string }>>;
        scopePixels(input: AssetSelection & { sampleMode?: 'exposure' | 'native' }): Promise<Reply<{ src: string }>>;
        reportMonitorBackend(input: { projectId: string; nodeId: string; pipeline: boolean; backend: string;
          kind: 'falseColor' | 'stopZone' | 'zebra' | 'wavelength' }): Promise<Reply<null>>;
        liveEditorScopeOutput(input: AssetSelection): Promise<Reply<AssetRef>>;
        previewAsset(input: AssetSelection & { videoFrame?: boolean }): Promise<Reply<AssetPreview>>;
        htmlPreview(input: AssetSelection): Promise<Reply<string>>;
        htmlRelease(src: string): Promise<Reply<boolean>>;
        previewLayoutInput(input: { projectId: string; targetId: string; linkId: string; sourceRevision: string; versionId: string; format: AssetFormat }): Promise<Reply<AssetPreview>>;
        viewerAsset(input: AssetSelection & { audioCompatibility?: boolean; editorPixels?: boolean }): Promise<Reply<{ src: string; media: boolean; bytes: number; pdf?: boolean }>>;
        liveEditorOpen(input: AssetSelection): Promise<Reply<import('./live-editor').EditorState>>;
        liveEditorUpdate(input: AssetSelection & { agentRequestId?: string; change: import('./live-editor').EditorChange }):
          Promise<Reply<import('./live-editor').EditorChangeResult>>;
        liveEditorDocument(input: AssetSelection & { change: import('./live-editor').DocumentUpdate }): Promise<Reply<null>>;
        liveEditorCardPreview(input: AssetSelection & { video?: boolean; photo?: boolean; docxPage?: boolean }):
          Promise<Reply<MetadataPreview | { kind: 'video'; src: string } | null>>;
        onLiveEditorChanged(listener: (projectId: string, nodeId: string) => void): () => void;
        officePages(input: AssetSelection): Promise<Reply<string[]>>;
        viewerTable(input: AssetSelection & { sheet: number; row: number; column: number }): Promise<Reply<ViewerTablePage>>;
        viewerExcerpt(input: AssetSelection & { docxPage?: boolean }): Promise<Reply<MetadataPreview | null>>;
        poolContents(input: { projectId: string; nodeId: string }): Promise<Reply<{ files: SourceFile[]; text?: string | null }>>;
        fileFilterPorts(input: { projectId: string }): Promise<Reply<FileFilterPorts>>;
        openAsset(input: AssetSelection): Promise<Reply<{ kind: 'image'; src: string } | { kind: 'external' }>>;
        editorOpenImage(input: AssetSelection): Promise<Reply<{ src: string }>>;
        runPipelineBatch(input: { agentRequestId?: string; projectId: string; nodeId: string; operationId: string; baseRevision: number }): Promise<Reply<ProjectView>>;
        pipelineSourceInfo(input: AssetSelection): Promise<Reply<PipelineSourceInfo>>;
        editorOpenCanvasImage(input: { projectId: string; targetId: string; viewId: string; draft?: SchemeDocument; previewEdge?: number; inputPort?: 'image' | 'reference' | 'depth'; pixelReadable?: boolean }): Promise<Reply<{ src: string; frame?: EditorFrame }>>;
        editorImageDimensions(input: AssetSelection): Promise<Reply<[number, number]>>;
        editorFonts(input: { projectId: string }): Promise<Reply<EditorFontFamily[]>>;
        editorCorrectorScopes(input: { projectId: string; targetId: string; correctorId: string }): Promise<Reply<EditorCorrectorScopes | null>>;
        editorCurvesInput(input: { projectId: string; targetId: string; curvesId: string; colorSpace: CurveColorSpace; at?: [number, number] }): Promise<Reply<EditorCurveInput | null>>;
        releaseImage(src: string): Promise<Reply<null>>;
        documentEditState(input: AssetSelection): Promise<Reply<DocumentEditState | null>>;
        openEditCopy(input: AssetSelection): Promise<Reply<DocumentEditState | null>>;
        importEditCopy(input: AssetSelection & { operationId: string; baseRevision: number }): Promise<Reply<{ revision: number } | null>>;
        revealEditCopy(input: AssetSelection): Promise<Reply<null>>;
        discardEditCopy(input: AssetSelection): Promise<Reply<boolean>>;
        readAssetText(input: AssetSelection): Promise<Reply<string>>;
        editTextAsset(input: AssetSelection & { operationId: string; baseRevision: number; text: string }): Promise<Reply<{ revision: number }>>;
        downloadAsset(input: AssetSelection): Promise<Reply<boolean>>;
        replaceAsset(input: AssetSelection & { operationId: string; baseRevision: number }): Promise<Reply<{ revision: number } | null>>;
        onFileDrop(listener: (drop: FileDrop) => void): () => void;
      };
    };
  }
}
