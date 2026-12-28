use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    io::{self, BufRead, Read, Write},
    path::PathBuf,
    sync::{
        Arc, Weak,
        atomic::{AtomicU8, Ordering},
        mpsc::{self, SyncSender},
    },
    time::{Duration, Instant},
};

use forge_core::diagnostics::{
    Cursor, Diagnostics, Filter, Maintenance, Observation, UpdateArchiveContext,
};
use forge_core::git;
use forge_core::settings::{Preferences, ProfileSettings};
use forge_core::{
    AnalysisPhase, ClipboardAttachment, ComparisonMediaSelection, ComparisonRequest,
    ComparisonSide, DirectoryChange, DirectorySelection, DraftRasterSet, EditRequest,
    EditTextAssetRequest, EditorExportRequest, EditorPreviewRequest, Error, ImportProgress,
    ImportRequest, MetadataComparisonSide, MetadataRequest, PaletteRequest, PdfRedactionRender,
    PreparedCleanerArchive, PreparedCleanerRaster, PreparedRedactionPdf, Project,
    RedactionDraftAction, RedactionDraftEdit, RedactionMaskCopy, RedactionRegion,
    ReplaceAssetRequest, Result, Viewport, create_settings_backup, inspect_settings_backup,
    read_settings_backup,
};
use forge_core::{PreparedSemanticPdf, SemanticRender, VisualResult};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

#[cfg(windows)]
mod open_with;
mod pdf_worker;
mod privacy_apng_worker;
mod privacy_av_worker;
mod privacy_glb_worker;
mod privacy_pdf_worker;
mod privacy_png_comparison;
mod privacy_png_worker;
mod privacy_zip_worker;
#[cfg(windows)]
mod project_usage;

const MAX_LINE: usize = 2 * 1024 * 1024;
const RUNNING: u8 = 0;
const CANCELED: u8 = 1;
const COMMITTING: u8 = 2;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: u64,
    command: Command,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
enum Cancel {
    #[serde(rename = "cancelImport")]
    Import(Uuid),
    #[serde(rename = "cancelAnalysis")]
    Analysis(Uuid),
}

#[derive(Deserialize)]
#[serde(untagged)]
enum InputFrame {
    Request(Box<Request>),
    Cancel(Cancel),
}

struct Incoming {
    request: Box<Request>,
    operation_state: Option<Arc<AtomicU8>>,
}

