use std::{
    fs::{self, File, OpenOptions, TryLockError},
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    Error, Result,
    assets::valid_sha,
    project::is_link,
    storage::{available_bytes, rename_exclusive},
};

mod archive;

const RETENTION_DAYS: u32 = 30;
#[cfg(test)]
const AGE_MS: i64 = RETENTION_DAYS as i64 * DAY_MS;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const AUDIT_EVENTS: i64 = 10_000;
const AUDIT_BYTES: usize = 64 * 1024 * 1024;
const DIRECTORY_BYTES: u64 = 64 * 1024 * 1024;
const DB_BYTES: u64 = 16 * 1024 * 1024;
const COMPACT_MIN_BYTES: u64 = 512 * 1024;
const EVENT_BYTES: usize = 8 * 1024;
const AUDIT_EVENT_BYTES: usize = AUDIT_BYTES / AUDIT_EVENTS as usize;
const FILE_BYTES: u64 = 5 * 1024 * 1024;
const FILE_COUNT: usize = 6;
const PAGE: usize = 200;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Action {
    Start,
    Exit,
    AccessDenied,
    Create,
    Open,
    OpenRecent,
    Close,
    Archive,
    ArchiveRestore,
    DocumentationRestore,
    DocumentationRelink,
    Apply,
    Templates,
    ImportAssets,
    RefreshImportedFiles,
    DirectoryChange,
    EditTextAsset,
    ReplaceAsset,
    OpenEditCopy,
    ImportEditCopy,
    DiscardEditCopy,
    OpenAsset,
    CopyAssetImage,
    DownloadAsset,
    RunPalette,
    RunMetadata,
    RunComparison,
    BackupExport,
    BackupInspect,
    BackupRestore,
    DatasetRead,
    DatasetExport,
    SchemeRead,
    SchemeExport,
    SchemeExportPdf,
    SettingsSave,
    SettingsBackupExport,
    SettingsBackupInspect,
    SettingsBackupRestore,
    LogsExport,
    RemoveProject,
    PipelineBatch,
    WorkflowRun,
    WorkflowStep,
    AiWorkspace,
    EditorDraftSave,
    PipelinePreview,
    PipelineComponentsInstall,
    MediaPlayback,
    AudioAnalysis,
    ImageAnalysis,
    ModelPreview,
    HtmlPreview,
    RendererExit,
    GpuExit,
    UpdateCheck,
    UpdateStage,
}

impl Action {
    fn operational(self) -> bool {
        matches!(
            self,
            Self::Start | Self::Exit | Self::RendererExit | Self::GpuExit
        )
    }