enum CoreEvent {
    Input(Option<Incoming>),
    End,
    ImportProgress(Value),
    ImportFinished(Response),
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Command {
    SetHardwareAcceleration {
        enabled: bool,
    },
    SettingsOpen {
        profile: PathBuf,
    },
    SettingsRead,
    SettingsSave {
        base_revision: i64,
        preferences: Preferences,
    },
    SettingsBackupExport {
        destination: PathBuf,
        base_revision: i64,
    },
    SettingsBackupInspect {
        path: PathBuf,
    },
    SettingsBackupRestore {
        path: PathBuf,
        archive_sha256: String,
        base_revision: i64,
    },
    DiagnosticsOpen {
        profile: PathBuf,
    },
    DiagnosticsRecord {
        observation: Observation,
    },
    DiagnosticsPage {
        before: Option<Cursor>,
        #[serde(default)]
        filter: Filter,
    },
    DiagnosticsClean {
        maintenance: Maintenance,
    },
    DiagnosticsMaintain,
    DiagnosticsExport {
        destination: PathBuf,
        update: Option<UpdateArchiveContext>,
    },
    Create {
        directory: PathBuf,
        title: String,
    },
    CreateIn {
        parent: PathBuf,
        title: String,
    },
    Open {
        directory: PathBuf,
        expected_project_id: Option<Uuid>,
    },
    DeleteProject {
        directory: PathBuf,
        expected_project_id: Uuid,
    },
    Close,
    View {
        #[serde(default = "default_enabled")]
        render_editor_outputs: bool,
    },
    PublishDraft {
        parent: PathBuf,
        title: String,
        base_revision: i64,
    },
    VerifyProjectIntegrity,
    CompactAssets,
    CreateBackup {
        destination: PathBuf,
        base_revision: i64,
    },
    DocumentationSnapshot {
        directory: PathBuf,
        base_revision: i64,
        origins: BTreeMap<Uuid, PathBuf>,
    },
    LinkInspectionInputs {
        id: Uuid,
    },
    InspectDocumentation {
        path: PathBuf,
    },
    RestoreDocumentation {
        path: PathBuf,
        destination: PathBuf,
        source_id: Uuid,
        trusted_root: Option<PathBuf>,
        #[serde(default)]
        allow_saved_paths: bool,
        origins: BTreeMap<Uuid, PathBuf>,
    },
    RelinkDocumentation {
        paths: Vec<PathBuf>,
        folder: Option<PathBuf>,
    },
    ArchiveProject {
        base_revision: i64,
    },
    RestoreArchive {
        path: PathBuf,
        destination: PathBuf,
    },
    InspectBackup {
        path: PathBuf,
    },
    RestoreBackup {
        path: PathBuf,
        destination: PathBuf,
        archive_sha256: String,
    },
    DirectoryList {
        node_id: Uuid,
        folder: Vec<String>,
        #[serde(default)]
        metadata_only: bool,
    },
    DirectorySelectionVersion {
        node_id: Uuid,
        entry: DirectorySelection,
    },
    DirectoryPreview {
        node_id: Uuid,
        entry: DirectorySelection,
    },
    ExportDirectoryVideo {
        node_id: Uuid,
        entry: DirectorySelection,
        destination: PathBuf,
    },
    DirectoryChange {
        node_id: Uuid,
        base_revision: i64,
        change: DirectoryChange,
    },
    GitCheck {
        node_id: Uuid,
    },
    GitRead {
        node_id: Uuid,
        repository: PathBuf,
    },
    GitDiff {
        node_id: Uuid,
        repository: PathBuf,
        path: String,
        side: git::DiffSide,
        revision: String,
    },
    GitMutate {
        node_id: Uuid,
        repository: PathBuf,
        revision: String,
        action: git::Action,
    },
    ValidateGraph {
        request: EditRequest,
    },
    Apply {
        request: EditRequest,
    },
    TemplateAssets {
        nodes: Vec<forge_core::Node>,
    },
    ClipboardAssets {
        ids: Vec<Uuid>,
    },
    WorkflowZip {
        paths: Vec<(String, PathBuf)>,
        destination: PathBuf,
        level: u8,
    },
    ExportLinkedWorkflowFile {
        target_id: Uuid,
        link_id: Uuid,
        source_revision: String,
        version_id: Uuid,
        destination: PathBuf,
        #[serde(default)]
        display_image: bool,
    },
    PublishVerifiedExport {
        target_id: Uuid,
        base_revision: i64,
        operation_id: Uuid,
        destination: PathBuf,
    },
    RenderDatasetCsv {
        node_id: Uuid,
    },
    LiveEditorInput {
        id: Uuid,
    },
    SaveLiveEditorDraft {
        id: Uuid,
        version: Uuid,
        recipe: Value,
    },
    LiveEditorOutput {
        id: Uuid,
        version: Uuid,
        file: Option<PathBuf>,
    },
    LiveEditorExcerpt {
        id: Uuid,
        version: Uuid,
    },
    ExportLiveEditorPhoto {
        id: Uuid,
        version: Uuid,
        output_version: Uuid,
        destination: PathBuf,
    },
    LiveEditorTable {
        id: Uuid,
        version: Uuid,
        file: PathBuf,
    },
    WriteLiveEditorTable {
        id: Uuid,
        version: Uuid,
        workbook: forge_core::dataset::Workbook,
        edit: forge_core::dataset::WorkbookEdit,
        destination: PathBuf,
    },
    PublishWorkflow {
        id: Uuid,
        operation_id: Uuid,
        base_revision: i64,
        paths: Vec<PathBuf>,
        archive_path: Option<PathBuf>,
    },
    CinemaPalette {
        id: Uuid,
    },
    ExportCinema {
        id: Uuid,
    },
    UpdateCinema {
        id: Uuid,
        url: String,
        action: forge_core::cinema::Action,
    },
    ExportClipboardAsset {
        #[serde(default)]
        template: bool,
        version_id: Uuid,
        destination: PathBuf,
    },
    PasteClipboard {
        #[serde(default)]
        template: bool,
        request: EditRequest,
        attachments: Vec<ClipboardAttachment>,
    },
    ImportAssets {
        request: ImportRequest,
        gallery_id: Option<Uuid>,
        scheme_id: Option<Uuid>,
        dataset_cell: Option<forge_core::dataset::CellAddress>,
    },
    ImportedAssetSources {
        known_revision: Option<i64>,
    },
    RefreshImportedAssets {
        request: forge_core::RefreshImportedAssets,
    },
    PoolContents {
        node_id: Uuid,
    },
    FileFilterPorts,
    OfficePages {
        node_id: Uuid,
        version_id: Uuid,
    },
    ViewerDetails {
        node_id: Uuid,
        version_id: Uuid,
    },
    ViewerExcerpt {
        node_id: Uuid,
        version_id: Uuid,
    },
    ViewerTable {
        node_id: Uuid,
        version_id: Uuid,
        sheet: usize,
        row: usize,
        column: usize,
    },
    ExportViewerAsset {
        node_id: Uuid,
        version_id: Uuid,
        destination: PathBuf,
        #[serde(default)]
        as_image: bool,
    },
    GalleryPage {
        node_id: Uuid,
        source_revision: Option<String>,
        offset: usize,
        limit: usize,
        #[serde(default)]
        include_image_dimensions: bool,
    },
    GalleryPreview {
        node_id: Uuid,
        source_revision: String,
        version_id: Uuid,
        thumbnail_edge: Option<u32>,
    },
    ExportGalleryVideo {
        node_id: Uuid,
        source_revision: String,
        version_id: Uuid,
        destination: PathBuf,
    },
    ExportGalleryImage {
        node_id: Uuid,
        source_revision: String,
        version_id: Uuid,
        destination: PathBuf,
    },
    LinkedAssets {
        target_id: Uuid,
        link_id: Uuid,
        source_revision: Option<String>,
        offset: usize,
        limit: usize,
    },
    ConverterInputFormats {
        target_id: Uuid,
    },
    DocumentaryFiles {
        target_id: Uuid,
        source_revision: Option<String>,
        offset: usize,
        limit: usize,
    },
    DocumentaryPreview {
        target_id: Uuid,
        source_revision: String,
        version_id: Uuid,
    },
    LinkedText {
        target_id: Uuid,
        link_id: Uuid,
        source_revision: Option<String>,
    },
    ResearchStatus {
        target_id: Uuid,
    },
    ResearchTranscription {
        request: forge_core::research::TranscriptionRequest,
        destination: Option<PathBuf>,
        operation_id: Option<Uuid>,
    },
    ModelContext {
        request: forge_core::intelligent::ContextRequest,
    },
    ResearchPreview {
        target_id: Uuid,
        source_id: Uuid,
        revision: String,
    },
    ExportResearchAudio {
        project_id: Uuid,
        target_id: Uuid,
        source_id: Uuid,
        revision: String,
        destination: PathBuf,
    },
    ChecklistCompletions {
        node_id: Uuid,
        source_revision: Option<String>,
        offset: usize,
        limit: usize,
    },
    DatasetRead {
        path: PathBuf,
    },
    DatasetPreview {
        text: String,
        options: forge_core::dataset::ImportOptions,
    },
    DatasetPage {
        node_id: Uuid,
        query: forge_core::dataset::Query,
    },
    DatasetWorkbook {
        node_id: Uuid,
    },
    LinkedDataset {
        target_id: Uuid,
        link_id: Uuid,
        source_revision: Option<String>,
    },
    ExportWorkbook {
        node_id: Uuid,
        source_revision: String,
        sheet: usize,
        destination: PathBuf,
    },
    DatasetAttachmentPreview {
        cell: forge_core::dataset::CellAddress,
        version_id: Uuid,
    },
    ExportDatasetAttachment {
        cell: forge_core::dataset::CellAddress,
        version_id: Uuid,
        destination: PathBuf,
    },
    DatasetExport {
        node_id: Uuid,
        source_revision: String,
        delimiter: forge_core::dataset::Delimiter,
        destination: PathBuf,
    },
    SchemeRead {
        path: PathBuf,
    },
    SchemeGraph {
        node_id: Uuid,
        source_revision: Option<String>,
    },
    SchemeExport {
        node_id: Uuid,
        base_revision: i64,
        destination: PathBuf,
    },
    RunPalette {
        request: PaletteRequest,
    },
    PaletteStatus {
        target_id: Uuid,
    },
    PaletteHistory {
        target_id: Uuid,
        before: Option<i64>,
    },
    PaletteFiles {
        target_id: Uuid,
        result_id: Uuid,
        offset: usize,
        limit: usize,
    },
    RunMetadata {
        request: MetadataRequest,
    },
    MetadataCleanerStatus {
        target_id: Uuid,
    },
    StageCleanerSvg {
        target_id: Uuid,
        source_version: Uuid,
        destination: PathBuf,
    },
    StageCleanerTiff {
        target_id: Uuid,
        source_version: Uuid,
        destination: PathBuf,
    },
    StageCleanerRasterSequence {
        target_id: Uuid,
        source_version: Uuid,
        destination: PathBuf,
    },
    StageCleanerDocument {
        target_id: Uuid,
        source_version: Uuid,
        destination: PathBuf,
    },
    StageCleanerArchive {
        target_id: Uuid,
        source_version: Uuid,
        destination: PathBuf,
    },
    RedactionInputs {
        target_id: Uuid,
    },
    RedactionPreview {
        target_id: Uuid,
        source_version: Uuid,
        regions: Vec<RedactionRegion>,
    },
    EditRedactionDraft {
        target_id: Uuid,
        source_version: Uuid,
        page: Option<u32>,
        binding: String,
        revision: String,
        action: RedactionDraftAction,
        #[serde(default)]
        draft_mode: bool,
    },
    CopyRedactionMask {
        target_id: Uuid,
        source_version: Uuid,
        request: RedactionMaskCopy,
        rendered: DraftRasterSet,
    },
    ApproveRedaction {
        target_id: Uuid,
        source_version: Uuid,
        regions: Vec<RedactionRegion>,
        approval_token: String,
        #[serde(default)]
        context_reviewed: bool,
    },
    RevokeRedaction {
        target_id: Uuid,
        source_version: Uuid,
    },
    StageRedactionDocument {
        target_id: Uuid,
        source_version: Uuid,
        destination: PathBuf,
    },
    ReviewRedactionPdf {
        target_id: Uuid,
        source_version: Uuid,
        regions: Vec<RedactionRegion>,
        render: PdfRedactionRender,
        original_raster: Option<PathBuf>,
        approval_token: Option<String>,
    },
    RevokeRedactionPdfPage {
        target_id: Uuid,
        source_version: Uuid,
        page: u32,
    },
    PdfRedactionWork {
        target_id: Uuid,
        source_version: Uuid,
    },
    BeginDraftRedaction {
        target_id: Uuid,
        run_id: Uuid,
    },
    CheckDraftRedactionPage {
        target_id: Uuid,
        run_id: Uuid,
        source_version: Uuid,
        render: PdfRedactionRender,
        original_raster: PathBuf,
    },
    DiscardDraftRedaction {
        target_id: Uuid,
        run_id: Uuid,
    },
    RunRedaction {
        target_id: Uuid,
        operation_id: Uuid,
        pdfs: Option<BTreeMap<Uuid, PreparedRedactionPdf>>,
        #[serde(default)]
        use_drafts: bool,
    },
    SemanticReview {
        target_id: Uuid,
    },
    SemanticVisualInputs {
        target_id: Uuid,
    },
    StageSemanticVisual {
        target_id: Uuid,
        source_version: Uuid,
        destination: PathBuf,
    },
    RecordSemanticVisual {
        target_id: Uuid,
        source_version: Uuid,
        result: VisualResult,
    },
    SemanticVisualProof {
        target_id: Uuid,
        source_version: Uuid,
        page: u32,
    },
    MarkSemanticVisualViewed {
        target_id: Uuid,
        source_version: Uuid,
        page: u32,
        sha256: String,
    },
    ReviewSemanticRaster {
        target_id: Uuid,
        snapshot: String,
        render: SemanticRender,
        approval_token: Option<String>,
        #[serde(default)]
        risk_accepted: bool,
    },
    RevokeSemanticApproval {
        target_id: Uuid,
    },
    SemanticReleaseWork {
        target_id: Uuid,
        #[serde(default)]
        from_signal: bool,
    },
    RunSemanticRelease {
        target_id: Uuid,
        operation_id: Uuid,
        prepared: PreparedSemanticPdf,
        signal_snapshot: Option<String>,
    },
    RunMetadataCleaner {
        target_id: Uuid,
        operation_id: Uuid,
        #[serde(default, alias = "flattenedPdfs")]
        prepared_rasters: Option<BTreeMap<Uuid, PreparedCleanerRaster>>,
        prepared_archives: Option<BTreeMap<Uuid, PreparedCleanerArchive>>,
    },
    MetadataStatus {
        target_id: Uuid,
    },
    MetadataHistory {
        target_id: Uuid,
        before: Option<i64>,
    },
    MetadataFiles {
        target_id: Uuid,
        result_id: Uuid,
        offset: usize,
        limit: usize,
    },
    MetadataPreview {
        target_id: Uuid,
        result_id: Uuid,
        version_id: Uuid,
        #[serde(default)]
        embedded: bool,
    },
    MetadataComparisonPreview {
        target_id: Uuid,
        result_id: Uuid,
        version_id: Uuid,
        file_sha256: String,
        side: MetadataComparisonSide,
    },
    MetadataLocation {
        target_id: Uuid,
        result_id: Uuid,
        version_id: Uuid,
    },
    MetadataDeep {
        target_id: Uuid,
        result_id: Uuid,
        version_id: Uuid,
    },
    MetadataProtectedTag {
        target_id: Uuid,
        result_id: Uuid,
        version_id: Uuid,
        file_sha256: String,
        reader: String,
        key: String,
    },
    MetadataForensic {
        target_id: Uuid,
        result_id: Uuid,
        version_id: Uuid,
    },
    MetadataReaderProfiles,
    MetadataReport {
        target_id: Uuid,
        result_id: Uuid,
        version_id: Uuid,
        report_kind: String,
        staged: Option<PathBuf>,
        expected_readers: Option<String>,
    },
    MetadataPublicReport {
        target_id: Uuid,
        result_id: Uuid,
        version_id: Uuid,
        report_kind: String,
    },
    MetadataSemantic {
        target_id: Uuid,
        result_id: Uuid,
        version_id: Uuid,
        #[serde(default)]
        destination: Option<PathBuf>,
    },
    MetadataVideoSource {
        target_id: Uuid,
        result_id: Uuid,
        version_id: Uuid,
        operation_id: Uuid,
        destination: PathBuf,
    },
    MetadataExportRecovered {
        target_id: Uuid,
        result_id: Uuid,
        version_id: Uuid,
        resource_id: String,
        destination: PathBuf,
    },
    MetadataExportArtifact {
        target_id: Uuid,
        result_id: Uuid,
        version_id: Uuid,
        artifact_id: String,
        destination: PathBuf,
    },
    MetadataImportAsset {
        target_id: Uuid,
        result_id: Uuid,
        version_id: Uuid,
    },
    ComparisonChoices {
        target_id: Uuid,
        link_id: Uuid,
        source_revision: Option<String>,
        offset: usize,
        limit: usize,
    },
    ComparisonMedia {
        target_id: Uuid,
        link_id: Uuid,
    },
    ComparisonThumbnail {
        selection: ComparisonMediaSelection,
    },
    ExportComparisonMedia {
        selection: ComparisonMediaSelection,
        destination: PathBuf,
    },
    RunComparison {
        request: ComparisonRequest,
    },
    EditorPreview {
        request: EditorPreviewRequest,
    },
    EditorExport {
        request: EditorExportRequest,
    },
    ExportEditorCanvasImage {
        target_id: Uuid,
        view_id: Uuid,
        destination: PathBuf,
    },
    ExportPipelineScopePixels {
        target_id: Uuid,
        scope_id: Uuid,
        #[serde(default)]
        sample_mode: forge_core::editor::ScopeSample,
        destination: PathBuf,
    },
    ExportPipelineDraft {
        directory: PathBuf,
        project_id: Uuid,
        target_id: Uuid,
        view_id: Uuid,
        draft: forge_core::scheme::Document,
        destination: PathBuf,
        hardware_acceleration: bool,
        preview_edge: Option<u32>,
        #[serde(default)]
        scope: bool,
        #[serde(default)]
        sample_mode: forge_core::editor::ScopeSample,
        input_port: Option<forge_core::scheme::ImageInput>,
    },
    RunPipelineBatch {
        id: Uuid,
        operation_id: Uuid,
        base_revision: i64,
    },
    PipelineSourceInfo {
        node_id: Uuid,
        version_id: Uuid,
    },
    EditorImageDimensions {
        node_id: Uuid,
        version_id: Uuid,
    },
    EditorFonts,
    EditorCorrectorScopes {
        target_id: Uuid,
        corrector_id: Uuid,
    },
    EditorCurvesInput {
        target_id: Uuid,
        curves_id: Uuid,
        color_space: forge_core::editor::CurveColorSpace,
        at: Option<[f32; 2]>,
    },
    ComparisonStatus {
        target_id: Uuid,
    },
    ComparisonHistory {
        target_id: Uuid,
        before: Option<i64>,
    },
    ComparisonLines {
        target_id: Uuid,
        result_id: Uuid,
        offset: usize,
        limit: usize,
    },
    ComparisonPreview {
        target_id: Uuid,
        result_id: Uuid,
        side: ComparisonSide,
    },
    ReplaceAsset {
        request: ReplaceAssetRequest,
    },
    ImportEditedDocument {
        request: ReplaceAssetRequest,
    },
    ReadAssetText {
        node_id: Uuid,
        version_id: Uuid,
    },
    EditTextAsset {
        request: EditTextAssetRequest,
    },
    AssetDetails {
        node_id: Uuid,
        version_id: Uuid,
    },
    PreviewAsset {
        node_id: Uuid,
        version_id: Uuid,
    },
    ExportScopePixels {
        node_id: Uuid,
        version_id: Uuid,
        #[serde(default)]
        sample_mode: forge_core::editor::ScopeSample,
        destination: PathBuf,
    },
    ExportAsset {
        node_id: Uuid,
        version_id: Uuid,
        destination: PathBuf,
    },
    SaveViewport {
        viewport: Viewport,
        #[serde(default)]
        node_id: Option<Uuid>,
    },
    PlainViewport {
        node_id: Uuid,
    },
    History {
        before: Option<i64>,
        limit: u16,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Response {
    id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<CommandError>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CommandError {
    code: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    current_revision: Option<i64>,
}

enum CommandProgress {
    Import(ImportProgress),
    Workflow { bytes: u64, total: u64 },
}

fn execute(
    state: &mut Option<Project>,
    diagnostics: &mut Option<Diagnostics>,
    settings: &mut Option<ProfileSettings>,
    command: Command,
    mut observe: impl FnMut(CommandProgress) -> Result<()>,
    mut observe_analysis: impl FnMut(AnalysisPhase) -> Result<()>,
) -> Result<Value> {
    match command {
        Command::SettingsOpen { profile } => {
            if settings.is_some() {
                return Err(Error::Invalid("A settings profile is already open"));
            }
            *settings = Some(ProfileSettings::open(&profile)?);
            Ok(Value::Null)
        }
        Command::SettingsRead => Ok(serde_json::to_value(settings_store(settings)?.read()?)?),
        Command::SettingsSave {
            base_revision,
            preferences,
        } => Ok(serde_json::to_value(
            settings_store(settings)?.replace(base_revision, preferences)?,
        )?),
        Command::SettingsBackupExport {
            destination,
            base_revision,
        } => {
            let state = settings_store(settings)?.read()?;
            if state.revision != base_revision {
                return Err(Error::Link(
                    "SETTINGS_CHANGED",
                    "The settings changed. Refresh them and export again.",
                ));
            }
            Ok(serde_json::to_value(create_settings_backup(
                &destination,
                state.preferences,
            )?)?)
        }
        Command::SettingsBackupInspect { path } => {
            Ok(serde_json::to_value(inspect_settings_backup(&path)?)?)
        }
        Command::SettingsBackupRestore {
            path,
            archive_sha256,
            base_revision,
        } => {
            let preferences = read_settings_backup(&path, &archive_sha256)?;
            Ok(serde_json::to_value(
                settings_store(settings)?.replace(base_revision, preferences)?,
            )?)
        }
        Command::DiagnosticsOpen { profile } => {
            if diagnostics.is_some() {
                return Err(Error::Invalid("Diagnostics are already open"));
            }
            *diagnostics = Some(Diagnostics::open(&profile)?);
            Ok(Value::Null)
        }
        Command::DiagnosticsRecord { observation } => {
            let space_low = diagnostics_store(diagnostics)?.record(observation)?;
            Ok(json!({ "spaceLow": space_low }))
        }
        Command::DiagnosticsPage { before, filter } => Ok(serde_json::to_value(
            diagnostics_store(diagnostics)?.page(before, filter)?,
        )?),
        Command::DiagnosticsClean { maintenance } => Ok(serde_json::to_value(
            diagnostics_store(diagnostics)?.clean(maintenance)?,
        )?),
        Command::DiagnosticsMaintain => {
            diagnostics_store(diagnostics)?.maintain_now()?;
            Ok(Value::Null)
        }
        Command::DiagnosticsExport {
            destination,
            update,
        } => {
            diagnostics_store(diagnostics)?.export(&destination, update.as_ref())?;
            Ok(Value::Null)
        }
        Command::SetHardwareAcceleration { enabled } => {
            forge_core::editor::set_hardware_acceleration(enabled);
            Ok(Value::Null)
        }
        Command::ExportPipelineDraft {
            directory,
            project_id,
            target_id,
            view_id,
            draft,
            destination,
            hardware_acceleration,
            preview_edge,
            scope,
            sample_mode,
            input_port,
        } => {
            forge_core::editor::set_hardware_acceleration(hardware_acceleration);
            let frame = Project::export_editor_canvas_preview(
                &directory,
                project_id,
                target_id,
                if scope {
                    forge_core::editor::PreviewTarget::Scope(view_id, sample_mode)
                } else if let Some(port) = input_port {
                    forge_core::editor::PreviewTarget::Input(view_id, port)
                } else {
                    forge_core::editor::PreviewTarget::View(view_id)
                },
                &draft,
                &destination,
                preview_edge,
            )?;
            Ok(serde_json::to_value(frame)?)
        }
        Command::Create { directory, title } => {
            let project = Project::create(&directory, title)?;
            let view = serde_json::to_value(project.view()?)?;
            *state = Some(project);
            Ok(view)
        }
        Command::CreateIn { parent, title } => {
            let project = Project::create_in(&parent, title)?;
            let view = serde_json::to_value(project.view()?)?;
            *state = Some(project);
            Ok(view)
        }
        Command::Open {
            directory,
            expected_project_id,
        } => {
            let project = Project::open_expected(&directory, expected_project_id)?;
            let view = serde_json::to_value(project.view()?)?;
            *state = Some(project);
            Ok(view)
        }
        Command::DeleteProject {
            directory,
            expected_project_id,
        } => Ok(serde_json::to_value(Project::delete_from_disk(
            &directory,
            expected_project_id,
        )?)?),
        Command::PublishDraft {
            parent,
            title,
            base_revision,
        } => {
            let draft = state.as_ref().ok_or(Error::Invalid("No project is open"))?;
            let project = draft.publish_draft(&parent, title, base_revision)?;
            let view = serde_json::to_value(project.view()?)?;
            *state = Some(project);
            Ok(view)
        }
        Command::Close => {
            *state = None;
            Ok(Value::Null)
        }
        Command::InspectDocumentation { path } => Ok(json!(Project::inspect_documentation(&path)?)),
        Command::RestoreDocumentation {
            path,
            destination,
            source_id,
            trusted_root,
            allow_saved_paths,
            origins,
        } => {
            let project = Project::restore_documentation(
                &path,
                &destination,
                source_id,
                trusted_root,
                allow_saved_paths,
                origins,
            )?;
            let view = serde_json::to_value(project.view_with_editor_outputs(false)?)?;
            *state = Some(project);
            Ok(view)
        }
        Command::RestoreArchive { path, destination } => {
            let project = Project::restore_archive(&path, &destination)?;
            let view = serde_json::to_value(project.view()?)?;
            *state = Some(project);
            Ok(view)
        }
        Command::InspectBackup { path } => {
            Ok(serde_json::to_value(Project::inspect_backup(&path)?)?)
        }
        Command::RestoreBackup {
            path,
            destination,
            archive_sha256,
        } => Ok(serde_json::to_value(Project::restore_backup(
            &path,
            &destination,
            &archive_sha256,
        )?)?),
        Command::MetadataReaderProfiles => {
            Ok(serde_json::to_value(Project::metadata_reader_profiles())?)
        }
        operation => {
            let project = state.as_mut().ok_or(Error::Invalid("No project is open"))?;
            match operation {
                Command::View {
                    render_editor_outputs,
                } => Ok(serde_json::to_value(
                    project.view_with_editor_outputs(render_editor_outputs)?,
                )?),
                Command::VerifyProjectIntegrity => {
                    project.verify_integrity()?;
                    Ok(Value::Null)
                }
                Command::CompactAssets => Ok(serde_json::to_value(project.compact_assets()?)?),
                Command::CreateBackup {
                    destination,
                    base_revision,
                } => Ok(serde_json::to_value(
                    project.create_backup(&destination, base_revision)?,
                )?),
                Command::DocumentationSnapshot {
                    directory,
                    base_revision,
                    origins,
                } => {
                    project.documentation_snapshot(&directory, base_revision, origins)?;
                    Ok(Value::Null)
                }
                Command::LinkInspectionInputs { id } => project.link_inspection_inputs(id),
                Command::RelinkDocumentation { paths, folder } => {
                    let count = project.relink_documentation(&paths, folder)?;
                    Ok(json!({ "count": count, "view": project.view_with_editor_outputs(false)? }))
                }
                Command::ArchiveProject { base_revision } => {
                    Ok(Value::String(project.archive_project(base_revision)?))
                }
                Command::DirectoryList {
                    node_id,
                    folder,
                    metadata_only,
                } => {
                    let listing = if metadata_only {
                        project.browse_directory(node_id, &folder)?
                    } else {
                        project.directory_listing(node_id, &folder)?
                    };
                    Ok(serde_json::to_value(listing)?)
                }
                Command::DirectorySelectionVersion { node_id, entry } => Ok(Value::String(
                    project.directory_selection_version(node_id, &entry)?,
                )),
                Command::DirectoryPreview { node_id, entry } => Ok(serde_json::to_value(
                    project.directory_preview(node_id, &entry)?,
                )?),
                Command::ExportDirectoryVideo {
                    node_id,
                    entry,
                    destination,
                } => {
                    project.export_directory_video(node_id, &entry, &destination)?;
                    Ok(Value::Null)
                }
                Command::DirectoryChange {
                    node_id,
                    base_revision,
                    change,
                } => {
                    project.change_directory(node_id, base_revision, change)?;
                    Ok(Value::Null)
                }
                Command::GitCheck { node_id } => {
                    project.check_git_card(node_id)?;
                    Ok(Value::Null)
                }
                Command::GitRead {
                    node_id,
                    repository,
                } => {
                    project.check_git_card(node_id)?;
                    Ok(serde_json::to_value(git::inspect(&repository)?)?)
                }
                Command::GitDiff {
                    node_id,
                    repository,
                    path,
                    side,
                    revision,
                } => {
                    project.check_git_card(node_id)?;
                    Ok(serde_json::to_value(git::diff(
                        &repository,
                        &path,
                        side,
                        &revision,
                    )?)?)
                }
                Command::GitMutate {
                    node_id,
                    repository,
                    revision,
                    action,
                } => {
                    project.check_git_card(node_id)?;
                    Ok(serde_json::to_value(git::mutate(
                        &repository,
                        &revision,
                        action,
                    )?)?)
                }
                Command::ValidateGraph { request } => {
                    Ok(json!({ "links": project.validate_graph(request)? }))
                }
                Command::Apply { request } => Ok(
                    json!({ "revision": project.apply_with_pdf_extractor(request, pdf_worker::extract)? }),
                ),
                Command::TemplateAssets { nodes } => {
                    Ok(serde_json::to_value(project.template_assets(&nodes)?)?)
                }
                Command::ClipboardAssets { ids } => {
                    Ok(serde_json::to_value(project.clipboard_assets(&ids)?)?)
                }
                Command::WorkflowZip {
                    paths,
                    destination,
                    level,
                } => {
                    forge_core::workflow_zip(&paths, &destination, level, |bytes, total| {
                        observe(CommandProgress::Workflow { bytes, total })
                    })?;
                    Ok(Value::Null)
                }
                Command::ExportLinkedWorkflowFile {
                    target_id,
                    link_id,
                    source_revision,
                    version_id,
                    destination,
                    display_image,
                } => {
                    project.export_linked_workflow_file(
                        target_id,
                        link_id,
                        &source_revision,
                        version_id,
                        &destination,
                        display_image,
                    )?;
                    Ok(Value::Null)
                }
                Command::PublishVerifiedExport {
                    target_id,
                    base_revision,
                    destination,
                    ..
                } => Ok(json!(project.publish_verified_export(
                    target_id,
                    base_revision,
                    &destination,
                    || observe_analysis(AnalysisPhase::Working)
                )?)),
                Command::RenderDatasetCsv { node_id } => {
                    Ok(json!(project.render_dataset_csv(node_id)?))
                }
                Command::LiveEditorInput { id } => {
                    Ok(serde_json::to_value(project.live_editor_input(id)?)?)
                }
                Command::SaveLiveEditorDraft {
                    id,
                    version,
                    recipe,
                } => {
                    project.save_live_editor_draft(id, version, &recipe)?;
                    Ok(Value::Null)
                }
                Command::LiveEditorOutput { id, version, file } => Ok(serde_json::to_value(
                    project.set_live_editor_output(id, version, file)?,
                )?),
                Command::LiveEditorExcerpt { id, version } => Ok(serde_json::to_value(
                    project.live_editor_excerpt(id, version)?,
                )?),
                Command::ExportLiveEditorPhoto {
                    id,
                    version,
                    output_version,
                    destination,
                } => {
                    project.export_live_editor_photo(id, version, output_version, &destination)?;
                    Ok(Value::Null)
                }
                Command::LiveEditorTable { id, version, file } => Ok(serde_json::to_value(
                    project.live_editor_table(id, version, &file)?,
                )?),
                Command::WriteLiveEditorTable {
                    id,
                    version,
                    workbook,
                    edit,
                    destination,
                } => Ok(serde_json::to_value(project.write_live_editor_table(
                    id,
                    version,
                    workbook,
                    edit,
                    &destination,
                )?)?),
                Command::PublishWorkflow {
                    id,
                    operation_id,
                    base_revision,
                    paths,
                    archive_path,
                } => Ok(
                    json!({ "revision": project.publish_workflow(id, operation_id, base_revision, paths, archive_path, |bytes, total| {
                        observe(CommandProgress::Workflow { bytes, total })
                    })? }),
                ),
                Command::CinemaPalette { id } => Ok(serde_json::to_value(
                    project.cinema_palette(id, || Ok(()))?,
                )?),
                Command::ExportCinema { id } => {
                    Ok(json!({ "revision": project.export_cinema(id, || Ok(()))? }))
                }
                Command::UpdateCinema { id, url, action } => {
                    let (revision, journal) = project.update_cinema(id, url, action)?;
                    Ok(json!({ "revision": revision, "journal": journal }))
                }
                Command::ExportClipboardAsset {
                    template,
                    version_id,
                    destination,
                } => {
                    project.export_clipboard_asset(version_id, &destination, template)?;
                    Ok(Value::Null)
                }
                Command::PasteClipboard {
                    template,
                    request,
                    attachments,
                } => Ok(
                    json!({ "revision": project.paste_clipboard(request, attachments, template)? }),
                ),
                Command::ImportAssets {
                    request,
                    gallery_id,
                    scheme_id,
                    dataset_cell,
                } => Ok(serde_json::to_value(project.import_to_with_progress(
                    request,
                    gallery_id,
                    dataset_cell,
                    scheme_id,
                    |progress| observe(CommandProgress::Import(progress)),
                )?)?),
                Command::ImportedAssetSources { known_revision } => Ok(serde_json::to_value(
                    project.imported_asset_sources(known_revision)?,
                )?),
                Command::RefreshImportedAssets { request } => Ok(serde_json::to_value(
                    project.refresh_imported_assets(request)?,
                )?),
                Command::PoolContents { node_id } => project.pool_contents(node_id),
                Command::FileFilterPorts => Ok(serde_json::to_value(project.file_filter_ports()?)?),
                Command::ViewerDetails {
                    node_id,
                    version_id,
                } => project.viewer_details(node_id, version_id),
                Command::ViewerExcerpt {
                    node_id,
                    version_id,
                } => Ok(json!(project.viewer_excerpt(node_id, version_id)?)),
                Command::ViewerTable {
                    node_id,
                    version_id,
                    sheet,
                    row,
                    column,
                } => Ok(serde_json::to_value(
                    project.viewer_table(node_id, version_id, sheet, row, column)?,
                )?),
                Command::OfficePages {
                    node_id,
                    version_id,
                } => Ok(json!(project.office_pages(node_id, version_id)?)),
                Command::ExportViewerAsset {
                    node_id,
                    version_id,
                    destination,
                    as_image,
                } => {
                    project.export_viewer_asset(node_id, version_id, &destination, as_image)?;
                    Ok(json!(null))
                }
                Command::GalleryPage {
                    node_id,
                    source_revision,
                    offset,
                    limit,
                    include_image_dimensions,
                } => Ok(serde_json::to_value(if include_image_dimensions {
                    project.gallery_layout_page(
                        node_id,
                        source_revision.as_deref(),
                        offset,
                        limit,
                    )?
                } else {
                    project.gallery_page(node_id, source_revision.as_deref(), offset, limit)?
                })?),
                Command::GalleryPreview {
                    node_id,
                    source_revision,
                    version_id,
                    thumbnail_edge,
                } => Ok(serde_json::to_value(if let Some(edge) = thumbnail_edge {
                    project.gallery_thumbnail(node_id, &source_revision, version_id, edge)?
                } else {
                    project.gallery_preview(node_id, &source_revision, version_id)?
                })?),
                Command::ExportGalleryVideo {
                    node_id,
                    source_revision,
                    version_id,
                    destination,
                } => {
                    project.export_gallery_video(
                        node_id,
                        &source_revision,
                        version_id,
                        &destination,
                    )?;
                    Ok(Value::Null)
                }
                Command::ExportGalleryImage {
                    node_id,
                    source_revision,
                    version_id,
                    destination,
                } => {
                    project.export_gallery_image(
                        node_id,
                        &source_revision,
                        version_id,
                        &destination,
                    )?;
                    Ok(Value::Null)
                }
                Command::LinkedAssets {
                    target_id,
                    link_id,
                    source_revision,
                    offset,
                    limit,
                } => Ok(serde_json::to_value(project.linked_assets(
                    target_id,
                    link_id,
                    source_revision.as_deref(),
                    offset,
                    limit,
                )?)?),
                Command::ConverterInputFormats { target_id } => Ok(serde_json::to_value(
                    project.converter_input_formats(target_id)?,
                )?),
                Command::DocumentaryFiles {
                    target_id,
                    source_revision,
                    offset,
                    limit,
                } => Ok(serde_json::to_value(project.documentary_files(
                    target_id,
                    source_revision.as_deref(),
                    offset,
                    limit,
                )?)?),
                Command::DocumentaryPreview {
                    target_id,
                    source_revision,
                    version_id,
                } => Ok(serde_json::to_value(project.documentary_preview(
                    target_id,
                    &source_revision,
                    version_id,
                )?)?),
                Command::LinkedText {
                    target_id,
                    link_id,
                    source_revision,
                } => Ok(serde_json::to_value(project.linked_text(
                    target_id,
                    link_id,
                    source_revision.as_deref(),
                )?)?),
                Command::ResearchStatus { target_id } => {
                    Ok(serde_json::to_value(project.research_status(target_id)?)?)
                }
                Command::ResearchTranscription {
                    request,
                    destination,
                    ..
                } => Ok(serde_json::to_value(project.research_transcription(
                    &request,
                    destination.as_deref(),
                    || observe_analysis(AnalysisPhase::Working),
                )?)?),
                Command::ModelContext { request } => {
                    Ok(serde_json::to_value(project.model_context(request)?)?)
                }
                Command::ResearchPreview {
                    target_id,
                    source_id,
                    revision,
                } => Ok(serde_json::to_value(
                    project.research_preview(target_id, source_id, &revision)?,
                )?),
                Command::ExportResearchAudio {
                    project_id,
                    target_id,
                    source_id,
                    revision,
                    destination,
                } => {
                    project.export_research_audio(
                        project_id,
                        target_id,
                        source_id,
                        &revision,
                        &destination,
                    )?;
                    Ok(Value::Null)
                }
                Command::ChecklistCompletions {
                    node_id,
                    source_revision,
                    offset,
                    limit,
                } => Ok(serde_json::to_value(project.checklist_completions(
                    node_id,
                    source_revision.as_deref(),
                    offset,
                    limit,
                )?)?),
                Command::DatasetRead { path } => {
                    if path
                        .extension()
                        .and_then(|part| part.to_str())
                        .is_some_and(|extension| extension.eq_ignore_ascii_case("xlsx"))
                    {
                        Ok(serde_json::to_value(forge_core::dataset::read_xlsx(
                            &path,
                        )?)?)
                    } else {
                        Ok(serde_json::to_value(forge_core::dataset::read_input(
                            &path,
                        )?)?)
                    }
                }
                Command::DatasetPreview { text, options } => Ok(serde_json::to_value(
                    forge_core::dataset::preview(&text, &options),
                )?),
                Command::DatasetPage { node_id, query } => Ok(serde_json::to_value(
                    project.dataset_page(node_id, &query)?,
                )?),
                Command::DatasetWorkbook { node_id } => {
                    let (source_revision, workbook) = project.dataset_workbook(node_id)?;
                    Ok(json!({ "sourceRevision": source_revision, "workbook": workbook }))
                }
                Command::LinkedDataset {
                    target_id,
                    link_id,
                    source_revision,
                } => {
                    let (revision, workbook) =
                        project.linked_dataset(target_id, link_id, source_revision.as_deref())?;
                    Ok(json!({ "sourceRevision": revision, "workbook": workbook }))
                }
                Command::ExportWorkbook {
                    node_id,
                    source_revision,
                    sheet,
                    destination,
                } => {
                    project.export_workbook(node_id, &source_revision, sheet, &destination)?;
                    Ok(Value::Null)
                }
                Command::DatasetAttachmentPreview { cell, version_id } => Ok(serde_json::to_value(
                    project.dataset_attachment_preview(&cell, version_id)?,
                )?),
                Command::ExportDatasetAttachment {
                    cell,
                    version_id,
                    destination,
                } => {
                    project.export_dataset_attachment(&cell, version_id, &destination)?;
                    Ok(Value::Null)
                }
                Command::DatasetExport {
                    node_id,
                    source_revision,
                    delimiter,
                    destination,
                } => {
                    project.export_dataset(node_id, &source_revision, delimiter, &destination)?;
                    Ok(Value::Null)
                }
                Command::SchemeRead { path } => Ok(serde_json::to_value(
                    forge_core::scheme::read_input(&path)?,
                )?),
                Command::SchemeGraph {
                    node_id,
                    source_revision,
                } => Ok(serde_json::to_value(
                    project.scheme_graph(node_id, source_revision.as_deref())?,
                )?),
                Command::SchemeExport {
                    node_id,
                    base_revision,
                    destination,
                } => {
                    project.export_scheme(node_id, base_revision, &destination)?;
                    Ok(Value::Null)
                }
                Command::RunPalette { request } => Ok(serde_json::to_value(
                    project.run_palette(&request, observe_analysis)?,
                )?),
                Command::PaletteStatus { target_id } => {
                    Ok(serde_json::to_value(project.palette_status(target_id)?)?)
                }
                Command::PaletteHistory { target_id, before } => Ok(serde_json::to_value(
                    project.palette_history(target_id, before)?,
                )?),
                Command::PaletteFiles {
                    target_id,
                    result_id,
                    offset,
                    limit,
                } => Ok(serde_json::to_value(
                    project.palette_files(target_id, result_id, offset, limit)?,
                )?),
                Command::RunMetadata { request } => Ok(serde_json::to_value(
                    project.run_metadata(&request, observe_analysis)?,
                )?),
                Command::MetadataCleanerStatus { target_id } => Ok(serde_json::to_value(
                    project.metadata_cleaner_status(target_id)?,
                )?),
                Command::RedactionInputs { target_id } => {
                    Ok(serde_json::to_value(project.redaction_inputs(target_id)?)?)
                }
                Command::RedactionPreview {
                    target_id,
                    source_version,
                    regions,
                } => Ok(serde_json::to_value(project.redaction_preview(
                    target_id,
                    source_version,
                    regions,
                )?)?),
                Command::EditRedactionDraft {
                    target_id,
                    source_version,
                    page,
                    binding,
                    revision,
                    action,
                    draft_mode,
                } => Ok(serde_json::to_value(project.edit_redaction_draft(
                    target_id,
                    source_version,
                    RedactionDraftEdit {
                        page,
                        binding: &binding,
                        revision: &revision,
                        action,
                        draft_mode,
                    },
                )?)?),
                Command::CopyRedactionMask {
                    target_id,
                    source_version,
                    request,
                    rendered,
                } => Ok(serde_json::to_value(project.copy_redaction_mask(
                    target_id,
                    source_version,
                    request,
                    rendered,
                )?)?),
                Command::ApproveRedaction {
                    target_id,
                    source_version,
                    regions,
                    approval_token,
                    context_reviewed,
                } => {
                    project.approve_redaction(
                        target_id,
                        source_version,
                        regions,
                        &approval_token,
                        context_reviewed,
                    )?;
                    Ok(json!({}))
                }
                Command::RevokeRedaction {
                    target_id,
                    source_version,
                } => Ok(json!({ "warning": project.revoke_redaction(target_id, source_version)? })),
                Command::StageRedactionDocument {
                    target_id,
                    source_version,
                    destination,
                } => Ok(json!(project.stage_redaction_document(
                    target_id,
                    source_version,
                    &destination
                )?)),
                Command::ReviewRedactionPdf {
                    target_id,
                    source_version,
                    regions,
                    render,
                    original_raster,
                    approval_token,
                } => Ok(serde_json::to_value(project.review_redaction_pdf(
                    target_id,
                    source_version,
                    regions,
                    render,
                    original_raster.as_deref(),
                    approval_token.as_deref(),
                )?)?),
                Command::RevokeRedactionPdfPage {
                    target_id,
                    source_version,
                    page,
                } => Ok(
                    json!({ "warning": project.revoke_redaction_pdf_page(target_id, source_version, page)? }),
                ),
                Command::PdfRedactionWork {
                    target_id,
                    source_version,
                } => Ok(json!(
                    project.pdf_redaction_work(target_id, source_version)?
                )),
                Command::BeginDraftRedaction { target_id, run_id } => Ok(serde_json::to_value(
                    project.begin_draft_redaction(target_id, run_id)?,
                )?),
                Command::CheckDraftRedactionPage {
                    target_id,
                    run_id,
                    source_version,
                    render,
                    original_raster,
                } => Ok(serde_json::to_value(project.check_draft_redaction_page(
                    target_id,
                    run_id,
                    source_version,
                    render,
                    &original_raster,
                )?)?),
                Command::DiscardDraftRedaction { target_id, run_id } => {
                    project.discard_draft_redaction(target_id, run_id);
                    Ok(json!({}))
                }
                Command::RunRedaction {
                    target_id,
                    operation_id,
                    pdfs,
                    use_drafts,
                } => Ok(
                    json!({"count": project.run_redaction(target_id, operation_id, pdfs.as_ref(), use_drafts, |bytes, total| {
                    observe_analysis(if bytes == total { AnalysisPhase::Committing } else { AnalysisPhase::Working })?;
                    observe(CommandProgress::Workflow { bytes, total })
                })?}),
                ),
                Command::SemanticReview { target_id } => project.semantic_review(target_id),
                Command::SemanticVisualInputs { target_id } => {
                    Ok(json!(project.semantic_visual_inputs(target_id)?))
                }
                Command::StageSemanticVisual {
                    target_id,
                    source_version,
                    destination,
                } => Ok(json!(project.stage_semantic_visual(
                    target_id,
                    source_version,
                    &destination
                )?)),
                Command::RecordSemanticVisual {
                    target_id,
                    source_version,
                    result,
                } => {
                    project.record_semantic_visual(target_id, source_version, result)?;
                    Ok(json!({}))
                }
                Command::SemanticVisualProof {
                    target_id,
                    source_version,
                    page,
                } => project.semantic_visual_proof(target_id, source_version, page),
                Command::MarkSemanticVisualViewed {
                    target_id,
                    source_version,
                    page,
                    sha256,
                } => {
                    project.mark_semantic_visual_viewed(
                        target_id,
                        source_version,
                        page,
                        &sha256,
                    )?;
                    Ok(json!({}))
                }
                Command::ReviewSemanticRaster {
                    target_id,
                    snapshot,
                    render,
                    approval_token,
                    risk_accepted,
                } => project.review_semantic_raster(
                    target_id,
                    &snapshot,
                    render,
                    approval_token.as_deref(),
                    risk_accepted,
                ),
                Command::RevokeSemanticApproval { target_id } => {
                    project.revoke_semantic_approval(target_id)?;
                    Ok(json!({}))
                }
                Command::SemanticReleaseWork {
                    target_id,
                    from_signal,
                } => project.semantic_release_work(target_id, from_signal),
                Command::RunSemanticRelease {
                    target_id,
                    operation_id,
                    prepared,
                    signal_snapshot,
                } => {
                    project.run_semantic_release(
                        target_id,
                        operation_id,
                        prepared,
                        signal_snapshot.as_deref(),
                        || observe_analysis(AnalysisPhase::Working),
                    )?;
                    Ok(json!({"count": 1}))
                }
                Command::StageCleanerSvg {
                    target_id,
                    source_version,
                    destination,
                } => project.stage_cleaner_svg(target_id, source_version, &destination),
                Command::StageCleanerTiff {
                    target_id,
                    source_version,
                    destination,
                } => project.stage_cleaner_tiff(target_id, source_version, &destination),
                Command::StageCleanerRasterSequence {
                    target_id,
                    source_version,
                    destination,
                } => project.stage_cleaner_raster_sequence(target_id, source_version, &destination),
                Command::StageCleanerDocument {
                    target_id,
                    source_version,
                    destination,
                } => project.stage_cleaner_document(target_id, source_version, &destination),
                Command::StageCleanerArchive {
                    target_id,
                    source_version,
                    destination,
                } => project.stage_cleaner_archive(target_id, source_version, &destination),
                Command::RunMetadataCleaner {
                    target_id,
                    operation_id,
                    prepared_rasters,
                    prepared_archives,
                } => Ok(serde_json::to_value(
                    project.run_metadata_cleaner_with_archives(
                        target_id,
                        operation_id,
                        prepared_rasters.as_ref(),
                        prepared_archives.as_ref(),
                        |bytes, total| {
                            observe_analysis(AnalysisPhase::Working)?;
                            observe(CommandProgress::Workflow { bytes, total })
                        },
                    )?,
                )?),
                Command::MetadataStatus { target_id } => {
                    Ok(serde_json::to_value(project.metadata_status(target_id)?)?)
                }
                Command::MetadataHistory { target_id, before } => Ok(serde_json::to_value(
                    project.metadata_history(target_id, before)?,
                )?),
                Command::MetadataFiles {
                    target_id,
                    result_id,
                    offset,
                    limit,
                } => Ok(serde_json::to_value(
                    project.metadata_files(target_id, result_id, offset, limit)?,
                )?),
                Command::MetadataPreview {
                    target_id,
                    result_id,
                    version_id,
                    embedded,
                } => Ok(serde_json::to_value(project.metadata_preview(
                    target_id, result_id, version_id, embedded,
                )?)?),
                Command::MetadataComparisonPreview {
                    target_id,
                    result_id,
                    version_id,
                    file_sha256,
                    side,
                } => Ok(serde_json::to_value(project.metadata_comparison_preview(
                    target_id,
                    result_id,
                    version_id,
                    &file_sha256,
                    side,
                )?)?),
                Command::MetadataLocation {
                    target_id,
                    result_id,
                    version_id,
                } => Ok(serde_json::to_value(
                    project.metadata_location(target_id, result_id, version_id)?,
                )?),
                Command::MetadataDeep {
                    target_id,
                    result_id,
                    version_id,
                } => Ok(serde_json::to_value(
                    project.metadata_deep(target_id, result_id, version_id)?,
                )?),
                Command::MetadataProtectedTag {
                    target_id,
                    result_id,
                    version_id,
                    file_sha256,
                    reader,
                    key,
                } => Ok(serde_json::to_value(project.metadata_protected_tag(
                    target_id,
                    result_id,
                    version_id,
                    &file_sha256,
                    &reader,
                    &key,
                )?)?),
                Command::MetadataForensic {
                    target_id,
                    result_id,
                    version_id,
                } => Ok(serde_json::to_value(
                    project.metadata_forensic(target_id, result_id, version_id)?,
                )?),
                Command::MetadataReport {
                    target_id,
                    result_id,
                    version_id,
                    report_kind,
                    staged,
                    expected_readers,
                } => Ok(serde_json::to_value(project.metadata_report(
                    target_id,
                    result_id,
                    version_id,
                    &report_kind,
                    staged.as_deref(),
                    expected_readers.as_deref(),
                )?)?),
                Command::MetadataPublicReport {
                    target_id,
                    result_id,
                    version_id,
                    report_kind,
                } => project.metadata_public_report(target_id, result_id, version_id, &report_kind),
                Command::MetadataSemantic {
                    target_id,
                    result_id,
                    version_id,
                    destination,
                } => Ok(serde_json::to_value(project.metadata_semantic(
                    target_id,
                    result_id,
                    version_id,
                    destination.as_deref(),
                )?)?),
                Command::MetadataVideoSource {
                    target_id,
                    result_id,
                    version_id,
                    destination,
                    ..
                } => Ok(serde_json::to_value(project.metadata_video_source(
                    target_id,
                    result_id,
                    version_id,
                    &destination,
                    || observe_analysis(AnalysisPhase::Working),
                )?)?),
                Command::MetadataExportRecovered {
                    target_id,
                    result_id,
                    version_id,
                    resource_id,
                    destination,
                } => {
                    project.metadata_export_recovered(
                        target_id,
                        result_id,
                        version_id,
                        &resource_id,
                        &destination,
                    )?;
                    Ok(Value::Null)
                }
                Command::MetadataExportArtifact {
                    target_id,
                    result_id,
                    version_id,
                    artifact_id,
                    destination,
                } => {
                    project.metadata_export_artifact(
                        target_id,
                        result_id,
                        version_id,
                        &artifact_id,
                        &destination,
                    )?;
                    Ok(Value::Null)
                }
                Command::MetadataImportAsset {
                    target_id,
                    result_id,
                    version_id,
                } => Ok(serde_json::to_value(
                    project.metadata_import_asset(target_id, result_id, version_id)?,
                )?),
                Command::ComparisonChoices {
                    target_id,
                    link_id,
                    source_revision,
                    offset,
                    limit,
                } => Ok(serde_json::to_value(project.comparison_choices(
                    target_id,
                    link_id,
                    source_revision.as_deref(),
                    offset,
                    limit,
                )?)?),
                Command::ComparisonMedia { target_id, link_id } => Ok(serde_json::to_value(
                    project.comparison_media(target_id, link_id)?,
                )?),
                Command::ComparisonThumbnail { selection } => Ok(serde_json::to_value(
                    project.comparison_thumbnail(&selection)?,
                )?),
                Command::ExportComparisonMedia {
                    selection,
                    destination,
                } => {
                    project.export_comparison_media(&selection, &destination)?;
                    Ok(Value::Null)
                }
                Command::RunComparison { request } => Ok(serde_json::to_value(
                    project.run_comparison_with_pdf_extractor(
                        &request,
                        observe_analysis,
                        pdf_worker::extract_with_checkpoint,
                    )?,
                )?),
                Command::EditorPreview { request } => Ok(serde_json::to_value(
                    project.editor_preview(&request, observe_analysis)?,
                )?),
                Command::EditorExport { request } => Ok(serde_json::to_value(
                    project.editor_export(&request, observe_analysis)?,
                )?),
                Command::ExportPipelineScopePixels {
                    target_id,
                    scope_id,
                    sample_mode,
                    destination,
                } => {
                    project.export_pipeline_scope_pixels(
                        target_id,
                        scope_id,
                        &destination,
                        sample_mode,
                    )?;
                    Ok(Value::Null)
                }
                Command::ExportEditorCanvasImage {
                    target_id,
                    view_id,
                    destination,
                } => {
                    project.export_editor_canvas_image(target_id, view_id, &destination)?;
                    Ok(Value::Null)
                }
                Command::RunPipelineBatch {
                    id,
                    operation_id,
                    base_revision,
                } => Ok(
                    json!({ "revision": project.run_pipeline_batch(id, operation_id, base_revision)? }),
                ),
                Command::PipelineSourceInfo {
                    node_id,
                    version_id,
                } => project.pipeline_source_info(node_id, version_id),
                Command::EditorImageDimensions {
                    node_id,
                    version_id,
                } => Ok(json!(project.editor_image_dimensions(node_id, version_id)?)),
                Command::EditorFonts => {
                    Ok(serde_json::to_value(forge_core::editor::font_catalog())?)
                }
                Command::EditorCorrectorScopes {
                    target_id,
                    corrector_id,
                } => Ok(serde_json::to_value(
                    project.editor_corrector_scopes(target_id, corrector_id)?,
                )?),
                Command::EditorCurvesInput {
                    target_id,
                    curves_id,
                    color_space,
                    at,
                } => Ok(serde_json::to_value(project.editor_curves_input(
                    target_id,
                    curves_id,
                    color_space,
                    at,
                )?)?),
                Command::ComparisonStatus { target_id } => {
                    Ok(serde_json::to_value(project.comparison_status(target_id)?)?)
                }
                Command::ComparisonHistory { target_id, before } => Ok(serde_json::to_value(
                    project.comparison_history(target_id, before)?,
                )?),
                Command::ComparisonLines {
                    target_id,
                    result_id,
                    offset,
                    limit,
                } => Ok(serde_json::to_value(
                    project.comparison_lines(target_id, result_id, offset, limit)?,
                )?),
                Command::ComparisonPreview {
                    target_id,
                    result_id,
                    side,
                } => Ok(serde_json::to_value(
                    project.comparison_preview(target_id, result_id, side)?,
                )?),
                Command::ReplaceAsset { request } => {
                    Ok(json!({ "revision": project.replace_asset(request)? }))
                }
                Command::ImportEditedDocument { request } => {
                    Ok(json!({ "revision": project.import_edited_document(request)? }))
                }
                Command::ReadAssetText {
                    node_id,
                    version_id,
                } => Ok(Value::String(project.read_asset_text(node_id, version_id)?)),
                Command::EditTextAsset { request } => {
                    Ok(json!({ "revision": project.edit_text_asset(request)? }))
                }
                Command::AssetDetails {
                    node_id,
                    version_id,
                } => Ok(serde_json::to_value(
                    project.asset_details(node_id, version_id)?,
                )?),
                Command::PreviewAsset {
                    node_id,
                    version_id,
                } => Ok(serde_json::to_value(
                    project.preview_asset(node_id, version_id)?,
                )?),
                Command::ExportScopePixels {
                    node_id,
                    version_id,
                    sample_mode,
                    destination,
                } => {
                    project.export_scope_pixels(node_id, version_id, &destination, sample_mode)?;
                    Ok(Value::Null)
                }
                Command::ExportAsset {
                    node_id,
                    version_id,
                    destination,
                } => {
                    project.export_asset(node_id, version_id, &destination)?;
                    Ok(Value::Null)
                }
                Command::SaveViewport { viewport, node_id } => {
                    match node_id {
                        Some(id) => project.save_plain_viewport(id, viewport)?,
                        None => project.save_viewport(viewport)?,
                    }
                    Ok(Value::Null)
                }
                Command::PlainViewport { node_id } => {
                    Ok(serde_json::to_value(project.plain_viewport(node_id)?)?)
                }
                Command::History { before, limit } => {
                    Ok(serde_json::to_value(project.revisions(before, limit)?)?)
                }
                Command::SetHardwareAcceleration { .. }
                | Command::ExportPipelineDraft { .. }
                | Command::Open { .. }
                | Command::DeleteProject { .. }
                | Command::Create { .. }
                | Command::CreateIn { .. }
                | Command::PublishDraft { .. }
                | Command::Close
                | Command::InspectDocumentation { .. }
                | Command::RestoreDocumentation { .. }
                | Command::RestoreArchive { .. }
                | Command::InspectBackup { .. }
                | Command::RestoreBackup { .. }
                | Command::MetadataReaderProfiles
                | Command::DiagnosticsOpen { .. }
                | Command::DiagnosticsRecord { .. }
                | Command::DiagnosticsPage { .. }
                | Command::DiagnosticsClean { .. }
                | Command::DiagnosticsMaintain
                | Command::DiagnosticsExport { .. }
                | Command::SettingsOpen { .. }
                | Command::SettingsRead
                | Command::SettingsSave { .. }
                | Command::SettingsBackupExport { .. }
                | Command::SettingsBackupInspect { .. }
                | Command::SettingsBackupRestore { .. } => unreachable!(),
            }
        }
    }
}

fn diagnostics_store(store: &mut Option<Diagnostics>) -> Result<&mut Diagnostics> {
    store.as_mut().ok_or(Error::Link(
        "LOGS_UNAVAILABLE",
        "Forge diagnostics are unavailable",
    ))
}

fn settings_store(store: &mut Option<ProfileSettings>) -> Result<&mut ProfileSettings> {
    store.as_mut().ok_or(Error::Link(
        "SETTINGS_UNAVAILABLE",
        "Forge settings are unavailable",
    ))
}

fn read_input(sender: &SyncSender<io::Result<CoreEvent>>) -> io::Result<()> {
    let mut input = io::stdin().lock();
    let mut line = Vec::new();
    let mut operations = HashMap::<(bool, Uuid), Weak<AtomicU8>>::new();
    loop {
        line.clear();
        let count = (&mut input)
            .take((MAX_LINE + 1) as u64)
            .read_until(b'\n', &mut line)?;
        if count == 0 {
            return Ok(());
        }
        if count > MAX_LINE {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Forge input limit exceeded",
            ));
        }
        operations.retain(|_, state| state.strong_count() > 0);
        let incoming = match serde_json::from_slice::<InputFrame>(&line) {
            Ok(InputFrame::Request(request)) => {
                let operation_id = match &request.command {
                    Command::ImportAssets { request, .. } => Some((false, request.operation_id)),
                    Command::RunPalette { request } => Some((true, request.operation_id)),
                    Command::RunMetadata { request } => Some((true, request.operation_id)),
                    Command::RunMetadataCleaner { operation_id, .. } => Some((true, *operation_id)),
                    Command::RunRedaction { operation_id, .. } => Some((true, *operation_id)),
                    Command::RunSemanticRelease { operation_id, .. } => Some((true, *operation_id)),
                    Command::PublishVerifiedExport { operation_id, .. } => {
                        Some((true, *operation_id))
                    }
                    Command::MetadataVideoSource { operation_id, .. } => {
                        Some((true, *operation_id))
                    }
                    Command::RunComparison { request } => Some((true, request.operation_id)),
                    Command::EditorPreview { request } => Some((true, request.operation_id)),
                    Command::EditorExport { request } => Some((true, request.operation_id)),
                    Command::ResearchTranscription {
                        operation_id: Some(id),
                        ..
                    } => Some((true, *id)),
                    _ => None,
                };
                let operation_state = operation_id.map(|key| {
                    let entry = operations.entry(key).or_default();
                    let state = entry
                        .upgrade()
                        .unwrap_or_else(|| Arc::new(AtomicU8::new(RUNNING)));
                    *entry = Arc::downgrade(&state);
                    state
                });
                Some(Incoming {
                    request,
                    operation_state,
                })
            }
            Ok(InputFrame::Cancel(cancel)) => {
                let key = match cancel {
                    Cancel::Import(id) => (false, id),
                    Cancel::Analysis(id) => (true, id),
                };
                if let Some(state) = operations.get(&key).and_then(Weak::upgrade) {
                    let _ = state.compare_exchange(
                        RUNNING,
                        CANCELED,
                        Ordering::AcqRel,
                        Ordering::Acquire,
                    );
                }
                continue;
            }
            Err(_) => None,
        };
        if sender.send(Ok(CoreEvent::Input(incoming))).is_err() {
            return Ok(());
        }
    }
}

fn write_frame(output: &mut impl Write, frame: &impl Serialize) -> io::Result<()> {
    serde_json::to_writer(&mut *output, frame)?;
    output.write_all(b"\n")?;
    output.flush()
}

fn send_command_progress(
    id: u64,
    state: &AtomicU8,
    mut emit: impl FnMut(Value) -> io::Result<()>,
) -> impl FnMut(CommandProgress) -> Result<()> {
    let mut last = None;
    let mut sent_at = Instant::now();
    move |progress| {
        let progress = match progress {
            CommandProgress::Import(progress) => progress,
            CommandProgress::Workflow { bytes, total } => {
                if bytes == 0 || bytes == total || sent_at.elapsed() >= Duration::from_millis(150) {
                    emit(json!({ "id": id, "progress": { "bytes": bytes, "total": total } }))?;
                    sent_at = Instant::now();
                }
                return Ok(());
            }
        };
        if matches!(progress, ImportProgress::Committing { .. }) {
            // The competing successful CAS defines whether this batch will roll back or commit.
            // A repeated request with the same ID may already be committing.
            if state.compare_exchange(RUNNING, COMMITTING, Ordering::AcqRel, Ordering::Acquire)
                == Err(CANCELED)
            {
                return Err(Error::ImportCanceled);
            }
        } else if state.load(Ordering::Acquire) == CANCELED {
            return Err(Error::ImportCanceled);
        }
        let milestone = match (last, progress) {
            (
                Some(ImportProgress::Copying {
                    file_index: previous,
                    bytes,
                    file_bytes: size,
                    ..
                }),
                ImportProgress::Copying {
                    file_index,
                    bytes: current,
                    file_bytes,
                    ..
                },
            ) => previous != file_index || size != file_bytes || bytes == 0 && current > 0,
            _ => true,
        };
        if milestone || sent_at.elapsed() >= Duration::from_millis(75) {
            emit(json!({ "id": id, "progress": progress })).map_err(|_| Error::ImportCanceled)?;
            sent_at = Instant::now();
            last = Some(progress);
        }
        Ok(())
    }
}

fn check_analysis(state: &AtomicU8, phase: AnalysisPhase) -> Result<()> {
    let canceled = match phase {
        AnalysisPhase::Working => state.load(Ordering::Acquire) == CANCELED,
        AnalysisPhase::Committing => {
            state.compare_exchange(RUNNING, COMMITTING, Ordering::AcqRel, Ordering::Acquire)
                == Err(CANCELED)
        }
    };
    if canceled {
        Err(Error::AnalysisCanceled)
    } else {
        Ok(())
    }
}

fn default_enabled() -> bool {
    true
}

fn main() -> io::Result<()> {
    let mut worker_args = std::env::args_os().skip(1);
    let worker = worker_args.next();
    if worker.as_deref() == Some(std::ffi::OsStr::new("--render-privacy-raster")) {
        return forge_core::run_raster_redaction_worker(
            worker_args
                .next()
                .as_deref()
                .and_then(std::ffi::OsStr::to_str),
            io::stdin().lock(),
            io::BufWriter::new(io::stdout().lock()),
        );
    }
    if worker.as_deref() == Some(std::ffi::OsStr::new(privacy_png_worker::ARGUMENT)) {
        return privacy_png_worker::run(worker_args);
    }
    if worker.as_deref() == Some(std::ffi::OsStr::new(privacy_png_comparison::ARGUMENT)) {
        return privacy_png_comparison::run(worker_args);
    }
    if worker.as_deref() == Some(std::ffi::OsStr::new(privacy_apng_worker::ARGUMENT)) {
        return privacy_apng_worker::run(worker_args);
    }
    if worker.as_deref() == Some(std::ffi::OsStr::new(privacy_pdf_worker::ARGUMENT)) {
        return privacy_pdf_worker::run(worker_args);
    }
    if worker.as_deref() == Some(std::ffi::OsStr::new("--check-privacy-pdf-source")) {
        return forge_core::run_privacy_pdf_source_worker(io::stdin().lock(), io::stdout().lock());
    }
    if worker.as_deref() == Some(std::ffi::OsStr::new(privacy_glb_worker::ARGUMENT)) {
        return privacy_glb_worker::run(worker_args);
    }
    if worker.as_deref() == Some(std::ffi::OsStr::new(privacy_av_worker::ARGUMENT)) {
        return privacy_av_worker::run(worker_args);
    }
    if worker.as_deref() == Some(std::ffi::OsStr::new(privacy_zip_worker::ARGUMENT)) {
        return privacy_zip_worker::run(worker_args);
    }
    #[cfg(windows)]
    if let Some(result) = project_usage::command(std::env::args_os().skip(1)) {
        return result;
    }
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new(pdf_worker::ARGUMENT)) {
        return pdf_worker::run();
    }
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new(pdf_worker::METADATA_ARGUMENT))
    {
        return pdf_worker::inspect_metadata();
    }
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new("--inspect-pdf-structure"))
    {
        return pdf_worker::inspect_structure();
    }
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--inspect-pdf-exposure"))
    {
        return pdf_worker::inspect_exposure();
    }
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new(pdf_worker::CLEAN_ARGUMENT))
    {
        return pdf_worker::clean_metadata(false);
    }
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new(pdf_worker::CLEAN_FULL_ARGUMENT))
    {
        return pdf_worker::clean_metadata(true);
    }
    #[cfg(windows)]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--open-with")) {
        std::process::exit(open_with::run());
    }

    let (sender, receiver) = mpsc::sync_channel(8);
    let input = sender.clone();
    std::thread::spawn(move || {
        let event = read_input(&input).map(|()| CoreEvent::End);
        let _ = input.send(event);
    });
    let mut output = io::BufWriter::new(io::stdout().lock());
    let mut project: Option<Project> = None;
    let mut diagnostics = None;
    let mut settings = None;
    let mut deferred = VecDeque::new();
    let mut importing = false;
    let mut input_open = true;
    loop {
        let event = if let Some(next) = (!importing).then(|| deferred.pop_front()).flatten() {
            CoreEvent::Input(Some(next))
        } else if !input_open && !importing {
            break;
        } else {
            match receiver.recv() {
                Ok(event) => event?,
                Err(_) => break,
            }
        };
        let incoming = match event {
            CoreEvent::Input(Some(incoming)) => incoming,
            CoreEvent::Input(None) => {
                write_frame(
                    &mut output,
                    &Response {
                        id: None,
                        result: None,
                        error: Some(CommandError {
                            code: "INVALID_INPUT",
                            message: "Malformed Forge command".into(),
                            current_revision: None,
                        }),
                    },
                )?;
                continue;
            }
            CoreEvent::End => {
                input_open = false;
                continue;
            }
            CoreEvent::ImportProgress(frame) => {
                write_frame(&mut output, &frame)?;
                continue;
            }
            CoreEvent::ImportFinished(response) => {
                importing = false;
                write_frame(&mut output, &response)?;
                continue;
            }
        };
        if importing && !read_during_import(&incoming.request.command) {
            if deferred.len() < 32 {
                deferred.push_back(incoming);
            } else {
                let response = command_response(
                    incoming.request.id,
                    Err(Error::Link(
                        "PROJECT_BUSY",
                        "Wait for the current import to finish before adding more writes",
                    )),
                );
                write_frame(&mut output, &response)?;
            }
            continue;
        }
        let Incoming {
            request,
            operation_state,
        } = incoming;
        let request = *request;
        if matches!(request.command, Command::ImportAssets { .. })
            && let Some(current) = &project
        {
            let worker = match current.import_worker() {
                Ok(worker) => worker,
                Err(error) => {
                    write_frame(&mut output, &command_response(request.id, Err(error)))?;
                    continue;
                }
            };
            let events = sender.clone();
            let id = request.id;
            let started = std::thread::Builder::new()
                .name("forge-import".to_owned())
                .spawn(move || {
                    let fallback = AtomicU8::new(RUNNING);
                    let control = operation_state.as_deref().unwrap_or(&fallback);
                    let observer = send_command_progress(id, control, |frame| {
                        events
                            .send(Ok(CoreEvent::ImportProgress(frame)))
                            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))
                    });
                    let result = execute(
                        &mut Some(worker),
                        &mut None,
                        &mut None,
                        request.command,
                        observer,
                        |phase| check_analysis(control, phase),
                    );
                    let _ =
                        events.send(Ok(CoreEvent::ImportFinished(command_response(id, result))));
                });
            match started {
                Ok(_) => importing = true,
                Err(error) => write_frame(&mut output, &command_response(id, Err(error.into())))?,
            }
            continue;
        }
        let fallback = AtomicU8::new(RUNNING);
        let control = operation_state.as_deref().unwrap_or(&fallback);
        let observer = send_command_progress(request.id, control, |frame| {
            write_frame(&mut output, &frame)
        });
        let result = execute(
            &mut project,
            &mut diagnostics,
            &mut settings,
            request.command,
            observer,
            |phase| check_analysis(control, phase),
        );
        write_frame(&mut output, &command_response(request.id, result))?;
    }
    Ok(())
}

fn command_response(id: u64, result: Result<Value>) -> Response {
    match result {
        Ok(value) => Response {
            id: Some(id),
            result: Some(value),
            error: None,
        },
        Err(error) => {
            let current_revision = match &error {
                Error::StaleRevision { current } => Some(*current),
                _ => None,
            };
            Response {
                id: Some(id),
                result: None,
                error: Some(CommandError {
                    code: error.code(),
                    message: error.to_string(),
                    current_revision,
                }),
            }
        }
    }
}

fn read_during_import(command: &Command) -> bool {
    matches!(
        command,
        Command::View { .. }
            | Command::PlainViewport { .. }
            | Command::History { .. }
            | Command::DirectoryList { .. }
            | Command::DirectoryPreview { .. }
            | Command::DirectorySelectionVersion { .. }
            | Command::ExportDirectoryVideo { .. }
            | Command::ImportedAssetSources { .. }
            | Command::PoolContents { .. }
            | Command::FileFilterPorts
            | Command::ViewerDetails { .. }
            | Command::ViewerExcerpt { .. }
            | Command::ViewerTable { .. }
            | Command::ExportViewerAsset { .. }
            | Command::GalleryPage { .. }
            | Command::GalleryPreview { .. }
            | Command::ExportGalleryImage { .. }
            | Command::ExportGalleryVideo { .. }
            | Command::LiveEditorInput { .. }
            | Command::LiveEditorExcerpt { .. }
            | Command::LiveEditorOutput { .. }
            | Command::LinkedAssets { .. }
            | Command::LinkedText { .. }
            | Command::DatasetRead { .. }
            | Command::DatasetPreview { .. }
            | Command::DatasetWorkbook { .. }
            | Command::DatasetPage { .. }
            | Command::SchemeRead { .. }
            | Command::MetadataStatus { .. }
            | Command::MetadataHistory { .. }
            | Command::MetadataFiles { .. }
            | Command::MetadataPreview { .. }
            | Command::SettingsOpen { .. }
            | Command::SettingsRead
            | Command::SettingsSave { .. }
            | Command::DiagnosticsOpen { .. }
            | Command::DiagnosticsRecord { .. }
            | Command::DiagnosticsPage { .. }
            | Command::DiagnosticsExport { .. }
            | Command::DiagnosticsClean { .. }
            | Command::DiagnosticsMaintain
    )
}