    fn component(self) -> &'static str {
        match self {
            Self::Start | Self::Exit | Self::AccessDenied | Self::RendererExit | Self::GpuExit => {
                "Desktop"
            }
            Self::Apply => "Canvas",
            Self::Templates => "Templates",
            Self::AiWorkspace => "AI Workspace",
            Self::DocumentationRestore | Self::DocumentationRelink => "Documentation",
            Self::SchemeRead | Self::SchemeExport | Self::SchemeExportPdf => "Schematic",
            Self::PipelinePreview | Self::PipelineBatch => "Pipeline",
            Self::PipelineComponentsInstall => "Components",
            Self::WorkflowRun | Self::WorkflowStep => "Workflow",
            Self::EditorDraftSave => "Editor",
            Self::RunMetadata => "Metadata",
            Self::RunPalette | Self::RunComparison | Self::AudioAnalysis => "Analysis",
            Self::ImageAnalysis => "Image scopes",
            Self::MediaPlayback | Self::ModelPreview => "Viewer",
            Self::EditTextAsset
            | Self::ReplaceAsset
            | Self::OpenEditCopy
            | Self::ImportEditCopy
            | Self::DiscardEditCopy
            | Self::OpenAsset
            | Self::CopyAssetImage
            | Self::DownloadAsset
            | Self::ImportAssets
            | Self::RefreshImportedFiles
            | Self::HtmlPreview => "Files",
            Self::DatasetRead | Self::DatasetExport => "Dataset",
            Self::UpdateCheck | Self::UpdateStage => "Updates",
            Self::SettingsSave
            | Self::SettingsBackupExport
            | Self::SettingsBackupInspect
            | Self::SettingsBackupRestore => "Settings",
            Self::LogsExport => "Diagnostics",
            _ => "Project",
        }
    }

    fn operation(self, operation: &str) -> Option<(&'static str, &'static str)> {
        if matches!(self, Self::PipelinePreview | Self::ImageAnalysis) {
            let monitor_operations = [
                ("exposureWebGpu", "Exposure monitor · WebGPU"),
                (
                    "exposureCpuSmall",
                    "Exposure monitor · CPU for a small frame",
                ),
                (
                    "exposureCpuPrecision",
                    "Exposure monitor · CPU for high-precision input",
                ),
                ("exposureCpuDisabled", "Exposure monitor · GPU disabled"),
                (
                    "exposureCpuUnavailable",
                    "Exposure monitor · WebGPU unavailable",
                ),
                ("exposureCpuLimit", "Exposure monitor · GPU resource limit"),
                ("exposureCpuFallback", "Exposure monitor · Switched to CPU"),
                (
                    "exposureStatisticsCpuFallback",
                    "Exposure statistics · Switched to CPU",
                ),
                ("wavelengthWebGpu", "Wavelength Monitor · WebGPU"),
                ("wavelengthExactCpu", "Wavelength Monitor · Exact on CPU"),
                (
                    "wavelengthExactFailed",
                    "Wavelength Monitor · Exact analysis failed",
                ),
                (
                    "exposureMeasurementFailed",
                    "Exposure monitor · Measurement failed",
                ),
                ("exposureExportFailed", "Exposure monitor · Export failed"),
            ];
            if let Some(entry) = monitor_operations
                .into_iter()
                .find(|(key, _)| *key == operation)
            {
                return Some(entry);
            }
        }
        let known: &[(&str, &str)] = match self {
            Self::Templates => &[
                ("saveSpaceTemplate", "Save Space template"),
                ("savePipelineTemplate", "Save Pipeline template"),
                ("deleteSpaceTemplate", "Delete Space template"),
                ("deletePipelineTemplate", "Delete Pipeline template"),
            ],
            Self::Apply => &[
                ("insertSpaceTemplate", "Insert Space template"),
                ("insertPipelineTemplate", "Insert Pipeline template"),
                ("add", "Add object"),
                ("buildGraph", "Build graph"),
                ("agentSpace", "Apply agent graph to Space"),
                ("agentSchematic", "Apply agent graph to Schematic"),
                ("agentPipeline", "Apply agent graph to Pipeline"),
                ("addConnected", "Add linked object"),
                ("addReferenceMonitor", "Add Reference Monitor"),
                ("addWavelengthMonitor", "Add Wavelength Monitor"),
                ("deleteNode", "Delete object"),
                ("deleteSelection", "Delete selection"),
                ("archiveNode", "Archive object"),
                ("archiveSelection", "Archive selection"),
                ("move", "Move object"),
                ("moveSelection", "Move selection"),
                ("resizeNode", "Resize object"),
                ("resizeGroup", "Resize group"),
                ("renameGroup", "Rename group"),
                ("groupSelection", "Group selection"),
                ("ungroup", "Ungroup"),
                ("connect", "Connect ports"),
                ("disconnect", "Disconnect ports"),
                ("editNote", "Edit note"),
                ("editArrow", "Edit arrow"),
                ("paste", "Paste selection"),
                ("editEditorCanvas", "Edit Pipeline graph"),
                ("editScheme", "Edit Schematic graph"),
                ("editDataset", "Edit Dataset"),
                (
                    "metadataPrivateData",
                    "Enable private Metadata details in Data",
                ),
                ("metadataPublicData", "Use public Metadata summary in Data"),
                ("editChecklist", "Edit Checklist"),
                ("editCalendar", "Edit Calendar"),
                ("editGallery", "Edit Gallery"),
                ("editSources", "Edit Sources"),
                ("editLinkInspection", "Update link report"),
                ("editSite", "Edit Web card"),
                ("editWorkflow", "Edit workflow settings"),
                (
                    "documentationAssets",
                    "Save Documentation settings with Assets only",
                ),
                (
                    "documentationSnapshot",
                    "Save Documentation settings with .forge",
                ),
                ("documentationSources1", "Save revision sources: .docs"),
                ("documentationSources2", "Save revision sources: .forge"),
                (
                    "documentationSources3",
                    "Save revision sources: .docs, .forge",
                ),
                ("documentationSources4", "Save revision sources: .history"),
                (
                    "documentationSources5",
                    "Save revision sources: .docs, .history",
                ),
                (
                    "documentationSources6",
                    "Save revision sources: .forge, .history",
                ),
                (
                    "documentationSources7",
                    "Save revision sources: .docs, .forge, .history",
                ),
                ("editTypingTrainer", "Save Typing Trainer"),
                ("editTranslationTrainer", "Save Translation Trainer"),
                ("addTypingTrainer", "Add Typing Trainer"),
                ("addTranslationTrainer", "Add Translation Trainer"),
                ("pasteFromSpace", "Paste from Space into Schematic"),
                ("pasteFromSchematic", "Paste from Schematic into Space"),
                ("layoutSave", "Save Framework workspace"),
                ("setSpaceColors", "Set object colors"),
                ("setSpaceColor", "Set object color"),
                ("renameProject", "Rename project"),
                ("restoreRevision", "Restore revision"),
                ("undo", "Undo change"),
                ("redo", "Redo change"),
                ("setDirectoryFolder", "Select Directory folder"),
                ("setDirectoryExclusion", "Change Directory exclusions"),
            ],
            Self::AiWorkspace => &[
                ("aiProfile", "AI · Change initial project profile"),
                ("aiInstall", "AI · Set up offline components"),
                ("aiCheck", "AI · Check connection"),
                ("aiLogin", "AI · Sign in to client"),
                ("aiDisconnect", "AI · Disconnect client"),
                ("aiStart", "AI · Start managed Qwen"),
                ("aiStop", "AI · Stop managed Qwen"),
                ("aiDevelopment", "Development · Change processing settings"),
                ("aiSource", "Development · Add sources"),
                ("aiAttach", "Development · Attach source files"),
                ("aiRemove", "Development · Remove source"),
                ("aiRefresh", "Development · Request URL refresh"),
                ("aiPolicy", "AI · Change source sharing"),
                ("aiRevoke", "AI · Revoke source access"),
                ("aiPurge", "AI · Purge source"),
                ("aiLive", "Development · Publish Live revision"),
                ("aiResume", "Development · Resume saved signal"),
                ("aiRag", "RAG · Change indexing settings"),
                ("aiIndex", "RAG · Update index"),
                ("aiExport", "RAG · Export notebook package"),
                ("aiImport", "RAG · Import notebook result"),
                ("aiEdge", "RAG · Review graph relation"),
                ("aiFinding", "Research · Save finding revision"),
                ("aiMeasure", "Research · Measure evidence"),
                ("aiExtract", "Research · Extract evidence"),
                ("aiResearch", "Research · Answer from sources"),
                ("aiAgent", "Agent · Answer in project"),
                ("aiBranch", "AI · Create branch or transfer result"),
                ("aiPublish", "AI · Publish selected result"),
                ("aiAccess", "Agent · Change tool permissions"),
                ("aiRoot", "Agent · Grant directory"),
                ("aiForget", "Agent · Forget directory"),
                ("aiToolRead", "Agent · Read project file"),
                ("aiToolList", "Agent · List project files"),
                ("aiToolWrite", "Agent · Write project file"),
                ("aiToolWeb", "Agent · Open public page"),
                ("aiToolSearch", "Agent · Search web"),
                ("aiToolCommand", "Agent · Run command"),
                ("aiToolPython", "Agent · Run isolated Python"),
                ("aiToolMcp", "Agent · Call Forge MCP"),
                ("aiProject", "Project Settings · Update project policy"),
                ("aiRebuild", "Project Settings · Rebuild indexes"),
                ("aiClear", "Project Settings · Clear cache"),
                ("aiIntegrity", "Project Settings · Check storage"),
                ("aiCancel", "AI · Request cancellation"),
                ("aiHistory", "AI · Write project history"),
                ("aiStorage", "AI · Open project storage"),
            ],
            Self::WorkflowStep => &[
                ("forge.development", "Development · Publish Snapshot"),
                ("agentLocalAccess", "Local · Project access"),
                ("agentLocalWorkflow", "Local · Workflow permission"),
                (
                    "agentLocalWorkflowProfile",
                    "Local · Allow workflows for profile",
                ),
                ("agentLocalWorkflowOnce", "Local · Allow one workflow"),
                (
                    "agentLocalResetWorkflow",
                    "Local · Reset workflow permission",
                ),
                ("agentLocalRevoke", "Local · Revoke access"),
                ("agentCodexAccess", "Codex · Project access"),
                ("agentCodexWorkflow", "Codex · Workflow permission"),
                (
                    "agentCodexWorkflowProfile",
                    "Codex · Allow workflows for profile",
                ),
                ("agentCodexWorkflowOnce", "Codex · Allow one workflow"),
                (
                    "agentCodexResetWorkflow",
                    "Codex · Reset workflow permission",
                ),
                ("agentCodexRevoke", "Codex · Revoke access"),
                ("agentAntigravityAccess", "Antigravity · Project access"),
                (
                    "agentAntigravityWorkflow",
                    "Antigravity · Workflow permission",
                ),
                (
                    "agentAntigravityWorkflowProfile",
                    "Antigravity · Allow workflows for profile",
                ),
                (
                    "agentAntigravityWorkflowOnce",
                    "Antigravity · Allow one workflow",
                ),
                (
                    "agentAntigravityResetWorkflow",
                    "Antigravity · Reset workflow permission",
                ),
                ("agentAntigravityRevoke", "Antigravity · Revoke access"),
                (
                    "completeCalendarSchedule",
                    "Complete Calendar schedule mark",
                ),
                ("forge.documents", "Create Documentation revision"),
                ("forge.dataset", "Export Dataset worksheets from Signal"),
                ("forge.content-redaction", "Render Content Redaction batch"),
                ("forge.converter", "Convert files"),
                ("forge.compressor", "Compress files"),
                ("forge.metadata-cleaner", "Run Metadata Cleaner"),
                ("metadataCleanerSafe", "Run Metadata Cleaner · Safe"),
                (
                    "metadataCleanerUncompromising",
                    "Run Metadata Cleaner · Uncompromising",
                ),
                ("forge.saver", "Save workflow files"),
                ("forge.signal-timer", "Send Signal Timer pulse"),
                ("forge.signal-delay", "Delay incoming pulse"),
                ("forge.terminal", "Run Python script"),
                ("forge.indicator", "Record Indicator activation"),
                ("forge.simple-editor", "Run Editor workflow step"),
                ("editorRenderManual", "Render Editor video · Render button"),
                ("editorRenderSignal", "Render Editor video · Signal"),
                ("editorRenderSaver", "Render Editor video · Saver request"),
                ("forge.layout", "Render Framework"),
                ("forge.cinema-viewer", "Export Cinema ZIP"),
                ("cinemaPlay", "Play video in Cinema"),
                ("cinemaPause", "Pause video in Cinema"),
                ("cinemaCapture", "Capture Cinema frame"),
                ("layoutRenderFrames", "Publish Framework SVG frames"),
                ("layoutQuickExport", "Quick export Framework frames"),
                ("layoutExportJob", "Run Framework export job"),
                ("layoutExportActive", "Run active Framework export jobs"),
                (
                    "layoutExportSkipped",
                    "Skip Framework export · no active jobs",
                ),
                ("setupHistory", "Project Setup · Create journal guide"),
                ("setupReadme", "Project Setup · Create README example"),
                ("setupAgents", "Project Setup · Create agent instructions"),
                ("setupSsh", "Project Setup · Create SSH key pair"),
                ("layoutAutoMask", "Apply Framework Auto Mask"),
                ("checkLink", "Check link before navigation"),
                ("approveLink", "Approve navigation once"),
                ("dismissLink", "Cancel navigation"),
                ("cancelLinkInspection", "Cancel page inspection"),
                ("inspectLinkPage", "Inspect page in an isolated session"),
                ("inspectLinkLocal", "Check links locally"),
                ("inspectLinkCatalog", "Compare with Mozilla add-on catalog"),
                ("inspectLinkRepository", "Inspect public GitHub repository"),
                ("inspectLinkQr", "Read QR code locally"),
                ("clearLinkReport", "Clear link report"),
                ("readLinkReport", "Read saved link report"),
                ("webHardReload", "Request hard reload in Web"),
                ("cinemaHardReload", "Request hard reload in Cinema"),
                ("webProxyConnect", "Connect Web VLESS proxy"),
                ("webProxyDisconnect", "Disconnect Web VLESS proxy"),
                ("sourcesProxyConnect", "Connect Sources VLESS proxy"),
                ("sourcesProxyDisconnect", "Disconnect Sources VLESS proxy"),
            ],
            Self::ImportAssets => &[
                ("layoutImport", "Import Framework images"),
                (
                    "layoutImportPicker",
                    "Import Framework images through dialog",
                ),
                (
                    "layoutImportDrop",
                    "Import Framework images by drag and drop",
                ),
                ("importPicker", "Import files through dialog"),
                ("importDrop", "Import files by drag and drop"),
                ("importClipboard", "Import clipboard image"),
            ],
            Self::RunMetadata => &[
                (
                    "searchRedactionMasks",
                    "Find Content Redaction mask suggestions",
                ),
                ("metadataRuntime", "Prepare signed Metadata runtime"),
                ("researchTranscription", "Transcribe Research audio"),
                ("metadataDeep", "Metadata Inspection · Deep scan"),
                ("metadataForensic", "Metadata Inspection · Forensic scan"),
                (
                    "metadataOrigin",
                    "Metadata Inspection · Read import observations",
                ),
                (
                    "metadataIntelligence",
                    "Metadata Inspection · Analyze content",
                ),
                (
                    "metadataFullVideo",
                    "Metadata Inspection · Analyze full video",
                ),
                (
                    "metadataRawExport",
                    "Metadata Inspection · Export inspection summary",
                ),
                (
                    "metadataForensicExport",
                    "Metadata Inspection · Export evidence summary",
                ),
                (
                    "metadataIntelligenceExport",
                    "Metadata Inspection · Export content analysis summary",
                ),
                (
                    "metadataTimelineExport",
                    "Metadata Inspection · Export video coverage timeline",
                ),
                (
                    "metadataEmbeddedExport",
                    "Metadata Inspection · Export embedded asset",
                ),
                (
                    "metadataRecoveredExport",
                    "Metadata Inspection · Export recovered resource",
                ),
            ],
            Self::PipelineComponentsInstall => &[
                ("prepareBuiltInComponents", "Prepare built-in components"),
                ("installBiRefNetV2", "Install BiRefNet v2"),
                ("installSam3", "Install SAM 3"),
                ("installDepthAnythingV2", "Install Depth Anything V2"),
                ("installOwlVit", "Install OWL-ViT"),
                ("installWhisper", "Install Whisper"),
                ("installOpenUsd", "Install OpenUSD"),
                ("cancelSam3", "Cancel SAM 3 download"),
                ("cancelOwlVit", "Cancel OWL-ViT download"),
                ("cancelWhisper", "Cancel Whisper download"),
                ("cancelOpenUsd", "Cancel OpenUSD download"),
                ("removeSam3", "Remove SAM 3"),
                ("removeOwlVit", "Remove OWL-ViT"),
                ("removeWhisper", "Remove Whisper"),
                ("removeOpenUsd", "Remove OpenUSD"),
            ],
            Self::PipelinePreview => &[
                ("pipelineScopePixels", "Read Pipeline scope samples"),
                ("pipelineExposurePixels", "Read Pipeline exposure samples"),
                (
                    "pipelineWavelengthFullFrame",
                    "Read full Pipeline frame for Wavelength Monitor",
                ),
            ],
            Self::ImageAnalysis => &[
                ("imageScopePixels", "Read image scope samples"),
                ("exposurePixels", "Read exposure samples"),
            ],
            Self::AudioAnalysis => &[
                ("audioOverview", "Analyze audio overview"),
                ("oscilloscopeSamples", "Read Oscilloscope samples"),
                ("playbackWaveform", "Build playback waveform"),
            ],
            Self::SettingsSave => &[
                ("saveBlockedHosts", "Save blocked hosts"),
                ("installLocalComponent", "Install local component"),
                ("installBiRefNet", "Install BiRefNet v2"),
                ("installSam", "Install SAM 3"),
                ("installParallax", "Install Depth Anything V2"),
                ("chooseProjectFolder", "Set default project folder"),
                ("resetProjectFolder", "Reset default project folder"),
                ("enableHardwareAcceleration", "Enable hardware acceleration"),
                (
                    "disableHardwareAcceleration",
                    "Disable hardware acceleration",
                ),
                (
                    "enableImportedFileRefresh",
                    "Enable imported file auto-refresh",
                ),
                (
                    "disableImportedFileRefresh",
                    "Disable imported file auto-refresh",
                ),
            ],
            Self::RendererExit | Self::GpuExit => &[
                ("crashed", "Process crashed"),
                ("oom", "Process ran out of memory"),
                ("killed", "Process was killed"),
                ("launch-failed", "Process failed to start"),
                ("abnormal-exit", "Process exited abnormally"),
                ("integrity-failure", "Process integrity check failed"),
                ("memory-eviction", "Process evicted from memory"),
            ],
            _ => &[],
        };
        known.iter().copied().find(|(key, _)| *key == operation)
    }

    fn summary(self) -> &'static str {
        match self {
            Self::Start => "Started Forge",
            Self::Exit => "Closed Forge",
            Self::AccessDenied => "Rejected access from an untrusted frame",
            Self::Create => "Create project",
            Self::Open | Self::OpenRecent => "Open project",
            Self::Close => "Close project",
            Self::Archive => "Archive project",
            Self::ArchiveRestore => "Restore project archive",
            Self::DocumentationRestore => "Restore Documentation revision",
            Self::DocumentationRelink => "Reconnect Documentation assets",
            Self::Apply => "Save Space change",
            Self::Templates => "Manage templates",
            Self::ImportAssets => "Import files",
            Self::CopyAssetImage => "Copy image to clipboard",
            Self::RefreshImportedFiles => "Refresh imported files",
            Self::DirectoryChange => "Change working tree",
            Self::EditTextAsset => "Save file as a new version",
            Self::ReplaceAsset => "Replace file",
            Self::OpenEditCopy => "Open writable document copy",
            Self::ImportEditCopy => "Import document edits",
            Self::DiscardEditCopy => "Discard writable document copy",
            Self::OpenAsset => "Open file",
            Self::DownloadAsset => "Save verified file",
            Self::RunPalette => "Calculate Palette",
            Self::RunMetadata => "Read Metadata Inspection",
            Self::RunComparison => "Calculate Comparison",
            Self::BackupExport => "Export project backup",
            Self::BackupInspect => "Inspect project backup",
            Self::BackupRestore => "Restore project backup",
            Self::DatasetRead => "Read a tabular import",
            Self::DatasetExport => "Export Dataset",
            Self::SchemeRead => "Read Schematic JSON",
            Self::SchemeExport => "Export Schematic JSON",
            Self::SchemeExportPdf => "Export Schematic PDF",
            Self::SettingsSave => "Save application preferences",
            Self::SettingsBackupExport => "Export settings backup",
            Self::SettingsBackupInspect => "Inspect settings backup",
            Self::SettingsBackupRestore => "Restore settings backup",
            Self::LogsExport => "Export diagnostics archive",
            Self::RemoveProject => "Remove project",
            Self::PipelineBatch => "Run Pipeline batch",
            Self::WorkflowRun => "Run workflow",
            Self::WorkflowStep => "Run workflow action",
            Self::AiWorkspace => "AI Workspace activity",
            Self::EditorDraftSave => "Save Editor adjustments",
            Self::PipelinePreview => "Render Pipeline preview",
            Self::PipelineComponentsInstall => "Manage local component",
            Self::MediaPlayback => "Open media playback",
            Self::AudioAnalysis => "Analyze audio",
            Self::ImageAnalysis => "Read image samples",
            Self::ModelPreview => "Render 3D preview",
            Self::HtmlPreview => "Open HTML preview",
            Self::RendererExit => "Renderer stopped unexpectedly",
            Self::GpuExit => "GPU process stopped unexpectedly",
            Self::UpdateCheck => "Check Stable release metadata",
            Self::UpdateStage => "Prepare signed update",
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Outcome {
    Success,
    Canceled,
    Error,
    Denied,
    Warning,
}

impl Outcome {
    fn is_error(self) -> bool {
        matches!(self, Self::Error | Self::Denied)
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Observation {
    action: Action,
    outcome: Outcome,
    correlation_id: Uuid,
    project_id: Option<Uuid>,
    error_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    update_failure: Option<UpdateFailureContext>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    details: Option<EventDetails>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    occurred_at: Option<i64>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EventDetails {
    #[serde(skip_serializing_if = "Option::is_none")]
    operation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    node_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    completed: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failed: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cleaning_mode: Option<crate::workflow::CleanerMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    trigger: Option<Trigger>,
    #[serde(skip_serializing_if = "Option::is_none")]
    render_backend: Option<RenderBackend>,
    #[serde(skip_serializing_if = "Option::is_none")]
    render_fallback: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    monitor_kind: Option<MonitorKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    groups_changed: Option<u32>,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum MonitorKind {
    FalseColor,
    StopZone,
    Zebra,
    Wavelength,
}

impl MonitorKind {
    fn label(self) -> &'static str {
        match self {
            Self::FalseColor => "False Color Monitor",
            Self::StopZone => "Stop Zone Map Monitor",
            Self::Zebra => "Zebra Monitor",
            Self::Wavelength => "Wavelength Monitor",
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum RenderBackend {
    NvencCuda,
    Nvenc,
    CpuCuda,
    Cpu,
}

impl RenderBackend {
    fn search_text(self) -> &'static str {
        match self {
            Self::NvencCuda => "gpu nvenc cuda",
            Self::Nvenc => "gpu nvenc cpu decode",
            Self::CpuCuda => "cpu encode gpu cuda",
            Self::Cpu => "cpu software",
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Trigger {
    Agent,
    Manual,
    SignalButton,
    ScheduledDate,
    ScheduledInterval,
    TimerOnce,
    TimerRepeat,
}

impl Trigger {
    fn search_text(self) -> &'static str {
        match self {
            Self::Agent => "agent",
            Self::Manual => "manual",
            Self::SignalButton => "signal button",
            Self::ScheduledDate => "scheduled date",
            Self::ScheduledInterval => "scheduled interval",
            Self::TimerOnce => "one-shot timer",
            Self::TimerRepeat => "repeating timer",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateFailureCode {
    ChannelOffline,
    ChannelDns,
    ChannelTls,
    ChannelTimeout,
    ChannelUnavailable,
    ChannelIndexHttp,
    ChannelMetadataHttp,
    InvalidIndex,
    NoRelease,
    UntrustedRelease,
    VersionConflict,
    SelectionChanged,
    IncompatibleRelease,
    UnsupportedUpdatePolicy,
    PackageHttp,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub enum UpdateHttpEndpoint {
    #[serde(rename = "api.github.com")]
    GitHubApi,
    #[serde(rename = "github.com")]
    GitHub,
    #[serde(rename = "release-assets.githubusercontent.com")]
    ReleaseAssets,
    #[serde(rename = "objects.githubusercontent.com")]
    Objects,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateHttpFailure {
    pub status: u16,
    pub endpoint: UpdateHttpEndpoint,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateFailureContext {
    stage: UpdateFailureStage,
    code: UpdateFailureCode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    http: Option<UpdateHttpFailure>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    retry_after_seconds: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    installed_version_verified: Option<bool>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum UpdateFailureStage {
    Metadata,
    Download,
}

impl UpdateFailureContext {
    fn rate_limited(&self) -> bool {
        matches!(self.stage, UpdateFailureStage::Metadata)
            && self.code == UpdateFailureCode::ChannelIndexHttp
            && self.http.is_some_and(|http| {
                http.endpoint == UpdateHttpEndpoint::GitHubApi && matches!(http.status, 403 | 429)
            })
            && self.retry_after_seconds.is_some_and(|seconds| seconds > 0)
            && self.installed_version_verified.is_some()
    }

    fn valid(&self) -> bool {
        use UpdateFailureCode::{ChannelIndexHttp, ChannelMetadataHttp, PackageHttp};
        use UpdateFailureStage::{Download, Metadata};

        if (self.retry_after_seconds.is_some() || self.installed_version_verified.is_some())
            && !self.rate_limited()
        {
            return false;
        }
        if let Some(http) = self.http
            && (!(100..600).contains(&http.status) || http.status == 200)
        {
            return false;
        }
        match (&self.stage, self.code, self.http) {
            (Metadata, ChannelIndexHttp, Some(http)) => {
                http.endpoint == UpdateHttpEndpoint::GitHubApi
            }
            (Metadata, ChannelMetadataHttp, Some(http)) | (Download, PackageHttp, Some(http)) => {
                http.endpoint != UpdateHttpEndpoint::GitHubApi
            }
            (Metadata, code, None) => {
                !matches!(code, ChannelIndexHttp | ChannelMetadataHttp | PackageHttp)
            }
            _ => false,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateArchiveContext {
    installed_package_sha256: String,
    job: Option<UpdateArchiveJob>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateArchiveJob {
    id: Uuid,
    phase: UpdateJobPhase,
    source_version: String,
    target_version: String,
    target_package_sha256: String,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateJobPhase {
    Preparing,
    BackupSaved,
    Downloading,
    Verifying,
    Staged,
    Failed,
    Interrupted,
    Starting,
    Healthy,
    RollingBack,
    RolledBack,
    ManualRollingBack,
    ManualRolledBack,
    RecoveryRequired,
}

impl UpdateArchiveContext {
    fn validate(&self) -> Result<()> {
        if !valid_sha(&self.installed_package_sha256)
            || self.job.as_ref().is_some_and(|job| {
                job.id.is_nil()
                    || !valid_sha(&job.target_package_sha256)
                    || !stable_version(&job.source_version)
                    || !stable_version(&job.target_version)
            })
        {
            return Err(Error::Invalid("Invalid update diagnostics context"));
        }
        Ok(())
    }
}

fn stable_version(value: &str) -> bool {
    let mut parts = value.split('.');
    (0..3).all(|_| {
        parts.next().is_some_and(|part| {
            !part.is_empty()
                && (part.len() == 1 || !part.starts_with('0'))
                && part.bytes().all(|byte| byte.is_ascii_digit())
                && part.parse::<u64>().is_ok()
        })
    }) && parts.next().is_none()
}

fn is_editor_render(operation: Option<&str>) -> bool {
    matches!(
        operation,
        Some("editorRenderManual" | "editorRenderSignal" | "editorRenderSaver")
    )
}

impl Observation {
    fn sanitize(&mut self) {
        if let Some(details) = self.details.as_mut() {
            details.operation = details
                .operation
                .as_deref()
                .and_then(|operation| self.action.operation(operation))
                .map(|(key, _)| key.to_owned());
            if !is_editor_render(details.operation.as_deref()) {
                details.render_backend = None;
                details.render_fallback = None;
            }
            details.duration_ms = details
                .duration_ms
                .filter(|value| *value <= 7 * DAY_MS as u64);
            details.revision = details.revision.filter(|value| *value >= 0);
            details.node_id = details.node_id.filter(|value| !value.is_nil());
            details.completed = details.completed.filter(|value| *value <= 100_000);
            details.failed = details.failed.filter(|value| *value <= 100_000);
            if details.operation.as_deref() != Some(crate::workflow::METADATA_CLEANER) {
                details.cleaning_mode = None;
            }
            if !matches!(self.action, Action::PipelinePreview | Action::ImageAnalysis)
                || !details.operation.as_deref().is_some_and(|operation| {
                    operation.starts_with("exposure") || operation.starts_with("wavelength")
                })
            {
                details.monitor_kind = None;
            }
            if !matches!(self.action, Action::Apply)
                || !matches!(self.outcome, Outcome::Success | Outcome::Warning)
                || !matches!(
                    details.operation.as_deref(),
                    Some(
                        "moveSelection"
                            | "resizeNode"
                            | "resizeGroup"
                            | "groupSelection"
                            | "deleteSelection"
                    )
                )
            {
                details.groups_changed = None;
            }
            details.groups_changed = details
                .groups_changed
                .filter(|count| (1..=100_000).contains(count));
        }
        let limited_check = matches!(self.action, Action::UpdateCheck)
            && matches!(self.outcome, Outcome::Warning)
            && self
                .update_failure
                .as_ref()
                .is_some_and(UpdateFailureContext::rate_limited);
        if !matches!(self.action, Action::UpdateCheck | Action::UpdateStage)
            || !matches!(self.outcome, Outcome::Error) && !limited_check
            || self.update_failure.as_ref().is_some_and(|failure| {
                !failure.valid()
                    || failure.rate_limited() && !limited_check
                    || matches!(self.action, Action::UpdateCheck)
                        && !matches!(failure.stage, UpdateFailureStage::Metadata)
            })
        {
            self.update_failure = None;
        }
        self.error_code = if self.outcome.is_error() || matches!(self.outcome, Outcome::Warning) {
            Some(safe_error(self.error_code.as_deref()).into())
        } else {
            None
        };
    }
}

fn safe_error(value: Option<&str>) -> &'static str {
    const CODES: &[&str] = &[
        "ASSET_INTEGRITY",
        "HTML_PREVIEW_UNAVAILABLE",
        "WEB_PROXY_NOT_APPLIED",
        "CINEMA_PLAYER",
        "CINEMA_CAPTURE",
        "CINEMA_CHANGED",
        "CLIPBOARD_UNAVAILABLE",
        "PRIVACY_WORK_UNAVAILABLE",
        "ASSET_UNAVAILABLE",
        "LINK_WARNING",
        "LINK_BLOCKED",
        "LINK_CONSENT_REQUIRED",
        "LINK_ROUTE_UNVERIFIED",
        "LINK_INCOMPLETE",
        "LINK_HISTORY_FAILED",
        "TERMINAL_EXIT",
        "TERMINAL_STOPPED",
        "TERMINAL_DECLINED",
        "TERMINAL_MISSING",
        "TERMINAL_START",
        "TERMINAL_INPUT",
        "DOCUMENTATION_PATH_CONFLICT",
        "DOCUMENTATION_ASSETS_MISSING",
        "ARCHIVE_INVALID",
        "AUDIO_SCOPE_UNAVAILABLE",
        "AUDIO_TRACK_MISSING",
        "BUILTIN_COMPONENTS_PREPARE",
        "COMPONENT_OWL_VIT_REQUIRED",
        "COMPONENT_WHISPER_REQUIRED",
        "OPENUSD_COMPONENT_REQUIRED",
        "TRANSCRIPTION_REVIEW_REQUIRED",
        "TRANSCRIPTION_APPROVAL_REQUIRED",
        "TRANSCRIPTION_BUSY",
        "TRANSCRIPTION_INVALID",
        "TRANSCRIPTION_NO_SPEECH",
        "TRANSCRIPTION_UNAVAILABLE",
        "BACKUP_CHANGED",
        "BACKUP_CHECKSUM",
        "BACKUP_INVALID",
        "BACKUP_LIMIT",
        "BACKUP_PATH",
        "BACKUP_SELECTION",
        "COLOR_PROFILE_UNSUPPORTED",
        "COMPARISON_UNSUPPORTED",
        "CORE_BUSY",
        "CORE_UNAVAILABLE",
        "CLEAN_FORMAT_UNAVAILABLE",
        "CLEAN_PARTIAL",
        "DIRECTORY_CHANGED",
        "DATASET_ENCODING",
        "DATASET_INVALID",
        "DATASET_LIMIT",
        "DIRECTORY_IO_ERROR",
        "EDIT_COPY_IO_ERROR",
        "EDIT_COPY_STALE",
        "EDIT_COPY_UNAVAILABLE",
        "EDITOR_DRAFT_SAVE",
        "EDITOR_RENDER",
        "EDITOR_VIDEO_RENDER",
        "EDITOR_UNAVAILABLE",
        "EXPORT_EXISTS",
        "FORBIDDEN",
        "IMPORT_PARTIAL",
        "AI_WORKSPACE",
        "AI_HISTORY",
        "INVALID_INPUT",
        "LIMIT_EXCEEDED",
        "LINK_CARDINALITY",
        "LINK_CONTRACT",
        "LINK_CYCLE",
        "LINK_DUPLICATE",
        "LINK_ENDPOINT",
        "LINK_INCOMPATIBLE",
        "LOGS_UNAVAILABLE",
        "MODEL_UNAVAILABLE",
        "MEDIA_WAVEFORM_UNAVAILABLE",
        "METADATA_RUNTIME_DESCRIPTOR",
        "METADATA_RUNTIME_DOWNLOAD",
        "METADATA_RUNTIME_INSTALL",
        "METADATA_RUNTIME_UNAVAILABLE",
        "OPEN_IO_ERROR",
        "PIPELINE_COMPONENT_INSTALL",
        "PIPELINE_COMPONENT_REQUIRED",
        "PIPELINE_COMPONENT_RUN",
        "SETUP_EXISTS",
        "SETUP_FAILED",
        "PROJECT_BUSY",
        "PROJECT_CATALOG",
        "PROJECT_CHANGED",
        "PROJECT_CORRUPT",
        "PROJECT_EXISTS",
        "PROJECT_HISTORY_WRITE_FAILED",
        "PROJECT_IO_ERROR",
        "PROJECT_LOCKED",
        "PROJECT_NOT_RECENT",
        "PROJECT_UNAVAILABLE",
        "RENDERER_EXIT",
        "GPU_EXIT",
        "LAYOUT_EXPORT_FAILED",
        "LAYOUT_EXPORT_PARTIAL",
        "LAYOUT_AUTO_MASK_FAILED",
        "PIPELINE_COMPONENT_REMOVE",
        "REDACTION_SCAN_UNAVAILABLE",
        "REDACTION_RENDER_UNSUPPORTED",
        "REDACTION_MASK_INVALID",
        "REDACTION_DRAFT_CHANGED",
        "UPDATER_UNAVAILABLE",
        "REVISION_CONFLICT",
        "SAVER_DESTINATION_UNAVAILABLE",
        "SAVER_PATH_INVALID",
        "SAVER_WRITE_FAILED",
        "SCHEMA_UNSUPPORTED",
        "SCHEME_INVALID",
        "SCHEME_LIMIT",
        "SEMANTIC_BUSY",
        "SEMANTIC_FAILED",
        "SEMANTIC_RESULT_REQUIRED",
        "SEMANTIC_TIMEOUT",
        "SETTINGS_CHANGED",
        "SETTINGS_UNAVAILABLE",
        "SOURCE_CHANGED",
        "SOURCE_NOT_FOUND",
        "STORAGE_FULL",
        "UPDATE_CHANNEL_FAILED",
        "UPDATE_CHECK_RATE_LIMITED",
        "EXPOSURE_GPU_RENDER",
        "EXPOSURE_GPU_STATISTICS",
        "EXPOSURE_MEASUREMENT_FAILED",
        "EXPOSURE_EXPORT_FAILED",
        "WAVELENGTH_EXACT_FAILED",
        "UPDATE_PREPARATION_FAILED",
        "VIDEO_UNAVAILABLE",
        "VIEWER_UNAVAILABLE",
        "WORKFLOW_FAILED",
        "IMPORTED_REFRESH_REJECTED",
        "CALENDAR_COMPLETION_FAILED",
        "WORKFLOW_INPUT_MISSING",
        "WORKFLOW_NO_MATCH",
    ];
    CODES
        .iter()
        .find(|code| Some(**code) == value)
        .copied()
        .unwrap_or("UNCLASSIFIED")
}

fn error_message(code: &str) -> Option<&'static str> {
    Some(match code {
        "ASSET_INTEGRITY" => "The stored file did not match its integrity check.",
        "HTML_PREVIEW_UNAVAILABLE" => "Forge could not read the complete HTML file for preview.",
        "WEB_PROXY_NOT_APPLIED" => "The browser did not complete the requested proxy change.",
        "CINEMA_PLAYER" => "Cinema could not control playback on this page.",
        "CINEMA_CAPTURE" => "A video frame could not be captured.",
        "CINEMA_CHANGED" => "The video page changed before the action completed.",
        "CLIPBOARD_UNAVAILABLE" => "Forge could not write the image to the system clipboard.",
        "PRIVACY_WORK_UNAVAILABLE" => "The private workspace is unavailable.",
        "ASSET_UNAVAILABLE" => "The source file or asset version could not be read.",
        "LINK_WARNING" => "The link requires review or the inspection was incomplete.",
        "LINK_BLOCKED" => "The link or page was blocked by the inspection policy.",
        "LINK_CONSENT_REQUIRED" => "Approve the network operation in Link Inspection.",
        "LINK_ROUTE_UNVERIFIED" => "The required route could not verify the destination.",
        "LINK_INCOMPLETE" => {
            "Some checks were skipped or unavailable. Review coverage in Link Inspection."
        }
        "LINK_HISTORY_FAILED" => {
            "Forge could not write the Link Inspection entry to project history."
        }
        "TERMINAL_EXIT" => "Python returned a nonzero exit code.",
        "TERMINAL_STOPPED" => "The script was stopped.",
        "TERMINAL_DECLINED" => "Execution was declined.",
        "TERMINAL_MISSING" => "Python was not found.",
        "TERMINAL_START" => "Python could not start.",
        "TERMINAL_INPUT" => "The Python input could not be read.",
        "DOCUMENTATION_PATH_CONFLICT" => {
            "Two sources share an archive path. Check the conflicting inputs in Documentation."
        }
        "DOCUMENTATION_ASSETS_MISSING" => "Locate missing files to reconnect the remaining assets.",
        "AUDIO_SCOPE_UNAVAILABLE" => {
            "Forge could not decode or analyze the audio. Check the file and local media tools."
        }
        "AUDIO_TRACK_MISSING" => "The connected file has no audio track.",
        "BUILTIN_COMPONENTS_PREPARE" => {
            "Forge could not prepare the built-in components. Repair the installation using the full Windows package."
        }
        "COMPONENT_OWL_VIT_REQUIRED" => {
            "Install Find objects by description in Settings → Components."
        }
        "COMPONENT_WHISPER_REQUIRED" => {
            "Install Local speech transcription in Settings → Components."
        }
        "OPENUSD_COMPONENT_REQUIRED" => "Install Binary USD support in Settings → Components.",
        "TRANSCRIPTION_REVIEW_REQUIRED" => {
            "Review the selected recording again before starting transcription."
        }
        "TRANSCRIPTION_APPROVAL_REQUIRED" => {
            "Approve the recording and provider before starting transcription."
        }
        "TRANSCRIPTION_BUSY" => "Wait for the current transcription to finish or cancel it.",
        "TRANSCRIPTION_INVALID" => {
            "The transcription provider returned invalid text or timestamps."
        }
        "TRANSCRIPTION_NO_SPEECH" => "The provider found no speech segments.",
        "TRANSCRIPTION_UNAVAILABLE" => {
            "Local transcription could not finish. Check the selected provider and try again."
        }
        "LAYOUT_AUTO_MASK_FAILED" => {
            "Forge could not create the masked image with the built-in BiRefNet v2 model."
        }
        "REDACTION_SCAN_UNAVAILABLE" => {
            "Forge could not check the selected source for mask suggestions."
        }
        "UPDATER_UNAVAILABLE" => {
            "Forge could not verify this installation for updates. Open the installed launcher or use release downloads."
        }
        "CORE_UNAVAILABLE" => "The desktop service could not reach Forge Core.",
        "CORE_BUSY" | "PROJECT_BUSY" => "The service was busy with another operation.",
        "CLEAN_FORMAT_UNAVAILABLE" => {
            "This format or its required local tool is unavailable for cleaning."
        }
        "CLEAN_PARTIAL" => {
            "One or more files could not be cleaned. Open the connected Dataset for per-file results."
        }
        "METADATA_RUNTIME_DESCRIPTOR" => {
            "The Metadata runtime manifest could not be read or matched to this release."
        }
        "METADATA_RUNTIME_DOWNLOAD" => {
            "Forge could not fetch the full Metadata runtime. Check the connection and retry in Settings."
        }
        "METADATA_RUNTIME_INSTALL" => {
            "Forge could not verify or install the downloaded Metadata runtime."
        }
        "METADATA_RUNTIME_UNAVAILABLE" => {
            "The extended Metadata runtime is unavailable. Check its status in Settings."
        }
        "SEMANTIC_BUSY" => {
            "Another content analysis is already running or the analysis queue is full."
        }
        "SEMANTIC_FAILED" => {
            "Local content analysis could not complete. Check the selected file and the runtime status."
        }
        "SEMANTIC_RESULT_REQUIRED" => {
            "Run Intelligence on the selected file version before exporting."
        }
        "SEMANTIC_TIMEOUT" => "Local content analysis exceeded its time budget.",
        "DIRECTORY_CHANGED" | "SOURCE_CHANGED" => {
            "The source changed while the operation was running."
        }
        "EDITOR_RENDER" => "The Pipeline graph could not render the requested image.",
        "EDITOR_DRAFT_SAVE" => {
            "Forge could not write the adjustments to the project database. Check available space and write access, then reapply the edit."
        }
        "EDITOR_VIDEO_RENDER" => {
            "Editor could not render or publish the video. Open Editor to inspect the failure and retry."
        }
        "EXPORT_EXISTS" => "A file already exists at the destination.",
        "FORBIDDEN" => "The request did not have permission to run.",
        "IMPORT_PARTIAL" => "Some selected files could not be imported.",
        "IMPORTED_REFRESH_REJECTED" => {
            "Forge could not apply one or more source changes. Check that the replacement is readable and still uses the original file format."
        }
        "CALENDAR_COMPLETION_FAILED" => {
            "The workflow ran, but Forge could not mark the Calendar entry as complete."
        }
        "AI_WORKSPACE" => "Check the AI node, model or project settings for details.",
        "AI_HISTORY" => "Forge could not append the AI event to project history.",
        "INVALID_INPUT" => "The operation received an invalid selection or setting.",
        "LINK_CARDINALITY" => "The input has no free connection slots.",
        "LINK_INCOMPATIBLE" => "The ports do not accept the same data type.",
        "MEDIA_WAVEFORM_UNAVAILABLE" => "Forge could not extract audio for the player timeline.",
        "PIPELINE_COMPONENT_INSTALL" => {
            "Forge could not set up the local model. Open Settings → Components for the installation status."
        }
        "PIPELINE_COMPONENT_CANCELED" => "The component download was canceled.",
        "PIPELINE_COMPONENT_REMOVE" => {
            "Forge could not remove the component. Check its card in Settings → Components."
        }
        "PIPELINE_COMPONENT_REQUIRED" => {
            "This graph needs a local model. Open Settings → Components to check whether it can be installed."
        }
        "PIPELINE_COMPONENT_RUN" => "The local model could not complete the Pipeline operation.",
        "SETUP_EXISTS" => "The target already exists. No file was overwritten.",
        "SETUP_FAILED" => "Project Setup could not create the requested files.",
        "PROJECT_CHANGED" => "The active project changed before the operation completed.",
        "PROJECT_LOCKED" => "The project is locked by another process.",
        "PROJECT_CATALOG" => "The operation completed, but updating Recent Projects failed.",
        "PROJECT_HISTORY_WRITE_FAILED" => {
            "The Indicator received the pulse, but Forge could not write its project history entry."
        }
        "REVISION_CONFLICT" => "The project changed after the operation was prepared.",
        "LAYOUT_EXPORT_FAILED" => {
            "Framework could not export any files. Check Export Manager for the reason."
        }
        "LAYOUT_EXPORT_PARTIAL" => {
            "Framework exported some files. Check Export Manager for the jobs that failed."
        }
        "SAVER_DESTINATION_UNAVAILABLE" => {
            "Forge could not open or create the destination folder. Check the drive, network share and folder permissions."
        }
        "SAVER_PATH_INVALID" => {
            "Check the configured or linked Export path. Use an absolute folder path or a path relative to the project."
        }
        "SAVER_WRITE_FAILED" => {
            "Forge could not write or replace a file in the destination. Check the filename, folder permissions and whether another app has the file open."
        }
        "SETTINGS_UNAVAILABLE" => "Forge could not read or save the local application preferences.",
        "STORAGE_FULL" => "The operation reached a disk space limit.",
        "VIDEO_UNAVAILABLE" => "The video could not be opened or decoded.",
        "MODEL_UNAVAILABLE" => "The 3D viewer could not load or prepare the model.",
        "WORKFLOW_FAILED" => {
            "The workflow action failed. Check the node status and its input connections."
        }
        "WORKFLOW_INPUT_MISSING" => {
            "The workflow node has no usable input. Connect the required files or assets."
        }
        "WORKFLOW_NO_MATCH" => "No input files match the conversion rules.",
        "RENDERER_EXIT" | "GPU_EXIT" => "An application process stopped unexpectedly.",
        "UPDATE_CHECK_RATE_LIMITED" => {
            "GitHub temporarily limited requests for the Stable release listing. Open Updates to see when a full check can run again."
        }
        "EXPOSURE_GPU_RENDER" => "The monitor switched to CPU rendering after a WebGPU failure.",
        "EXPOSURE_GPU_STATISTICS" => {
            "The monitor switched to CPU statistics after a WebGPU failure."
        }
        "EXPOSURE_MEASUREMENT_FAILED" => "Forge could not measure the current exposure frame.",
        "EXPOSURE_EXPORT_FAILED" => "Forge could not export exposure measurements or the overlay.",
        "WAVELENGTH_EXACT_FAILED" => {
            "Forge could not finish Exact wavelength analysis for this frame."
        }
        "UPDATE_CHANNEL_FAILED" | "UPDATE_PREPARATION_FAILED" => {
            "Forge could not check or prepare the requested update."
        }
        "UNCLASSIFIED" => "The operation did not return a recognized diagnostic code.",
        _ => return None,
    })
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredEvent {
    id: Uuid,
    occurred_at: i64,
    observation: Observation,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    app_version: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Event<'a> {
    id: Uuid,
    occurred_at: i64,
    severity: Level,
    component: &'static str,
    app_version: Option<&'a str>,
    details: Option<&'a EventDetails>,
    outcome: Outcome,
    action: Action,
    actor: &'static str,
    actor_type: &'static str,
    target: &'static str,
    target_id: Option<Uuid>,
    summary: &'static str,
    correlation_id: Uuid,
    transport: &'static str,
    context: Option<&'a UpdateFailureContext>,
    error: Option<EventError<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EventError<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    code: &'a str,
    message: Option<&'static str>,
    cause: Option<&'static str>,
    stack_trace: Option<&'static str>,
}

impl StoredEvent {
    fn event(&self) -> Event<'_> {
        let row = &self.observation;
        let operation = row
            .details
            .as_ref()
            .and_then(|details| details.operation.as_deref());
        let severity = match row.outcome {
            Outcome::Error | Outcome::Denied => Level::Error,
            Outcome::Warning => Level::Warning,
            Outcome::Success
                if matches!(
                    operation,
                    Some("move" | "moveSelection" | "resizeNode" | "resizeGroup" | "layoutSave")
                ) =>
            {
                Level::Debug
            }
            Outcome::Success | Outcome::Canceled => Level::Info,
        };
        let permission = matches!(row.action, Action::WorkflowStep)
            && operation.is_some_and(|key| {
                key.starts_with("agentCodex")
                    || key.starts_with("agentAntigravity")
                    || key.starts_with("agentLocal")
            });
        let automatic = row.action.operational()
            || matches!(operation, Some("aiLive" | "aiIndex" | "aiStorage"))
            || matches!(
                operation,
                Some("metadataRuntime" | "prepareBuiltInComponents")
            )
            || row.details.as_ref().is_some_and(|details| {
                matches!(
                    details.trigger,
                    Some(
                        Trigger::ScheduledDate
                            | Trigger::ScheduledInterval
                            | Trigger::TimerOnce
                            | Trigger::TimerRepeat
                    )
                )
            });
        Event {
            id: self.id,
            occurred_at: self.occurred_at,
            severity,
            component: match row.action {
                _ if permission => "Agents",
                Action::WorkflowStep
                    if matches!(
                        operation,
                        Some("setupHistory" | "setupReadme" | "setupAgents" | "setupSsh")
                    ) =>
                {
                    "Project Setup"
                }
                Action::WorkflowStep if operation == Some("forge.development") => "AI Workspace",
                _ if operation
                    .is_some_and(|key| key.starts_with("layout") || key == "forge.layout") =>
                {
                    "Framework"
                }
                Action::Apply
                    if matches!(
                        operation,
                        Some("insertSpaceTemplate" | "insertPipelineTemplate")
                    ) =>
                {
                    "Templates"
                }
                Action::Apply
                    if matches!(
                        operation,
                        Some("agentSpace" | "agentSchematic" | "agentPipeline")
                    ) =>
                {
                    "Agents"
                }
                Action::Apply if matches!(operation, Some("editScheme" | "pasteFromSpace")) => {
                    "Schematic"
                }
                Action::Apply
                    if matches!(
                        operation,
                        Some(
                            "addTypingTrainer"
                                | "addTranslationTrainer"
                                | "editTypingTrainer"
                                | "editTranslationTrainer"
                        )
                    ) =>
                {
                    "Practice"
                }
                Action::Apply
                    if matches!(
                        operation,
                        Some("metadataPrivateData" | "metadataPublicData")
                    ) =>
                {
                    "Metadata"
                }
                Action::WorkflowStep
                    if matches!(
                        operation,
                        Some(
                            "forge.cinema-viewer"
                                | "cinemaPlay"
                                | "cinemaPause"
                                | "cinemaCapture"
                                | "cinemaHardReload"
                        )
                    ) =>
                {
                    "Cinema"
                }
                Action::WorkflowStep
                    if matches!(
                        operation,
                        Some(
                            "webHardReload"
                                | "webProxyConnect"
                                | "webProxyDisconnect"
                                | "sourcesProxyConnect"
                                | "sourcesProxyDisconnect"
                        )
                    ) =>
                {
                    "Web"
                }
                Action::SettingsSave if operation == Some("saveBlockedHosts") => "Link Inspection",
                Action::SettingsSave
                    if matches!(
                        operation,
                        Some(
                            "installLocalComponent"
                                | "installBiRefNet"
                                | "installSam"
                                | "installParallax"
                        )
                    ) =>
                {
                    "Components"
                }
                Action::RunMetadata if operation == Some("researchTranscription") => "Research",
                Action::RunMetadata if operation == Some("searchRedactionMasks") => "Privacy",
                Action::WorkflowStep if is_editor_render(operation) => "Editor",
                Action::Apply
                    if matches!(
                        operation,
                        Some("addReferenceMonitor" | "addWavelengthMonitor")
                    ) =>
                {
                    "Image scopes"
                }
                Action::WorkflowStep
                    if matches!(
                        operation,
                        Some(
                            crate::workflow::METADATA_CLEANER
                                | "metadataCleanerSafe"
                                | "metadataCleanerUncompromising"
                        )
                    ) =>
                {
                    "Metadata"
                }
                Action::WorkflowStep
                    if matches!(
                        operation,
                        Some(
                            "checkLink"
                                | "inspectLinkPage"
                                | "inspectLinkLocal"
                                | "inspectLinkCatalog"
                                | "inspectLinkRepository"
                                | "inspectLinkQr"
                                | "clearLinkReport"
                                | "readLinkReport"
                                | "approveLink"
                                | "dismissLink"
                                | "cancelLinkInspection"
                        )
                    ) =>
                {
                    "Link Inspection"
                }
                Action::Apply if operation == Some("editLinkInspection") => "Link Inspection",
                Action::Apply
                    if matches!(
                        operation,
                        Some("documentationAssets" | "documentationSnapshot")
                    ) || operation
                        .is_some_and(|value| value.starts_with("documentationSources")) =>
                {
                    "Documentation"
                }
                Action::WorkflowStep if operation == Some("forge.documents") => "Documentation",
                Action::WorkflowStep if operation == Some("forge.terminal") => "Terminal",
                Action::WorkflowStep if operation == Some("forge.indicator") => "Indicator",
                Action::WorkflowStep if operation == Some("forge.dataset") => "Dataset",
                Action::WorkflowStep if operation == Some("forge.content-redaction") => "Privacy",
                _ => row.action.component(),
            },
            app_version: self
                .app_version
                .as_deref()
                .filter(|value| stable_version(value)),
            details: row.details.as_ref(),
            outcome: row.outcome,
            action: row.action,
            actor: if permission {
                "local OS user"
            } else if row
                .details
                .as_ref()
                .is_some_and(|details| matches!(details.trigger, Some(Trigger::Agent)))
                || matches!(
                    operation,
                    Some("agentSpace" | "agentSchematic" | "agentPipeline")
                )
            {
                "Agent"
            } else if automatic {
                "Forge"
            } else {
                "local OS user"
            },
            actor_type: if automatic && !permission {
                "system"
            } else {
                "os-user"
            },
            target: if row.project_id.is_some() {
                "Project"
            } else {
                "Forge"
            },
            target_id: row.project_id,
            summary: operation
                .and_then(|key| row.action.operation(key))
                .map(|(_, label)| label)
                .unwrap_or_else(|| row.action.summary()),
            correlation_id: row.correlation_id,
            transport: if row.action.operational() {
                "desktop"
            } else {
                "desktop-ipc"
            },
            context: row.update_failure.as_ref(),
            error: row.error_code.as_deref().map(|code| EventError {
                kind: if matches!(row.outcome, Outcome::Denied) {
                    "AccessDenied"
                } else {
                    "OperationError"
                },
                code,
                message: error_message(code),
                cause: None,
                stack_trace: None,
            }),
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cursor {
    occurred_at: i64,
    sequence: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    storage: StorageStats,
    rows: Vec<serde_json::Value>,
    older: Option<Cursor>,
    space_low: bool,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Debug,
    Info,
    Warning,
    Error,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Filter {
    level: Option<Level>,
    query: Option<String>,
    limit: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageStats {
    event_count: u64,
    bytes: u64,
    retention_days: u32,
    max_events: i64,
    max_bytes: u64,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Maintenance {
    Prune,
    Clear,
    Retention { days: u32 },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cleanup {
    removed_events: u64,
    reclaimed_bytes: u64,
    storage: StorageStats,
}

struct Segment {
    path: PathBuf,
    started_at: i64,
    bytes: u64,
}

pub struct Diagnostics {
    db: Connection,
    root: PathBuf,
    _lock: File,
    active: Option<Segment>,
    maintenance_day: i64,
    retention_days: u32,
    space_checked: Option<(i64, bool)>,
}

impl Diagnostics {
    pub fn open(profile: &Path) -> Result<Self> {
        if !profile.is_absolute() {
            return Err(unavailable());
        }
        fs::create_dir_all(profile)?;
        let root = fs::canonicalize(profile)?.join("diagnostics");
        match fs::create_dir(&root) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error.into()),
        }
        let root_meta = fs::symlink_metadata(&root)?;
        if !root_meta.is_dir() || is_link(&root_meta) {
            return Err(unavailable());
        }
        for name in ["audit.sqlite", "audit.sqlite-journal", "diagnostics.lock"] {
            regular_if_present(&root.join(name))?;
        }
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(root.join("diagnostics.lock"))?;
        match lock.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => return Err(unavailable()),
            Err(TryLockError::Error(error)) => return Err(error.into()),
        }
        let db = Connection::open(root.join("audit.sqlite"))?;
        db.busy_timeout(Duration::from_secs(1))?;
        let schema: u32 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if schema > 1 {
            return Err(Error::UnsupportedSchema(schema));
        }
        db.execute_batch(
            "PRAGMA trusted_schema = OFF;
             PRAGMA journal_mode = DELETE;
             PRAGMA synchronous = FULL;
             PRAGMA page_size = 4096;
             PRAGMA cache_size = -1024;
             PRAGMA secure_delete = ON;
             PRAGMA max_page_count = 4096;
             CREATE TABLE IF NOT EXISTS events (
                 sequence INTEGER PRIMARY KEY AUTOINCREMENT,
                 occurred_at INTEGER NOT NULL,
                 payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB)) <= 6710)
             ) STRICT;
             CREATE INDEX IF NOT EXISTS events_time ON events(occurred_at DESC, sequence DESC);
             CREATE TABLE IF NOT EXISTS log_preferences (id INTEGER PRIMARY KEY CHECK(id=1), retention_days INTEGER NOT NULL CHECK(retention_days IN (7, 14, 30))) STRICT;
             INSERT OR IGNORE INTO log_preferences VALUES (1, 30);
             PRAGMA user_version = 1;",
        )?;
        let retention_days = db.query_row(
            "SELECT retention_days FROM log_preferences WHERE id=1",
            [],
            |row| row.get(0),
        )?;
        let mut store = Self {
            db,
            root,
            _lock: lock,
            active: None,
            maintenance_day: -1,
            retention_days,
            space_checked: None,
        };
        store.maintain(now()?)?;
        Ok(store)
    }

    pub fn record(&mut self, mut observation: Observation) -> Result<bool> {
        let at = now()?;
        self.maintain(at)?;
        let observed = observation
            .occurred_at
            .take()
            .filter(|time| (at - 300_000..=at).contains(time))
            .unwrap_or(at);
        self.record_at(observation, observed)?;
        Ok(self.space_low(at))
    }

    fn record_at(&mut self, mut observation: Observation, occurred_at: i64) -> Result<()> {
        observation.sanitize();
        let event = StoredEvent {
            id: Uuid::new_v4(),
            occurred_at,
            observation,
            app_version: Some(env!("CARGO_PKG_VERSION").into()),
        };
        if event.observation.action.operational() {
            let mut encoded = serde_json::to_vec(&event)?;
            encoded.push(b'\n');
            if encoded.len() > EVENT_BYTES {
                return Err(unavailable());
            }
            self.append_operational(&encoded, occurred_at)?;
        }
        let encoded = serde_json::to_string(&event)?;
        if encoded.len() > AUDIT_EVENT_BYTES {
            return Err(unavailable());
        }
        let cutoff = self.cutoff(occurred_at);
        let change = self.db.transaction()?;
        change.execute(
            "INSERT INTO events(occurred_at, payload) VALUES (?1, ?2)",
            params![occurred_at, encoded],
        )?;
        prune_audit(&change, cutoff)?;
        change.commit()?;
        Ok(())
    }

    fn cutoff(&self, at: i64) -> i64 {
        at - i64::from(self.retention_days) * DAY_MS
    }

    fn prune(&mut self, at: i64) -> Result<()> {
        let cutoff = self.cutoff(at);
        let change = self.db.transaction()?;
        prune_audit(&change, cutoff)?;
        change.commit()?;
        self.prune_segments(at, FILE_COUNT)?;
        self.maintenance_day = at / DAY_MS;
        Ok(())
    }

    fn maintain(&mut self, at: i64) -> Result<()> {
        if self.maintenance_day != at / DAY_MS {
            self.prune(at)?;
            self.compact(COMPACT_MIN_BYTES)?;
        }
        Ok(())
    }

    fn space_low(&mut self, at: i64) -> bool {
        if let Some((checked_at, low)) = self.space_checked
            && (checked_at..checked_at + 60_000).contains(&at)
        {
            return low;
        }
        let low = available_bytes(&self.root).is_ok_and(|free| free < DIRECTORY_BYTES);
        self.space_checked = Some((at, low));
        low
    }

    fn append_operational(&mut self, encoded: &[u8], at: i64) -> Result<()> {
        let additional = encoded.len() as u64;
        let rotate = self.active.as_ref().is_none_or(|segment| {
            segment.bytes + additional > FILE_BYTES || segment.started_at / DAY_MS != at / DAY_MS
        });
        if rotate {
            self.prune_segments(at, FILE_COUNT - 1)?;
            let path = self
                .root
                .join(format!("runtime-{at:013}-{}.jsonl", Uuid::new_v4()));
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)?;
            file.write_all(encoded)?;
            self.active = Some(Segment {
                path,
                started_at: at,
                bytes: additional,
            });
        } else if let Some(segment) = &mut self.active {
            regular_if_present(&segment.path)?;
            let mut file = OpenOptions::new().append(true).open(&segment.path)?;
            file.write_all(encoded)?;
            segment.bytes += additional;
        }
        Ok(())
    }

    fn segments(&self) -> Result<Vec<Segment>> {
        let mut entries = Vec::with_capacity(FILE_COUNT + 1);
        for entry in fs::read_dir(&self.root)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some((timestamp, uuid)) = name.to_str().and_then(|name| {
                name.strip_prefix("runtime-")?
                    .strip_suffix(".jsonl")?
                    .split_once('-')
            }) else {
                continue;
            };
            let Ok(started_at) = timestamp.parse::<i64>() else {
                continue;
            };
            if timestamp.len() != 13 || Uuid::parse_str(uuid).is_err() {
                continue;
            }
            let meta = fs::symlink_metadata(entry.path())?;
            if !meta.is_file() || is_link(&meta) {
                return Err(unavailable());
            }
            entries.push(Segment {
                path: entry.path(),
                started_at,
                bytes: meta.len(),
            });
            if entries.len() > 64 {
                return Err(unavailable());
            }
        }
        entries.sort_by(|a, b| (a.started_at, &a.path).cmp(&(b.started_at, &b.path)));
        Ok(entries)
    }

    fn prune_segments(&mut self, at: i64, limit: usize) -> Result<()> {
        let entries = self.segments()?;
        let excess = entries.len().saturating_sub(limit);
        for (index, entry) in entries.into_iter().enumerate() {
            if index < excess || entry.started_at < self.cutoff(at) || entry.bytes > FILE_BYTES {
                fs::remove_file(&entry.path)?;
                if self
                    .active
                    .as_ref()
                    .is_some_and(|active| active.path == entry.path)
                {
                    self.active = None;
                }
            }
        }
        Ok(())
    }

    pub fn maintain_now(&mut self) -> Result<()> {
        self.maintain(now()?)
    }

    fn storage(&self) -> Result<StorageStats> {
        let events: i64 = self
            .db
            .query_row("SELECT count(*) FROM events", [], |row| row.get(0))?;
        let mut bytes = 0u64;
        for name in ["audit.sqlite", "audit.sqlite-journal"] {
            let file = self.root.join(name);
            regular_if_present(&file)?;
            bytes = bytes.saturating_add(fs::metadata(file).map(|info| info.len()).unwrap_or(0));
        }
        for segment in self.segments()? {
            bytes = bytes.saturating_add(segment.bytes);
        }
        Ok(StorageStats {
            event_count: events as u64,
            bytes,
            retention_days: self.retention_days,
            max_events: AUDIT_EVENTS,
            max_bytes: DIRECTORY_BYTES,
        })
    }

    fn compact(&self, minimum: u64) -> Result<()> {
        let pages: i64 = self
            .db
            .pragma_query_value(None, "freelist_count", |row| row.get(0))?;
        let page_size: i64 = self
            .db
            .pragma_query_value(None, "page_size", |row| row.get(0))?;
        if pages != 0
            && pages.saturating_mul(page_size).unsigned_abs() >= minimum
            && available_bytes(&self.root).is_ok_and(|free| free >= DB_BYTES * 2)
        {
            self.db.execute_batch("VACUUM")?;
        }
        Ok(())
    }

    pub fn clean(&mut self, action: Maintenance) -> Result<Cleanup> {
        let at = now()?;
        let before = self.storage()?;
        match action {
            Maintenance::Clear => {
                let segments = self.segments()?;
                self.db.execute("DELETE FROM events", [])?;
                self.active = None;
                for segment in segments {
                    fs::remove_file(segment.path)?;
                }
            }
            Maintenance::Retention { days } => {
                if ![7, 14, RETENTION_DAYS].contains(&days) {
                    return Err(Error::Invalid("Choose 7, 14 or 30 days."));
                }
                let change = self.db.transaction()?;
                change.execute(
                    "UPDATE log_preferences SET retention_days=?1 WHERE id=1",
                    [days],
                )?;
                prune_audit(&change, at - i64::from(days) * DAY_MS)?;
                change.commit()?;
                self.retention_days = days;
                self.prune_segments(at, FILE_COUNT)?;
            }
            Maintenance::Prune => self.prune(at)?,
        }
        self.compact(0)?;
        let storage = self.storage()?;
        Ok(Cleanup {
            removed_events: before.event_count.saturating_sub(storage.event_count),
            reclaimed_bytes: before.bytes.saturating_sub(storage.bytes),
            storage,
        })
    }

    pub fn page(&mut self, cursor: Option<Cursor>, filter: Filter) -> Result<Page> {
        let at = now()?;
        self.maintain(at)?;
        let space_low = self.space_low(at);
        let storage = self.storage()?;
        let limit = filter.limit.unwrap_or(PAGE);
        let query = filter.query.unwrap_or_default().trim().to_lowercase();
        if !(1..=PAGE).contains(&limit) || query.chars().count() > 96 {
            return Err(Error::Invalid("Invalid log filter."));
        }
        let mut output = Vec::with_capacity(limit);
        let mut page_cursor = None;
        let mut statement = self.db.prepare(
            "SELECT occurred_at, sequence, payload FROM events
             WHERE occurred_at >= ?1 AND (occurred_at, sequence) < (?2, ?3)
             ORDER BY occurred_at DESC, sequence DESC",
        )?;
        let cursor = cursor.unwrap_or(Cursor {
            occurred_at: i64::MAX,
            sequence: i64::MAX,
        });
        let mut rows = statement.query(params![
            self.cutoff(at),
            cursor.occurred_at,
            cursor.sequence
        ])?;
        let mut older = None;
        while let Some(row) = rows.next()? {
            let Some(record) = parse_record(&row.get::<_, String>(2)?)? else {
                continue;
            };
            let event = record.event();
            if matches!(
                event
                    .details
                    .and_then(|details| details.operation.as_deref()),
                Some("addTranslationTrainer" | "editTranslationTrainer")
            ) || filter.level.is_some_and(|level| event.severity != level)
                || !search_matches(&event, &query)
            {
                continue;
            }
            if output.len() == limit {
                older = page_cursor;
                break;
            }
            output.push(serde_json::to_value(event)?);
            page_cursor = Some(Cursor {
                occurred_at: row.get(0)?,
                sequence: row.get(1)?,
            });
        }
        Ok(Page {
            rows: output,
            older,
            space_low,
            storage,
        })
    }
}

fn search_matches(event: &Event<'_>, query: &str) -> bool {
    if let Some(component) = query.strip_prefix("component:") {
        let component = component.trim();
        return (component.eq_ignore_ascii_case("agents") && event.actor == "Agent")
            || (component.eq_ignore_ascii_case("research")
                && event
                    .details
                    .and_then(|d| d.operation.as_deref())
                    .is_some_and(|op| {
                        matches!(op, "aiFinding" | "aiMeasure" | "aiExtract" | "aiResearch")
                    }))
            || event.component.eq_ignore_ascii_case(component)
            || matches!(
                (component, event.component),
                ("layout", "Framework") | ("scheme", "Schematic") | ("canvas", "Schematic")
            );
    }
    query.is_empty()
        || [
            Some(event.summary),
            Some(event.component),
            event.app_version,
            event.error.as_ref().map(|error| error.code),
            event.error.as_ref().and_then(|error| error.message),
            event
                .details
                .and_then(|details| details.operation.as_deref()),
            event
                .details
                .and_then(|details| details.trigger.map(Trigger::search_text)),
            event
                .details
                .and_then(|details| details.render_backend.map(RenderBackend::search_text)),
            event
                .details
                .and_then(|details| details.monitor_kind.map(MonitorKind::label)),
            event
                .details
                .filter(|details| details.groups_changed.is_some())
                .map(|_| "group membership"),
            event.details.and_then(|details| {
                details
                    .cleaning_mode
                    .map(crate::workflow::CleanerMode::label)
            }),
            event
                .details
                .filter(|details| details.render_fallback == Some(true))
                .map(|_| "fallback"),
        ]
        .into_iter()
        .flatten()
        .any(|field| field.to_lowercase().contains(query))
        || [
            Some(event.id),
            Some(event.correlation_id),
            event.target_id,
            event.details.and_then(|details| details.node_id),
        ]
        .into_iter()
        .flatten()
        .any(|id| id.to_string().contains(query))
}

fn prune_audit(db: &Connection, cutoff: i64) -> Result<()> {
    db.execute("DELETE FROM events WHERE occurred_at < ?1", [cutoff])?;
    db.execute(
        "DELETE FROM events WHERE (occurred_at, sequence) < (
            SELECT occurred_at, sequence FROM events ORDER BY occurred_at DESC, sequence DESC
            LIMIT 1 OFFSET ?1
        )",
        [AUDIT_EVENTS - 1],
    )?;
    Ok(())
}

fn parse_record(encoded: &str) -> Result<Option<StoredEvent>> {
    if encoded.len() > EVENT_BYTES {
        return Err(unavailable());
    }
    let mut event: StoredEvent = serde_json::from_str(encoded)?;
    // Check before sanitizing operation names, so obsolete events never appear as generic workflow runs.
    if matches!(
        event
            .observation
            .details
            .as_ref()
            .and_then(|details| details.operation.as_deref()),
        Some(
            "forge.semantic-deidentification"
                | "retiredWorkflow"
                | "reviewDisclosure"
                | "approveDisclosure"
                | "suggestDisclosureOrder"
        )
    ) {
        return Ok(None);
    }
    event.observation.occurred_at = None;
    event.observation.sanitize();
    Ok(Some(event))
}

fn now() -> Result<i64> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| unavailable())?;
    i64::try_from(elapsed.as_millis()).map_err(|_| unavailable())
}

fn regular_if_present(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && !is_link(&meta) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Ok(_) => Err(unavailable()),
        Err(error) => Err(error.into()),
    }
}

fn unavailable() -> Error {
    Error::Link("LOGS_UNAVAILABLE", "Forge diagnostics are unavailable")
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Profile(PathBuf);

    impl Profile {
        fn new() -> Self {
            Self(std::env::temp_dir().join(format!("forge-log-test-{}", Uuid::new_v4())))
        }
    }

    impl Drop for Profile {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn observation(action: Action, outcome: Outcome, code: Option<&str>) -> Observation {
        Observation {
            update_failure: None,
            details: None,
            occurred_at: None,
            action,
            outcome,
            correlation_id: Uuid::new_v4(),
            project_id: None,
            error_code: code.map(str::to_owned),
        }
    }

    #[test]
    fn archives_project_and_node_aliases_are_scoped_to_each_export() {
        let profile = Profile::new();
        let mut store = Diagnostics::open(&profile.0).unwrap();
        let project = Uuid::new_v4();
        let node = Uuid::new_v4();
        let mut event = observation(Action::RunMetadata, Outcome::Error, Some("ASSET_INTEGRITY"));
        let correlation = event.correlation_id;
        event.project_id = Some(project);
        event.details = Some(EventDetails {
            node_id: Some(node),
            ..EventDetails::default()
        });
        store.record_at(event, now().unwrap()).unwrap();

        let export = |store: &mut Diagnostics, name| {
            let destination = profile.0.join(name);
            store.export(&destination, None).unwrap();
            let mut archive = zip::ZipArchive::new(File::open(destination).unwrap()).unwrap();
            let audit: serde_json::Value =
                serde_json::from_reader(archive.by_name("events.jsonl").unwrap()).unwrap();
            let errors: Vec<serde_json::Value> =
                serde_json::from_reader(archive.by_name("errors.json").unwrap()).unwrap();
            assert_eq!(errors.as_slice(), std::slice::from_ref(&audit));
            assert_eq!(audit["correlationId"], correlation.to_string());
            assert_ne!(audit["targetId"], project.to_string());
            assert_ne!(audit["details"]["nodeId"], node.to_string());
            assert!(audit["targetId"].is_string());
            assert!(audit["details"]["nodeId"].is_string());
            audit
        };
        let first = export(&mut store, "first.zip");
        let second = export(&mut store, "second.zip");
        assert_ne!(first["id"], second["id"]);
        assert_ne!(first["targetId"], second["targetId"]);
        assert_ne!(first["details"]["nodeId"], second["details"]["nodeId"]);
    }

    #[test]
    fn keeps_bounded_audit_with_stable_pages_and_strips_unknown_diagnostics() {
        let profile = Profile::new();
        let mut store = Diagnostics::open(&profile.0).unwrap();
        assert_eq!(
            Diagnostics::open(&profile.0).err().unwrap().code(),
            "LOGS_UNAVAILABLE"
        );
        let at = now().unwrap();
        store
            .record_at(
                observation(Action::Archive, Outcome::Success, None),
                at - AGE_MS - 1,
            )
            .unwrap();
        // Seed a complete retained window so the next real append exercises the count
        // boundary in the same transaction. The 10,000 records share one timestamp.
        let encoded = serde_json::to_string(&StoredEvent {
            id: Uuid::new_v4(),
            occurred_at: at,
            observation: observation(Action::Apply, Outcome::Success, None),
            app_version: None,
        })
        .unwrap();
        store.db.execute(
            "WITH RECURSIVE sequence(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM sequence WHERE n < ?3)
             INSERT INTO events(occurred_at, payload) SELECT ?1, ?2 FROM sequence",
            params![at, encoded, AUDIT_EVENTS],
        ).unwrap();
        store
            .record_at(
                observation(
                    Action::BackupInspect,
                    Outcome::Error,
                    Some("Bearer synthetic secret"),
                ),
                at,
            )
            .unwrap();
        let count: i64 = store
            .db
            .query_row("SELECT count(*) FROM events", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, AUDIT_EVENTS);
        let page = store.page(None, Filter::default()).unwrap();
        assert_eq!(page.rows.len(), PAGE);
        assert_eq!(page.rows[0]["error"]["code"], "UNCLASSIFIED");
        let first_cursor = page.older.unwrap();
        assert_eq!(first_cursor.occurred_at, at);
        let next = store.page(Some(first_cursor), Filter::default()).unwrap();
        assert_eq!(
            next.older.unwrap().sequence,
            first_cursor.sequence - PAGE as i64
        );
        let aged: i64 = store
            .db
            .query_row(
                "SELECT count(*) FROM events WHERE occurred_at < ?1",
                [at - AGE_MS],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(aged, 0);
    }

    #[test]
    fn distinguishes_deferred_update_checks_and_searches_scope_and_group_details() {
        let profile = Profile::new();
        let mut store = Diagnostics::open(&profile.0).unwrap();
        let at = now().unwrap();
        let mut limited = observation(
            Action::UpdateCheck,
            Outcome::Warning,
            Some("UPDATE_CHECK_RATE_LIMITED"),
        );
        limited.update_failure = Some(UpdateFailureContext {
            stage: UpdateFailureStage::Metadata,
            code: UpdateFailureCode::ChannelIndexHttp,
            http: Some(UpdateHttpFailure {
                status: 403,
                endpoint: UpdateHttpEndpoint::GitHubApi,
            }),
            retry_after_seconds: Some(60),
            installed_version_verified: Some(true),
        });
        store.record_at(limited, at).unwrap();

        let mut scope = observation(
            Action::PipelinePreview,
            Outcome::Warning,
            Some("EXPOSURE_GPU_RENDER"),
        );
        scope.details = Some(EventDetails {
            operation: Some("exposureCpuFallback".into()),
            monitor_kind: Some(MonitorKind::Zebra),
            ..Default::default()
        });
        store.record_at(scope, at).unwrap();
        let mut moved = observation(Action::Apply, Outcome::Success, None);
        moved.details = Some(EventDetails {
            operation: Some("moveSelection".into()),
            groups_changed: Some(2),
            ..Default::default()
        });
        store.record_at(moved, at).unwrap();

        let mut find = |query: &str| {
            let rows = store
                .page(
                    None,
                    Filter {
                        query: Some(query.into()),
                        ..Default::default()
                    },
                )
                .unwrap()
                .rows;
            assert_eq!(rows.len(), 1, "{query}");
            rows.into_iter().next().unwrap()
        };
        let update = find("UPDATE_CHECK_RATE_LIMITED");
        assert_eq!(update["severity"], "warning");
        assert_eq!(update["context"]["retryAfterSeconds"], 60);
        assert_eq!(update["context"]["installedVersionVerified"], true);
        let monitor = find("Zebra Monitor");
        assert_eq!(monitor["component"], "Pipeline");
        assert_eq!(monitor["details"]["monitorKind"], "zebra");
        let group = find("group membership");
        assert_eq!(group["severity"], "debug");
        assert_eq!(group["details"]["groupsChanged"], 2);
    }

    #[test]
    fn ai_operations_filter_private_details_and_keep_local_decisions_separate() {
        let profile = Profile::new();
        let mut store = Diagnostics::open(&profile.0).unwrap();
        let at = now().unwrap();
        for (action, key) in [
            (Action::AiWorkspace, "aiResearch"),
            (Action::AiWorkspace, "aiToolWrite"),
            (Action::AiWorkspace, "secret query"),
            (Action::WorkflowStep, "agentLocalAccess"),
            (Action::WorkflowStep, "forge.development"),
        ] {
            let mut row = observation(action, Outcome::Success, None);
            row.details = Some(EventDetails {
                operation: Some(key.into()),
                trigger: (key == "aiToolWrite" || key == "agentLocalAccess")
                    .then_some(Trigger::Agent),
                ..Default::default()
            });
            store.record_at(row, at).unwrap();
        }
        let mut query = |text: &str| {
            store
                .page(
                    None,
                    Filter {
                        query: Some(text.into()),
                        ..Default::default()
                    },
                )
                .unwrap()
                .rows
        };
        assert_eq!(query("component:ai workspace").len(), 4);
        assert_eq!(query("component:research").len(), 1);
        assert_eq!(query("component:agents").len(), 2);
        assert_eq!(query("Local · Project access")[0]["actor"], "local OS user");
        assert!(query("secret query").is_empty());
    }

    #[test]
    fn filters_typed_details_and_removes_expired_or_cleared_events() {
        let profile = Profile::new();
        let mut store = Diagnostics::open(&profile.0).unwrap();
        let at = now().unwrap();
        store
            .record_at(
                observation(Action::Archive, Outcome::Success, None),
                at - DAY_MS * 9,
            )
            .unwrap();
        store
            .record_at(observation(Action::Start, Outcome::Success, None), at)
            .unwrap();
        let mut moved = observation(Action::Apply, Outcome::Success, None);
        moved.details = Some(EventDetails {
            operation: Some("move".into()),
            duration_ms: Some(24),
            ..Default::default()
        });
        store.record_at(moved, at).unwrap();
        let mut rejected = observation(Action::Apply, Outcome::Error, Some("REVISION_CONFLICT"));
        rejected.details = Some(EventDetails {
            operation: Some("secret filename".into()),
            ..Default::default()
        });
        store.record_at(rejected, at).unwrap();
        let filter = Filter {
            level: Some(Level::Debug),
            query: Some("MOVE OBJECT".into()),
            limit: Some(1),
        };
        let page = store.page(None, filter).unwrap();
        assert_eq!(page.rows.len(), 1);
        assert_eq!(page.rows[0]["details"]["durationMs"], 24);
        assert_eq!(page.rows[0]["appVersion"], env!("CARGO_PKG_VERSION"));
        assert!(page.older.is_none());
        let redacted = store
            .page(
                None,
                Filter {
                    query: Some("secret filename".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(redacted.rows.is_empty());
        let result = store.clean(Maintenance::Retention { days: 7 }).unwrap();
        assert_eq!(result.removed_events, 1);
        assert_eq!(result.storage.event_count, 3);
        let preserved = store.root.join("outside-log-store.txt");
        fs::write(&preserved, "keep").unwrap();
        let cleared = store.clean(Maintenance::Clear).unwrap();
        assert_eq!(cleared.removed_events, 3);
        assert_eq!(cleared.storage.event_count, 0);
        assert!(store.segments().unwrap().is_empty());
        assert_eq!(fs::read_to_string(preserved).unwrap(), "keep");
        drop(store);
        let mut reopened = Diagnostics::open(&profile.0).unwrap();
        let page = reopened.page(None, Filter::default()).unwrap();
        assert_eq!(page.storage.retention_days, 7);
        assert!(page.rows.is_empty());
    }

    #[test]
    fn metadata_component_keeps_runtime_and_cleaning_separate_from_release_metadata() {
        let profile = Profile::new();
        let mut store = Diagnostics::open(&profile.0).unwrap();
        let at = now().unwrap();
        let mut runtime = observation(
            Action::RunMetadata,
            Outcome::Error,
            Some("METADATA_RUNTIME_INSTALL"),
        );
        runtime.details = Some(EventDetails {
            operation: Some("metadataRuntime".into()),
            duration_ms: Some(50),
            ..Default::default()
        });
        store.record_at(runtime, at).unwrap();
        let mut cleaning = observation(
            Action::WorkflowStep,
            Outcome::Warning,
            Some("CLEAN_PARTIAL"),
        );
        cleaning.details = Some(EventDetails {
            operation: Some("forge.metadata-cleaner".into()),
            completed: Some(2),
            failed: Some(1),
            ..Default::default()
        });
        store.record_at(cleaning, at + 1).unwrap();
        store
            .record_at(
                observation(Action::UpdateCheck, Outcome::Success, None),
                at + 2,
            )
            .unwrap();

        let page = store
            .page(
                None,
                Filter {
                    query: Some("component:Metadata".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(page.rows.len(), 2);
        assert_eq!(page.rows[0]["summary"], "Run Metadata Cleaner");
        assert_eq!(page.rows[0]["details"]["failed"], 1);
        assert_eq!(page.rows[1]["action"], "run-metadata");
        assert_eq!(page.rows[1]["actor"], "Forge");
        assert_eq!(page.rows[1]["summary"], "Prepare signed Metadata runtime");
        assert_eq!(page.rows[1]["error"]["code"], "METADATA_RUNTIME_INSTALL");
    }

    #[test]
    fn rotates_runtime_by_size_and_day_and_cleans_expired_segments() {
        let profile = Profile::new();
        let mut store = Diagnostics::open(&profile.0).unwrap();
        let at = now().unwrap();
        let retired = store.root.join(format!(
            "runtime-{:013}-{}.jsonl",
            at - AGE_MS - 1,
            Uuid::new_v4()
        ));
        File::create(&retired).unwrap();
        store
            .record_at(observation(Action::Start, Outcome::Success, None), at)
            .unwrap();
        assert!(!retired.exists());
        let active = store.active.as_mut().unwrap();
        let original = active.path.clone();
        OpenOptions::new()
            .write(true)
            .open(&original)
            .unwrap()
            .set_len(FILE_BYTES - 1)
            .unwrap();
        active.bytes = FILE_BYTES - 1;
        store
            .record_at(observation(Action::Exit, Outcome::Success, None), at + 1)
            .unwrap();
        assert_ne!(store.active.as_ref().unwrap().path, original);
        assert_eq!(fs::metadata(original).unwrap().len(), FILE_BYTES - 1);
        for day in 1..=FILE_COUNT as i64 + 1 {
            store
                .record_at(
                    observation(Action::Start, Outcome::Success, None),
                    at + day * DAY_MS,
                )
                .unwrap();
        }
        let retained = store.segments().unwrap();
        assert_eq!(retained.len(), FILE_COUNT);
        assert!(retained.iter().all(|file| file.bytes < FILE_BYTES));
    }
}
