use std::{
    borrow::Cow,
    collections::BTreeMap,
    fs::{self, File, OpenOptions, TryLockError},
    io::Write,
    ops::Range,
    path::{Path, PathBuf},
    time::Duration,
};

use cap_std::{ambient_authority, fs::Dir};
use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    AssetFormat, AssetPreview, AssetRef, Change, Content, DataLink, DataType, DirectoryChange,
    DirectoryListing, DirectorySelection, Error, GalleryItem, ImportItem, ImportProgress,
    ImportRequest, ImportResult, Node, Position, Result, Space, Viewport,
    assets::{
        AssetStore, ImportBatch, MAX_BATCH_BYTES, MAX_FILE_BYTES, MAX_FILES,
        MAX_SPACE_IMPORT_BYTES, source_name,
    },
    data_links::{self, GALLERY, Gallery, gallery, is_image, readable_link, set_gallery},
    dataset::{self, Dataset},
    directory::{self, DIRECTORY_TYPE},
    model::validate_label,
    scheme,
    video::is_video,
};

mod analysis;
mod backup;
mod cinema;
mod clipboard;
mod content_redaction;
mod dataset_sources;
mod editor;
mod file_filters;
mod gallery_input;
mod imported_sources;
mod intelligent;
mod live_editor;
mod metadata_cleaner;
#[doc(hidden)]
pub use content_redaction::run_raster_redaction_worker;
pub(crate) use content_redaction::sequence::psb_display;
pub use content_redaction::{
    DraftRasterSet, PdfRedactionRender, PreparedRedactionPdf, RedactionDraftAction,
    RedactionDraftEdit, RedactionMaskCopy, RedactionRegion,
};
pub use metadata_cleaner::{FlattenedCleanerPdf, PreparedCleanerArchive, PreparedCleanerRaster};
#[doc(hidden)]
pub use privacy::archive::verify as verify_privacy_zip;
mod privacy;
pub use privacy::av::verify as verify_privacy_av;
pub use privacy::pdf_source::run as run_privacy_pdf_source_worker;
#[doc(hidden)]
pub use privacy::scene::verify as verify_privacy_glb;
mod research;
pub(crate) mod semantic;
pub use semantic::{PreparedSemanticPdf, SemanticRender, visual::VisualResult};
mod sources;
mod workflow;
pub use analysis::{
    AnalysisPhase, ComparisonMediaSelection, ComparisonRequest, ComparisonSide,
    MetadataComparisonSide, MetadataRequest, MetadataSummary, PaletteFrame, PaletteRequest,
    PaletteStatus, PaletteSummary,
};
pub use backup::BackupInfo;
pub use backup::{
    PreparedUpdateBackup, RecoveredUpdateBackup, UpdateBackupInfo, UpdateBackupReceipt,
    UpdateBackupScope, UpdateProjectScope, open_update_backup, prepare_update_backup,
};
pub use backup::{
    SettingsBackupInfo, create_settings_backup, inspect_settings_backup, read_settings_backup,
};
pub use clipboard::ClipboardAttachment;
pub use editor::{EditorExportRequest, EditorPreviewRequest};
pub use imported_sources::RefreshImportedAssets;
pub use research::ResearchStatus;
use sources::LinkedCollection;
pub use sources::{LinkedFilePage, SourceFile};
pub use workflow::{DocumentaryPage, workflow_zip};

const SCHEMA: u32 = 1;
const MAX_SPACE_BYTES: usize = 32 * 1024 * 1024;

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    format: String,
    project_id: Uuid,
    schema_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_project_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditRequest {
    pub operation_id: Uuid,
    pub base_revision: i64,
    pub change: Change,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReplaceAssetRequest {
    pub operation_id: Uuid,
    pub base_revision: i64,
    pub node_id: Uuid,
    pub version_id: Uuid,
    pub source: PathBuf,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditTextAssetRequest {
    pub operation_id: Uuid,
    pub base_revision: i64,
    pub node_id: Uuid,
    pub version_id: Uuid,
    pub text: String,
}

struct AssetUpdateTarget {
    operation_id: Uuid,
    base_revision: i64,
    node_id: Uuid,
    version_id: Uuid,
}

enum AssetUpdate<'a> {
    File(&'a Path),
    Text(&'a str),
    ExternalDocument(&'a Path),
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectView {
    pub space: Space,
    pub revision: i64,
    pub viewport: Viewport,
    pub can_undo: bool,
    pub can_redo: bool,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub dataset_sheet_sources: BTreeMap<Uuid, BTreeMap<usize, Uuid>>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub editor_outputs: BTreeMap<Uuid, AssetRef>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub pipeline_inputs: BTreeMap<Uuid, (Uuid, AssetRef)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_links: Option<Vec<DataLink>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub missing_assets: Vec<backup::MissingAsset>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetPage {
    pub source_revision: String,
    pub total: usize,
    pub next_offset: Option<usize>,
    pub items: Vec<AssetRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_dimensions: Option<std::collections::BTreeMap<Uuid, [u32; 2]>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedText {
    pub source_revision: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_text: Option<String>,
}

struct Navigation {
    undo: Option<i64>,
    redo: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RevisionEntry {
    pub revision: i64,
    pub actor: String,
    pub reason: String,
    pub occurred_at: String,
    pub digest: String,
}

pub struct Project {
    connection: Connection,
    id: Uuid,
    source_project_id: Option<Uuid>,
    root: Dir,
    canonical_root: PathBuf,
    editor_outputs: std::collections::HashMap<Uuid, live_editor::Output>,
    dataset_csv_outputs: std::collections::HashMap<Uuid, Vec<(AssetRef, File)>>,
    cleaner_outputs: std::collections::HashMap<Uuid, metadata_cleaner::Batch>,
    redaction_outputs: std::collections::HashMap<Uuid, content_redaction::Batch>,
    redaction_drafts: content_redaction::drafts::DraftStore,
    semantic_outputs: std::collections::HashMap<Uuid, semantic::Batch>,
    semantic_visual: semantic::visual::Scans,
    _lock: File,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChecklistRecordPage {
    pub source_revision: String,
    pub total: usize,
    pub next_offset: Option<usize>,
    pub groups: Vec<crate::ChecklistGroup>,
    pub rows: Vec<crate::ChecklistItem>,
}

impl Project {
    /// Use the existing writer lease with a separate SQLite connection for one import.
    /// Core keeps other project writes queued until the import finishes.
    pub fn import_worker(&self) -> Result<Self> {
        let db_path = self.canonical_root.join(".forge/workspace.sqlite");
        check_file(&db_path)?;
        let connection = Connection::open_with_flags(
            db_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        connection.busy_timeout(Duration::from_secs(2))?;
        connection.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;",
        )?;
        Ok(Self {
            connection,
            id: self.id,
            source_project_id: self.source_project_id,
            root: self.root.try_clone()?,
            canonical_root: self.canonical_root.clone(),
            editor_outputs: Default::default(),
            dataset_csv_outputs: Default::default(),
            cleaner_outputs: Default::default(),
            redaction_outputs: Default::default(),
            redaction_drafts: Default::default(),
            semantic_outputs: Default::default(),
            semantic_visual: semantic::visual::Scans::new(),
            _lock: self._lock.try_clone()?,
        })
    }
    pub fn check_git_card(&self, node_id: Uuid) -> Result<()> {
        let (space, _, _) = self.read_head()?;
        if space.nodes.iter().any(|node| node.id == node_id && matches!(
            &node.content, Content::Portal { type_id, schema_version: 1, .. } if type_id == crate::git::TYPE_ID
        )) {
            Ok(())
        } else {
            Err(Error::Invalid("Open a Git card in this project"))
        }
    }

    pub fn directory_listing(&self, node_id: Uuid, folder: &[String]) -> Result<DirectoryListing> {
        self.list_directory(node_id, folder, false)
    }

    pub fn browse_directory(&self, node_id: Uuid, folder: &[String]) -> Result<DirectoryListing> {
        self.list_directory(node_id, folder, true)
    }

    fn list_directory(
        &self,
        node_id: Uuid,
        folder: &[String],
        metadata_only: bool,
    ) -> Result<DirectoryListing> {
        self.directory_revision(node_id)?;
        directory::list(&self.root, folder, metadata_only)
    }

    pub fn directory_selection_version(
        &self,
        node_id: Uuid,
        entry: &DirectorySelection,
    ) -> Result<String> {
        self.directory_revision(node_id)?;
        directory::selection_version(&self.root, entry)
    }

    pub fn directory_preview(
        &self,
        node_id: Uuid,
        entry: &DirectorySelection,
    ) -> Result<AssetPreview> {
        self.directory_revision(node_id)?;
        let format = AssetFormat::from_path(Path::new(&entry.name))?;
        if !is_image(format) {
            return Err(Error::Invalid("Choose a supported Directory image"));
        }
        let mut bytes = Vec::new();
        directory::read_media(&self.root, entry, 32 * 1024 * 1024, &mut bytes)?;
        crate::assets::preview_image(bytes, format)
    }

    pub fn export_directory_video(
        &self,
        node_id: Uuid,
        entry: &DirectorySelection,
        destination: &Path,
    ) -> Result<()> {
        self.directory_revision(node_id)?;
        let format = AssetFormat::from_path(Path::new(&entry.name))?;
        if !destination.is_absolute()
            || !is_video(format)
            || AssetFormat::from_path(destination)? != format
        {
            return Err(Error::Invalid("Choose a supported Directory video"));
        }
        crate::assets::publish_export(destination, |output| {
            directory::read_media(&self.root, entry, crate::assets::MAX_FILE_BYTES, output)
        })
    }

    pub fn change_directory(
        &self,
        node_id: Uuid,
        base_revision: i64,
        change: DirectoryChange,
    ) -> Result<()> {
        let current = self.directory_revision(node_id)?;
        if base_revision != current {
            return Err(Error::StaleRevision { current });
        }
        let paths = match &change {
            DirectoryChange::Rename {
                parent,
                name,
                new_name,
                ..
            } => Some((
                (parent.as_slice(), name.as_str()),
                (parent.as_slice(), new_name.as_str()),
            )),
            DirectoryChange::Move {
                parent,
                name,
                destination,
                ..
            } => Some((
                (parent.as_slice(), name.as_str()),
                (destination.as_slice(), name.as_str()),
            )),
            _ => None,
        };
        let Some(((parent, name), (destination, new_name))) = paths else {
            return directory::change(&self.root, change);
        };
        let join = |folder: &[String], name: &str| {
            folder
                .iter()
                .map(String::as_str)
                .chain(std::iter::once(name))
                .collect::<Vec<_>>()
                .join("/")
        };
        let from = join(parent, name);
        let to = join(destination, new_name);
        let txn = self.connection.unchecked_transaction()?;
        let affected = {
            let mut query = txn.prepare(
                "SELECT DISTINCT relative_path FROM asset_locations
                 WHERE relative_path=?1 OR substr(relative_path,1,length(?1)+1)=?1||'/'",
            )?;
            let rows = query.query_map([&from], |row| row.get::<_, String>(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for previous in affected {
            let replacement = format!("{to}{}", &previous[from.len()..]);
            if !crate::assets::valid_storage_path(&replacement) {
                return Err(Error::Invalid(
                    "Choose a portable name for the linked project file",
                ));
            }
            txn.execute(
                "UPDATE asset_locations SET relative_path=?1 WHERE relative_path=?2",
                params![replacement, previous],
            )?;
        }
        directory::change(&self.root, change)?;
        txn.commit()?;
        Ok(())
    }

    fn directory_revision(&self, node_id: Uuid) -> Result<i64> {
        let (space, revision, _) = self.read_head()?;
        if space.nodes.iter().any(|node| node.id == node_id && matches!(
            &node.content, Content::Portal { type_id, schema_version: 1, .. } if type_id == DIRECTORY_TYPE
        )) {
            Ok(revision)
        } else {
            Err(Error::Invalid("Open a Directory card in this project"))
        }
    }

    pub fn create_in(parent: &Path, title: String) -> Result<Self> {
        validate_label(&title)?;
        directory::component(&title, false).map_err(|_| {
            Error::Invalid("Use a project name that is also a valid Windows folder name")
        })?;
        check_directory(parent)?;
        let root = fs::canonicalize(parent)?.join(&title);
        match fs::create_dir(&root) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                return Err(Error::Link(
                    "PROJECT_FOLDER_EXISTS",
                    "A folder or file with that project name already exists. Choose another name or location.",
                ));
            }
            Err(error) => return Err(error.into()),
        }
        let created = Self::create(&root, title);
        if created.is_err() {
            let _ = fs::remove_dir(&root);
        }
        created
    }

    pub fn create(root: &Path, title: String) -> Result<Self> {
        validate_label(&title)?;
        check_directory(root)?;
        if fs::read_dir(root)?.next().transpose()?.is_some() {
            return Err(Error::AlreadyExists);
        }
        let id = Uuid::new_v4();
        let staging = root.join(format!(".forge-create-{id}"));
        fs::create_dir(&staging)?;
        let result = (|| {
            let manifest = Manifest {
                format: "forge-project".into(),
                project_id: id,
                schema_version: SCHEMA,
                source_project_id: None,
            };
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(staging.join("project.json"))?;
            serde_json::to_writer_pretty(&mut file, &manifest)?;
            file.write_all(b"\n")?;
            file.sync_all()?;
            drop(file);
            let database = Connection::open(staging.join("workspace.sqlite"))?;
            database.execute_batch(include_str!("schema-v1.sql"))?;
            let state = Space {
                project_id: id,
                title,
                nodes: vec![],
                groups: vec![],
                links: vec![],
            };
            let snapshot = encode(&state)?;
            let viewport = encode(&Viewport::default())?;
            database.execute(
                "INSERT INTO head(id, revision, viewport) VALUES (1, 0, ?1)",
                [viewport],
            )?;
            database.execute(
                "INSERT INTO revisions(revision, operation_id, actor, reason, snapshot, digest)
                 VALUES (0, ?1, 'local-user', 'createProject', ?2, ?3)",
                params![Uuid::new_v4().to_string(), &snapshot, digest(&snapshot)],
            )?;
            database.close().map_err(|(_, error)| error)?;
            publish_new_project(root, &staging)?;
            Self::open(root)
        })();
        if result.is_err() && staging.exists() {
            // The stage was created by this call and only contains known project files.
            for name in [
                "workspace.sqlite-journal",
                "workspace.sqlite",
                "project.json",
            ] {
                let _ = fs::remove_file(staging.join(name));
            }
            let _ = fs::remove_dir(&staging);
        }
        result
    }

    pub fn open(root: &Path) -> Result<Self> {
        Self::open_expected(root, None)
    }

    pub fn delete_from_disk(root: &Path, expected_project_id: Uuid) -> Result<Option<PathBuf>> {
        if !root.is_absolute() || expected_project_id.is_nil() {
            return Err(Error::Invalid("Choose a registered Forge project folder"));
        }
        read_project_manifest(root, Some(expected_project_id))?;
        let canonical = fs::canonicalize(root)?;
        let (Some(parent), Some(name)) = (canonical.parent(), canonical.file_name()) else {
            return Err(Error::Invalid(
                "A filesystem root cannot be deleted as a project",
            ));
        };
        let project = Self::open_expected(&canonical, Some(expected_project_id))?;
        let directory = Dir::open_ambient_dir(parent, ambient_authority())?;
        let staged = format!(".forge-deleting-{}", Uuid::new_v4());
        let staged_path = parent.join(&staged);
        // Windows rejects directory renames while a handle inside the directory is open.
        // On that platform, recheck the writer lock at the new path before erasing anything.
        drop(project.connection);
        drop(project.root);
        #[cfg(windows)]
        drop(project._lock);
        directory.rename(name, &directory, &staged).map_err(|_| {
            Error::Link("PROJECT_DELETE_IO", "Could not move the project folder for deletion. Close files using the folder and try again.")
        })?;
        #[cfg(windows)]
        let checked = Self::open_expected(&staged_path, Some(expected_project_id)).map(drop);
        #[cfg(not(windows))]
        let checked = read_project_manifest(&staged_path, Some(expected_project_id))
            .map(|_| drop(project._lock));
        if let Err(error) = checked {
            if !directory.exists(name) {
                let _ = directory.rename(&staged, &directory, name);
            }
            return Err(error);
        }
        match directory.remove_dir_all(&staged) {
            Ok(()) => Ok(None),
            Err(_) => Ok(Some(staged_path)),
        }
    }

    pub fn open_expected(root: &Path, expected_project_id: Option<Uuid>) -> Result<Self> {
        let (metadata, manifest) = read_project_manifest(root, expected_project_id)?;
        let lock_path = metadata.join("writer.lock");
        match fs::symlink_metadata(&lock_path) {
            Ok(metadata) if !metadata.is_file() || is_link(&metadata) => {
                return Err(Error::Invalid("Project lock path must be an ordinary file"));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(lock_path)?;
        match lock.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => return Err(Error::Locked),
            Err(TryLockError::Error(error)) => return Err(Error::Io(error)),
        }
        let db_path = metadata.join("workspace.sqlite");
        check_file(&db_path)?;
        let connection = Connection::open_with_flags(
            db_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        connection.busy_timeout(Duration::from_secs(2))?;
        let application: i32 =
            connection.pragma_query_value(None, "application_id", |row| row.get(0))?;
        if application != 0x464F5247 {
            return Err(Error::Corrupt("Database does not belong to Forge"));
        }
        let schema: u32 = connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if schema != SCHEMA {
            return Err(Error::UnsupportedSchema(schema));
        }
        connection.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;",
        )?;
        let project = Self {
            connection,
            id: manifest.project_id,
            source_project_id: manifest.source_project_id,
            root: Dir::open_ambient_dir(root, ambient_authority())?,
            canonical_root: fs::canonicalize(root)?,
            editor_outputs: std::collections::HashMap::new(),
            dataset_csv_outputs: std::collections::HashMap::new(),
            cleaner_outputs: std::collections::HashMap::new(),
            redaction_outputs: std::collections::HashMap::new(),
            redaction_drafts: Default::default(),
            semantic_outputs: std::collections::HashMap::new(),
            semantic_visual: semantic::visual::Scans::new(),
            _lock: lock,
        };
        let (space, _, _) = project.read_head()?;
        project
            .connection
            .execute_batch(include_str!("schema-navigation-v1.sql"))?;
        ensure_asset_schema(&project.connection)?;
        project
            .connection
            .execute_batch(include_str!("schema-analyses-v1.sql"))?;
        project
            .connection
            .execute_batch(include_str!("schema-editor-drafts-v1.sql"))?;
        project
            .connection
            .execute_batch(include_str!("schema-privacy-v1.sql"))?;
        validate_asset_refs(&project.connection, &space)?;
        let unfinished: bool = project.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM asset_intents)",
            [],
            |row| row.get(0),
        )?;
        if unfinished {
            AssetStore::open(&project.root, &project.connection, false)?
                .recover(&project.connection)?;
        }
        Ok(project)
    }

    pub fn verify_integrity(&self) -> Result<()> {
        let result: String =
            self.connection
                .pragma_query_value(None, "integrity_check", |row| row.get(0))?;
        if result != "ok" {
            return Err(Error::Corrupt("Project integrity check failed"));
        }
        Ok(())
    }

    pub fn compact_assets(&self) -> Result<crate::assets::AssetCleanup> {
        AssetStore::open(&self.root, &self.connection, true)?.compact(&self.connection)
    }

    pub fn view(&self) -> Result<ProjectView> {
        self.view_with_editor_outputs(true)
    }

    pub fn view_with_editor_outputs(&self, render_editor_outputs: bool) -> Result<ProjectView> {
        let (space, revision, viewport) = self.read_head()?;
        let navigation = navigation_for(&self.connection, revision)?;
        let data = resolved_space(&space);
        let pipeline_inputs: BTreeMap<_, _> = data.links.iter().filter_map(|link| {
            if link.target.port_id != crate::editor::INPUT_PORT || link.source.port_id != "images" { return None; }
            let source = space.nodes.iter().find(|node| node.id == link.source.node_id)?;
            let target = space.nodes.iter().find(|node| node.id == link.target.node_id)?;
            if !matches!(&target.content, Content::Portal { type_id, .. } if type_id == crate::editor::TYPE_ID) { return None; }
            let input = editor::first_pipeline_asset(&self.connection, source).ok()??;
            Some((target.id, (source.id, input)))
        }).collect();
        Ok(ProjectView {
            editor_outputs: space.nodes.iter().filter_map(|node| {
                if !render_editor_outputs || !matches!(&node.content, Content::Portal { type_id, .. } if type_id == crate::editor::TYPE_ID) {
                    return None;
                }
                let document = crate::editor::Document::from_content(&node.content).ok()?;
                if !pipeline_inputs.contains_key(&node.id) && !document.canvas.as_ref()?.elements.iter().any(|element|
                    matches!(element.kind, scheme::ShapeKind::Background | scheme::ShapeKind::Frame
                        | scheme::ShapeKind::Merge | scheme::ShapeKind::Transform | scheme::ShapeKind::EditorText
                        | scheme::ShapeKind::Corrector | scheme::ShapeKind::Curves
                        | scheme::ShapeKind::Contrast | scheme::ShapeKind::Blur | scheme::ShapeKind::Lens
                        | scheme::ShapeKind::ShapeMask | scheme::ShapeKind::Channels | scheme::ShapeKind::InverseMatrix
                        | scheme::ShapeKind::Invert | scheme::ShapeKind::TonalAdjustment
                        | scheme::ShapeKind::ChromaticAdjustment | scheme::ShapeKind::StatisticalAdjustment | scheme::ShapeKind::RawDevelop | scheme::ShapeKind::ExrSlicer)) { return None; }
                let asset = editor::output_asset(&self.connection, &self.root, &data, node.id).ok()??;
                Some((node.id, asset))
            }).collect(),
            pipeline_inputs,
            missing_assets: self.missing_assets(&space)?,
            dataset_sheet_sources: dataset_sources::file_sheet_sources(
                &self.connection,
                &data,
                None,
            )?,
            resolved_links: match data {
                Cow::Owned(data) => Some(data.links),
                Cow::Borrowed(_) => None,
            },
            space,
            revision,
            viewport,
            can_undo: navigation.undo.is_some(),
            can_redo: navigation.redo.is_some(),
        })
    }

    fn read_head(&self) -> Result<(Space, i64, Viewport)> {
        let (revision, encoded): (i64, Vec<u8>) = self.connection.query_row(
            "SELECT revision, viewport FROM head WHERE id=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let viewport: Viewport = decode(&encoded)?;
        viewport.validate()?;
        let mut space = read_snapshot(&self.connection, self.id, revision)?;
        for node in &mut space.nodes {
            if node.label == "Cinema Viewer" && crate::cinema::portal(&node.content) {
                node.label = "Cinema".into();
            }
            if node.label == "Metadata"
                && matches!(&node.content, Content::Portal { type_id, .. } if type_id == data_links::METADATA)
            {
                node.label = "Metadata Inspection".into();
            }
        }
        Ok((space, revision, viewport))
    }

    pub fn link_inspection_inputs(&self, id: Uuid) -> Result<serde_json::Value> {
        let (space, revision, _) = self.read_data_head()?;
        let (urls, source_revision) = crate::web_sources::inspection_inputs(&space, id)?;
        Ok(
            serde_json::json!({ "urls": urls, "sourceRevision": source_revision, "revision": revision }),
        )
    }

    fn read_data_head(&self) -> Result<(Space, i64, Viewport)> {
        let (mut space, revision, viewport) = self.read_head()?;
        if let Cow::Owned(links) = data_links::resolved_links(&space.nodes, &space.links) {
            space.links = links;
        }
        Ok((space, revision, viewport))
    }

    pub fn save_viewport(&self, viewport: Viewport) -> Result<()> {
        viewport.validate()?;
        self.connection.execute(
            "UPDATE head SET viewport = ?1 WHERE id=1",
            [encode(&viewport)?],
        )?;
        Ok(())
    }

    pub fn plain_viewport(&self, id: Uuid) -> Result<Option<Viewport>> {
        let saved: Option<Vec<u8>> = self
            .connection
            .query_row(
                "SELECT viewport FROM plain_viewports WHERE node_id=?1",
                [id.to_string()],
                |row| row.get(0),
            )
            .optional()?;
        saved.as_deref().map(decode).transpose()
    }

    pub fn save_plain_viewport(&self, id: Uuid, viewport: Viewport) -> Result<()> {
        viewport.validate()?;
        let (space, _, _) = self.read_head()?;
        if !space.nodes.iter().any(|node| node.id == id && matches!(&node.content,
            Content::Portal { type_id, .. } if type_id == scheme::TYPE_ID || type_id == crate::editor::TYPE_ID)) {
            return Err(Error::Invalid("Open a Schematic or Pipeline canvas"));
        }
        self.connection.execute(
            "INSERT INTO plain_viewports(node_id,viewport) VALUES (?1,?2)
             ON CONFLICT(node_id) DO UPDATE SET viewport=excluded.viewport",
            params![id.to_string(), encode(&viewport)?],
        )?;
        Ok(())
    }

    pub fn apply(&mut self, request: EditRequest) -> Result<i64> {
        self.apply_with_pdf_extractor(request, |_| {
            Err(Error::Link(
                "PDF_UNAVAILABLE",
                "PDF text extraction is unavailable",
            ))
        })
    }

    pub fn apply_with_pdf_extractor(
        &mut self,
        request: EditRequest,
        extract_pdf: crate::research::PdfExtractor,
    ) -> Result<i64> {
        if let Some(revision) = self.connect_directory_to_gallery(&request, extract_pdf)? {
            return Ok(revision);
        }
        self.warm_editor_source(&request)?;
        self.apply_edit(request, extract_pdf, &[], &[])
    }

    fn apply_edit(
        &mut self,
        request: EditRequest,
        extract_pdf: crate::research::PdfExtractor,
        staged_assets: &[AssetRef],
        clipboard_assets: &[AssetRef],
    ) -> Result<i64> {
        if !crate::reference_monitor::needs_chart(&request.change) {
            return self.apply_edit_with_chart(
                request,
                extract_pdf,
                staged_assets,
                clipboard_assets,
                None,
                None,
            );
        }
        let (chart, bytes) = crate::reference_monitor::chart()?;
        let mut lookup = self.connection.prepare(ASSET_METADATA_QUERY)?;
        let exists = lookup.exists([chart.version_id.to_string()])?;
        if exists {
            validate_asset_ref(&mut lookup, &chart)?;
        }
        drop(lookup);
        let store = AssetStore::open(&self.root, &self.connection, true)?;
        if exists {
            store.open_verified_blob(&chart, || Ok(()))?;
        } else {
            // Clipboard paste has already recovered the store and staged its own files.
            if staged_assets.is_empty() {
                store.recover(&self.connection)?;
            }
            let stored = store.prepare_editor_render(
                &self.connection,
                chart.version_id,
                &chart.name,
                chart.format,
                bytes,
            )?;
            debug_assert_eq!(stored, chart);
        }
        let outcome = self.apply_edit_with_chart(
            request,
            extract_pdf,
            staged_assets,
            clipboard_assets,
            Some(&chart),
            None,
        );
        if outcome.is_err() && !exists && staged_assets.is_empty() {
            store.recover(&self.connection)?;
        }
        outcome
    }

    /// Exercise the same validation and snapshot rules as a real graph edit.
    /// The transaction is dropped before publishing a revision or updating caches.
    pub fn validate_graph(&mut self, request: EditRequest) -> Result<Vec<DataLink>> {
        if !matches!(
            request.change,
            Change::BuildGraph { .. } | Change::EditScheme { .. } | Change::EditEditorCanvas { .. }
        ) {
            return Err(Error::Invalid("Choose a graph edit"));
        }
        let mut links = Vec::new();
        self.apply_edit_with_chart(
            request,
            |_| Err(Error::Invalid("Unsupported graph source")),
            &[],
            &[],
            None,
            Some(&mut links),
        )?;
        Ok(links)
    }

    fn apply_edit_with_chart(
        &mut self,
        request: EditRequest,
        extract_pdf: crate::research::PdfExtractor,
        staged_assets: &[AssetRef],
        clipboard_assets: &[AssetRef],
        chart: Option<&AssetRef>,
        preview: Option<&mut Vec<DataLink>>,
    ) -> Result<i64> {
        if request.operation_id.is_nil() || request.base_revision < 0 {
            return Err(Error::Invalid("Invalid operation identity or revision"));
        }
        let fingerprint = if clipboard_assets.is_empty() {
            digest(&encode(&request)?)
        } else {
            digest(&encode(&(&request, clipboard_assets))?)
        };
        let operation_id = request.operation_id.to_string();
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if batch_replay(&tx, &operation_id, &fingerprint)?.is_some() {
            return Err(Error::Invalid("Operation ID already used for an import"));
        }
        let prior: Option<(i64, String)> = tx.query_row(
            "SELECT revision, request_digest FROM revisions WHERE operation_id=?1 AND request_digest IS NOT NULL",
            [&operation_id], |row| Ok((row.get(0)?, row.get(1)?))).optional()?;
        if let Some((revision, previous)) = prior {
            return if previous == fingerprint {
                Ok(revision)
            } else {
                Err(Error::Invalid(
                    "Operation ID already used for another request",
                ))
            };
        }
        let head: i64 =
            tx.query_row("SELECT revision FROM head WHERE id=1", [], |row| row.get(0))?;
        if head != request.base_revision {
            return Err(Error::StaleRevision { current: head });
        }
        let revision = head.checked_add(1).ok_or(Error::Limit)?;
        let mut next_navigation = Navigation {
            undo: Some(head),
            redo: None,
        };
        let (state, reason) = match request.change {
            Change::RestoreRevision { revision } => {
                (read_snapshot(&tx, self.id, revision)?, "restoreRevision")
            }
            Change::SaveVersion => {
                next_navigation = navigation_for(&tx, head)?;
                (read_snapshot(&tx, self.id, head)?, "saveVersion")
            }
            Change::Undo => {
                let target = navigation_for(&tx, head)?
                    .undo
                    .ok_or(Error::Invalid("Nothing to undo"))?;
                next_navigation.undo = navigation_for(&tx, target)?.undo;
                next_navigation.redo = Some(head);
                (read_snapshot(&tx, self.id, target)?, "undo")
            }
            Change::Redo => {
                let target = navigation_for(&tx, head)?
                    .redo
                    .ok_or(Error::Invalid("Nothing to redo"))?;
                next_navigation.redo = navigation_for(&tx, target)?.redo;
                (read_snapshot(&tx, self.id, target)?, "redo")
            }
            mut edit => {
                let reason = reason(&edit);
                if let Some(chart) = chart {
                    crate::reference_monitor::attach(&mut edit, chart)?;
                    let mut lookup = tx.prepare(ASSET_METADATA_QUERY)?;
                    if lookup.exists([chart.version_id.to_string()])? {
                        validate_asset_ref(&mut lookup, chart)?;
                    } else {
                        record_asset_version(&tx, chart)?;
                    }
                }
                let mut state = read_snapshot(&tx, self.id, head)?;
                let calendar_changed = matches!(
                    &edit,
                    Change::EditCalendar { .. }
                        | Change::EditChecklist { .. }
                        | Change::Connect { .. }
                        | Change::AddConnected { .. }
                        | Change::BuildGraph { .. }
                        | Change::Disconnect { .. }
                        | Change::DeleteNode { .. }
                        | Change::DeleteSelection { .. }
                        | Change::Paste { .. }
                );
                let edited_checklist = match &edit {
                    Change::EditChecklist { id, .. } => Some(*id),
                    _ => None,
                };
                let calendar_previous = (calendar_changed
                    && state
                        .links
                        .iter()
                        .any(|link| link.data_type == DataType::CalendarTasks))
                .then(|| state.clone());
                let stamp = if matches!(
                    edit,
                    Change::EditChecklist { .. }
                        | Change::EditScheme { .. }
                        | Change::CompleteCalendarSchedule { .. }
                ) {
                    Some(crate::ChecklistCompletion {
                        occurred_at: tx.query_row(
                            "SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')",
                            [],
                            |row| row.get(0),
                        )?,
                        revision,
                    })
                } else {
                    None
                };
                match edit {
                    Change::SetDirectoryFolder { id, folder } => {
                        let folder = directory::canonical_folder(&self.root, &folder)?;
                        state.apply(Change::SetDirectoryFolder { id, folder }, None)?;
                    }
                    Change::SetDirectoryExclusion {
                        id,
                        folder,
                        excluded: true,
                    } => {
                        let folder = directory::canonical_folder(&self.root, &folder)?;
                        state.apply(
                            Change::SetDirectoryExclusion {
                                id,
                                folder,
                                excluded: true,
                            },
                            None,
                        )?;
                    }
                    Change::EditResearch { id, action } => {
                        research::apply(&tx, &self.root, &mut state, id, action, extract_pdf)?
                    }
                    Change::EditEditor {
                        id,
                        selection,
                        graph,
                    } => {
                        editor::apply(&tx, &self.root, &mut state, id, selection, graph)?;
                        state.validate()?;
                    }
                    Change::SetPipelineBatch { id, items } => {
                        let node = state.node_mut(id)?;
                        let mut document = crate::editor::Document::from_content(&node.content)?;
                        document.batch = items;
                        document.save(&mut node.content)?;
                    }
                    Change::EditEditorCanvas { id, document } => {
                        editor::save_canvas(&mut state, id, document)?;
                    }
                    Change::BuildGraph { changes } => {
                        if changes.is_empty() || changes.len() > 256 {
                            return Err(Error::Invalid("A graph edit needs 1–256 operations"));
                        }
                        for change in changes {
                            match change {
                                Change::Add { ref node }
                                    if !matches!(node.content, Content::Asset { .. })
                                        && !crate::reference_monitor::is_monitor(&node.content) =>
                                {
                                    state.apply(change, None)?
                                }
                                Change::EditWorkflow { .. }
                                | Change::EditNote { .. }
                                | Change::Move { .. } => state.apply(change, None)?,
                                Change::Connect { .. } => {
                                    let previous =
                                        data_links::resolved_links(&state.nodes, &state.links)
                                            .into_owned();
                                    apply_connection(&mut state, change)?;
                                    let current =
                                        data_links::resolved_links(&state.nodes, &state.links);
                                    for link in new_connections(&previous, &current) {
                                        apply_linked_snapshot(
                                            &tx,
                                            &self.root,
                                            &mut state,
                                            &link,
                                            staged_assets,
                                        )?;
                                    }
                                }
                                _ => return Err(Error::Invalid("Unsupported graph operation")),
                            }
                        }
                        state.validate()?;
                    }
                    Change::Connect { .. } | Change::AddConnected { .. } => {
                        let previous =
                            data_links::resolved_links(&state.nodes, &state.links).into_owned();
                        apply_connection(&mut state, edit)?;
                        let current = data_links::resolved_links(&state.nodes, &state.links);
                        for link in new_connections(&previous, &current) {
                            apply_linked_snapshot(
                                &tx,
                                &self.root,
                                &mut state,
                                &link,
                                staged_assets,
                            )?;
                        }
                        state.validate()?;
                    }
                    Change::SaveIntelligentResult {
                        id,
                        ref result,
                        dataset_target_id: Some(target),
                    } => {
                        let links = data_links::resolved_links(&state.nodes, &state.links);
                        if !data_links::has_dataset_destination(&links, id, target) {
                            return Err(Error::Invalid(
                                "Connect the Intelligent Data output to this Dataset first",
                            ));
                        }
                        let workbook = dataset::result_table(&result.text)?;
                        state.apply(edit, None)?;
                        dataset::Workbook::append_source(
                            &mut state.node_mut(target)?.content,
                            workbook,
                        )?;
                        state.validate()?;
                    }
                    Change::EditDataset {
                        id,
                        edit: dataset::WorkbookEdit::RemoveSheet { sheet },
                    } => {
                        let workbook =
                            dataset::Workbook::from_content(&state.node_mut(id)?.content)?;
                        let graph = resolved_space(&state);
                        if dataset_sources::file_sheet_sources(&tx, &graph, Some(id))?
                            .get(&id)
                            .is_some_and(|sources| sources.contains_key(&sheet))
                        {
                            return Err(Error::Invalid(
                                "Disconnect the table source before closing this worksheet",
                            ));
                        }
                        if workbook.sheets.len() == 1
                            && !dataset_sources::live_sources(&graph, id)
                                .any(|link| linked_source(&graph, id, link.id).is_ok())
                        {
                            return Err(Error::Invalid(
                                "A Dataset must keep at least one worksheet",
                            ));
                        }
                        state.apply(edit, None)?;
                    }
                    edit => state.apply(edit, stamp.as_ref())?,
                }
                if calendar_changed {
                    crate::calendar::sync(
                        calendar_previous.as_ref(),
                        &mut state,
                        edited_checklist,
                    )?;
                }
                (state, reason)
            }
        };
        for asset in staged_assets {
            let mut lookup = tx.prepare(ASSET_METADATA_QUERY)?;
            if lookup.exists([asset.version_id.to_string()])? {
                validate_asset_ref(&mut lookup, asset)?;
            } else {
                record_asset_version(&tx, asset)?;
            }
        }
        let mut stale_semantic = Vec::new();
        if matches!(reason, "editWorkflow" | "undo" | "redo" | "restoreRevision") {
            let mut approvals = tx.prepare("SELECT target_id FROM privacy_semantic_approvals")?;
            let targets = approvals
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            if !targets.is_empty() {
                let previous = read_snapshot(&tx, self.id, head)?;
                let policy = |space: &Space, target| {
                    space
                        .nodes
                        .iter()
                        .find(|node| node.id == target)
                        .and_then(|node| {
                            if let Content::Portal {
                                type_id, payload, ..
                            } = &node.content
                                && type_id == crate::workflow::SEMANTIC_DEIDENTIFICATION
                            {
                                return crate::workflow::Document::decode(payload)
                                    .ok()
                                    .map(|document| document.config);
                            }
                            None
                        })
                };
                for id in targets {
                    let target = Uuid::parse_str(&id).map_err(|_| Error::AssetIntegrity)?;
                    if policy(&previous, target) != policy(&state, target) {
                        tx.execute(
                            "DELETE FROM privacy_semantic_approvals WHERE target_id=?1",
                            [&id],
                        )?;
                        stale_semantic.push(target);
                    }
                }
            }
        }
        validate_asset_refs(&tx, &state)?;
        if let Some(links) = preview {
            *links = state.links;
            return Ok(head);
        }
        append_revision(
            &tx,
            revision,
            &state,
            &operation_id,
            &fingerprint,
            reason,
            next_navigation,
        )?;
        tx.commit()?;
        self.dataset_csv_outputs
            .retain(|id, _| state.nodes.iter().any(|node| node.id == *id));
        self.cleaner_outputs
            .retain(|id, _| state.nodes.iter().any(|node| node.id == *id));
        self.redaction_outputs
            .retain(|id, _| state.nodes.iter().any(|node| node.id == *id));
        self.semantic_outputs.retain(|id, _| {
            !stale_semantic.contains(id) && state.nodes.iter().any(|node| node.id == *id)
        });
        self.semantic_visual
            .retain(|id, _| state.nodes.iter().any(|node| node.id == *id));
        Ok(revision)
    }

    pub fn asset_details(&self, node_id: Uuid, version_id: Uuid) -> Result<AssetRef> {
        let (space, _, _) = self.read_head()?;
        let asset = match space
            .nodes
            .iter()
            .find(|node| node.id == node_id)
            .map(|node| &node.content)
        {
            Some(Content::Asset { asset }) => asset.clone(),
            Some(content) if crate::reference_monitor::is_monitor(content) => {
                crate::reference_monitor::asset(content)?.ok_or(Error::AssetUnavailable)?
            }
            Some(Content::Portal {
                type_id, payload, ..
            }) if type_id == scheme::TYPE_ID => scheme::Document::decode(payload)?
                .elements
                .into_iter()
                .filter_map(|item| item.asset)
                .find(|asset| asset.version_id == version_id)
                .ok_or(Error::AssetUnavailable)?,
            Some(content @ Content::Portal { type_id, .. })
                if matches!(
                    type_id.as_str(),
                    crate::workflow::DOCUMENTS | crate::workflow::LAYOUT
                ) =>
            {
                let document = crate::workflow::Document::from_content(content)?;
                let item = document
                    .output
                    .iter()
                    .chain(&document.layout_imports)
                    .find(|item| item.version_id == version_id)
                    .ok_or(Error::AssetUnavailable)?;
                managed_item(&mut self.connection.prepare(ASSET_METADATA_QUERY)?, item)?
            }
            Some(content) if crate::cinema::portal(content) => {
                let journal = crate::cinema::Journal::from_content(content)?;
                let item = journal
                    .sessions
                    .iter()
                    .flat_map(|session| session.assets())
                    .map(|(item, _)| item)
                    .chain(journal.patch.iter())
                    .find(|item| item.version_id == version_id)
                    .ok_or(Error::AssetUnavailable)?;
                managed_item(&mut self.connection.prepare(ASSET_METADATA_QUERY)?, item)?
            }
            Some(Content::Portal { type_id, .. }) if type_id == data_links::POOL => self
                .pool_collection(&space, node_id)?
                .version(&self.connection, version_id)?
                .ok_or(Error::AssetUnavailable)?,
            Some(Content::Portal { type_id, .. }) if type_id == GALLERY => {
                let node = space
                    .nodes
                    .iter()
                    .find(|node| node.id == node_id)
                    .ok_or(Error::AssetUnavailable)?;
                let contents = gallery(node)?;
                let item = contents
                    .items
                    .iter()
                    .find(|item| item.version_id == version_id)
                    .ok_or(Error::AssetUnavailable)?;
                gallery_asset(&mut self.connection.prepare(ASSET_METADATA_QUERY)?, item)?
            }
            Some(Content::Portal { type_id, .. }) if type_id == crate::editor::TYPE_ID => {
                editor::output_asset(&self.connection, &self.root, &space, node_id)?
                    .ok_or(Error::AssetUnavailable)?
            }
            _ => return Err(Error::AssetUnavailable),
        };
        if asset.version_id != version_id {
            return Err(Error::AssetUnavailable);
        }
        let mut statement = self.connection.prepare(ASSET_METADATA_QUERY)?;
        validate_asset_ref(&mut statement, &asset)?;
        Ok(asset)
    }

    pub fn preview_asset(&self, node_id: Uuid, version_id: Uuid) -> Result<AssetPreview> {
        let asset = self.asset_details(node_id, version_id)?;
        AssetStore::open(&self.root, &self.connection, false)?.preview(&asset)
    }

    pub fn office_pages(&self, node_id: Uuid, version_id: Uuid) -> Result<Vec<String>> {
        let mut source = self.viewer_selection(node_id, version_id)?;
        let format = source.format().ok_or(Error::AssetUnavailable)?;
        let mut bytes = Vec::new();
        source.verify(self, &mut bytes, MAX_FILE_BYTES, || Ok(()))?;
        AssetStore::office_pages(bytes, format)
    }

    fn viewer_selection(&self, node_id: Uuid, version_id: Uuid) -> Result<SourceFile> {
        let (space, _, _) = self.read_data_head()?;
        if space.nodes.iter().any(|node| node.id == node_id &&
            matches!(&node.content, Content::Portal { type_id, .. } if type_id == data_links::POOL)) {
            return LinkedCollection::pool(self, &space, node_id)?.version(&self.connection, version_id)?
                .ok_or(Error::AssetUnavailable);
        }
        if live_editor::input(&space, node_id).is_some() {
            return self
                .live_editor_asset(&space, node_id)
                .filter(|asset| asset.version_id == version_id)
                .map(SourceFile::Managed)
                .ok_or(Error::AssetUnavailable);
        }
        self.asset_details(node_id, version_id)
            .map(SourceFile::Managed)
    }

    pub fn viewer_details(&self, node_id: Uuid, version_id: Uuid) -> Result<serde_json::Value> {
        let source = self.viewer_selection(node_id, version_id)?;
        let mut details = serde_json::json!({ "format": source.format(), "bytes": source.bytes() });
        if source.format().is_some_and(AssetFormat::is_model) {
            let path = match &source {
                SourceFile::Managed(asset) => {
                    crate::assets::AssetLocations::load(&self.connection)?.path(asset)
                }
                SourceFile::Directory(file) => file.relative_path.join("/"),
            };
            details["relativePath"] = path.into();
            details["name"] = source.name().into();
        }
        Ok(details)
    }

    fn pool_collection<'a>(
        &self,
        space: &'a Space,
        node_id: Uuid,
    ) -> Result<ManagedCollection<'a>> {
        let resolved = data_links::resolved_links(&space.nodes, &space.links);
        ManagedCollection::pool(
            &self.connection,
            &self.root,
            space,
            &resolved,
            node_id,
            &mut 50_000,
        )
    }

    pub fn pool_contents(&self, node_id: Uuid) -> Result<serde_json::Value> {
        let (space, _, _) = self.read_data_head()?;
        let node = space.nodes.iter().find(|node| node.id == node_id &&
            matches!(&node.content, Content::Portal { type_id, .. } if type_id == data_links::POOL))
            .ok_or(Error::Invalid("Choose a Pool object"))?;
        let collection = LinkedCollection::pool(self, &space, node_id)?;
        let text = sources::linked_text(&self.connection, &self.root, &space, node, "out")?
            .map(|value| value.text.into_owned())
            .filter(|text| !text.is_empty());
        Ok(serde_json::json!({
            "files": collection.files(&self.connection, 0..collection.len())?,
            "text": text,
        }))
    }

    pub fn export_scope_pixels(
        &self,
        node_id: Uuid,
        version_id: Uuid,
        destination: &Path,
        sample_mode: crate::editor::ScopeSample,
    ) -> Result<()> {
        let mut source = self.viewer_selection(node_id, version_id)?;
        let mut bytes = Vec::new();
        match &source {
            SourceFile::Managed(asset) => {
                if !self.editor_outputs.contains_key(&node_id)
                    || !self.verify_generated_asset(
                        asset,
                        &mut bytes,
                        crate::assets::MAX_FILE_BYTES,
                        || Ok(()),
                    )?
                {
                    return AssetStore::open(&self.root, &self.connection, false)?
                        .export_scope_pixels(asset, destination, sample_mode);
                }
            }
            SourceFile::Directory(_) => {
                source.verify(self, &mut bytes, crate::assets::MAX_FILE_BYTES, || Ok(()))?;
            }
        }
        let format = source.format().ok_or(Error::AssetUnavailable)?;
        AssetStore::export_scope_pixel_bytes(bytes, format, destination, sample_mode)
    }

    pub fn export_asset(&self, node_id: Uuid, version_id: Uuid, destination: &Path) -> Result<()> {
        let asset = self.asset_details(node_id, version_id)?;
        AssetStore::open(&self.root, &self.connection, false)?.export(&asset, destination)
    }

    pub fn export_viewer_asset(
        &self,
        node_id: Uuid,
        version_id: Uuid,
        destination: &Path,
        as_image: bool,
    ) -> Result<()> {
        if self.is_verified_privacy_version(version_id) {
            return Err(privacy::receipts::rejected(
                "Privacy outputs require Verified Export",
            ));
        }
        let mut source = self.viewer_selection(node_id, version_id)?;
        if as_image {
            let format = source
                .format()
                .filter(|format| crate::data_links::is_image(*format))
                .ok_or(Error::Invalid("Choose an image to copy"))?;
            if !destination.is_absolute()
                || AssetFormat::from_path(destination)? != AssetFormat::Png
            {
                return Err(Error::Invalid("Choose an absolute PNG destination"));
            }
            let mut bytes = Vec::new();
            source.verify(
                self,
                &mut bytes,
                crate::assets::image_file_limit(format),
                || Ok(()),
            )?;
            return AssetStore::write_display_bytes(bytes, format, destination, None);
        }
        self.export_source_for_viewing(source, destination)
    }

    fn export_source_for_viewing(&self, mut source: SourceFile, destination: &Path) -> Result<()> {
        let format = source.format().ok_or(Error::AssetUnavailable)?;
        if format.needs_display_image() {
            let mut bytes = Vec::new();
            source.verify(
                self,
                &mut bytes,
                crate::assets::image_file_limit(format),
                || Ok(()),
            )?;
            return AssetStore::write_display_bytes(bytes, format, destination, None);
        }
        if !destination.is_absolute() || AssetFormat::from_path(destination)? != format {
            return Err(Error::Invalid("Save the file with its original format"));
        }
        crate::assets::publish_export(destination, |output| {
            source.verify(self, output, MAX_SPACE_IMPORT_BYTES, || Ok(()))
        })
    }

    pub fn read_asset_text(&self, node_id: Uuid, version_id: Uuid) -> Result<String> {
        let asset = self.asset_details(node_id, version_id)?;
        AssetStore::open(&self.root, &self.connection, false)?.read_text(&asset)
    }

    pub fn replace_asset(&mut self, request: ReplaceAssetRequest) -> Result<i64> {
        let fingerprint = digest(&encode(&request)?);
        self.update_asset(
            AssetUpdateTarget {
                operation_id: request.operation_id,
                base_revision: request.base_revision,
                node_id: request.node_id,
                version_id: request.version_id,
            },
            AssetUpdate::File(&request.source),
            &fingerprint,
        )
    }

    pub fn edit_text_asset(&mut self, request: EditTextAssetRequest) -> Result<i64> {
        let fingerprint = digest(&encode(&request)?);
        self.update_asset(
            AssetUpdateTarget {
                operation_id: request.operation_id,
                base_revision: request.base_revision,
                node_id: request.node_id,
                version_id: request.version_id,
            },
            AssetUpdate::Text(&request.text),
            &fingerprint,
        )
    }

    pub fn import_edited_document(&mut self, request: ReplaceAssetRequest) -> Result<i64> {
        let fingerprint = digest(&encode(&("editDocumentAsset", &request))?);
        self.update_asset(
            AssetUpdateTarget {
                operation_id: request.operation_id,
                base_revision: request.base_revision,
                node_id: request.node_id,
                version_id: request.version_id,
            },
            AssetUpdate::ExternalDocument(&request.source),
            &fingerprint,
        )
    }

    fn update_asset(
        &mut self,
        target: AssetUpdateTarget,
        update: AssetUpdate<'_>,
        fingerprint: &str,
    ) -> Result<i64> {
        if target.operation_id.is_nil() || target.base_revision < 0 {
            return Err(Error::Invalid("Invalid file update request"));
        }
        let operation_id = target.operation_id.to_string();
        if batch_replay(&self.connection, &operation_id, fingerprint)?.is_some() {
            return Err(Error::Invalid("Operation ID already used for an import"));
        }
        let prior: Option<(i64, String)> = self.connection.query_row(
            "SELECT revision, request_digest FROM revisions WHERE operation_id=?1 AND request_digest IS NOT NULL",
            [&operation_id], |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional()?;
        if let Some((revision, previous)) = prior {
            return if previous == fingerprint {
                Ok(revision)
            } else {
                Err(Error::Invalid(
                    "Operation ID already used for another request",
                ))
            };
        }
        let (mut space, head, _) = self.read_head()?;
        if head != target.base_revision {
            return Err(Error::StaleRevision { current: head });
        }
        let node = space
            .nodes
            .iter_mut()
            .find(|node| node.id == target.node_id)
            .ok_or(Error::AssetUnavailable)?;
        let Content::Asset { asset: previous } = &node.content else {
            return Err(Error::AssetUnavailable);
        };
        if previous.version_id != target.version_id {
            return Err(Error::AssetUnavailable);
        }
        validate_asset_ref(
            &mut self.connection.prepare(ASSET_METADATA_QUERY)?,
            previous,
        )?;

        let store = AssetStore::open(&self.root, &self.connection, false)?;
        store.recover(&self.connection)?;
        let (asset, reason) = match update {
            AssetUpdate::File(source) => {
                let mut remaining = MAX_SPACE_IMPORT_BYTES;
                let asset =
                    store.prepare(&self.connection, source, &mut remaining, Some(previous))?;
                (asset, "replaceAsset")
            }
            AssetUpdate::Text(text) => {
                let asset = store.prepare_text(&self.connection, previous, text)?;
                (asset, "editTextAsset")
            }
            AssetUpdate::ExternalDocument(source) => {
                let asset = store.prepare_edited_document(&self.connection, source, previous)?;
                (asset, "editDocumentAsset")
            }
        };
        node.label.clone_from(&asset.name);
        node.content = Content::Asset {
            asset: asset.clone(),
        };
        let finish = (|| {
            let tx = self
                .connection
                .transaction_with_behavior(TransactionBehavior::Immediate)?;
            let current: i64 =
                tx.query_row("SELECT revision FROM head WHERE id=1", [], |row| row.get(0))?;
            if current != head {
                return Err(Error::StaleRevision { current });
            }
            space.validate()?;
            record_asset_version(&tx, &asset)?;
            validate_asset_refs(&tx, &space)?;
            let revision = head.checked_add(1).ok_or(Error::Limit)?;
            append_revision(
                &tx,
                revision,
                &space,
                &operation_id,
                fingerprint,
                reason,
                Navigation {
                    undo: Some(head),
                    redo: None,
                },
            )?;
            tx.commit()?;
            Ok(revision)
        })();
        if finish.is_err() {
            store.recover(&self.connection)?;
        }
        finish
    }

    pub fn import_assets(&mut self, request: ImportRequest) -> Result<ImportResult> {
        self.import_assets_with_progress(request, |_| Ok(()))
    }

    pub fn import_assets_with_progress(
        &mut self,
        request: ImportRequest,
        mut observe: impl FnMut(ImportProgress) -> Result<()>,
    ) -> Result<ImportResult> {
        self.import_batch_with_progress(request, None, &mut observe)
    }

    pub fn import_batch_with_progress(
        &mut self,
        request: ImportRequest,
        gallery_id: Option<Uuid>,
        observe: impl FnMut(ImportProgress) -> Result<()>,
    ) -> Result<ImportResult> {
        self.import_to_with_progress(request, gallery_id, None, None, observe)
    }

    pub fn import_to_with_progress(
        &mut self,
        request: ImportRequest,
        gallery_id: Option<Uuid>,
        cell: Option<dataset::CellAddress>,
        scheme_id: Option<Uuid>,
        mut observe: impl FnMut(ImportProgress) -> Result<()>,
    ) -> Result<ImportResult> {
        if request.operation_id.is_nil()
            || request.base_revision < 0
            || request.paths.is_empty()
            || request.paths.len() > MAX_FILES
        {
            return Err(Error::Invalid("Select between 1 and 50 files for import"));
        }
        if cell.is_some() && request.paths.len() != 1 {
            return Err(Error::Invalid("Choose one file for the cell"));
        }
        request.position.validate()?;
        if scheme_id.is_some() && (gallery_id.is_some() || cell.is_some()) {
            return Err(Error::Invalid("Choose one target for the import"));
        }
        let fingerprint = if let Some(id) = scheme_id {
            digest(&encode(&("schemeImport", id, &request))?)
        } else {
            match (gallery_id, &cell) {
                (Some(_), Some(_)) => {
                    return Err(Error::Invalid("Choose one target for the import"));
                }
                (Some(id), None) => digest(&encode(&("galleryImport", id, &request))?),
                (None, Some(cell)) => digest(&encode(&("datasetAttachment", cell, &request))?),
                (None, None) => digest(&encode(&request)?),
            }
        };
        let operation_id = request.operation_id.to_string();
        if let Some(result) = batch_replay(&self.connection, &operation_id, &fingerprint)? {
            return Ok(result);
        }
        if self
            .connection
            .query_row(
                "SELECT 1 FROM revisions WHERE operation_id=?1",
                [&operation_id],
                |_| Ok(()),
            )
            .optional()?
            .is_some()
        {
            return Err(Error::Invalid(
                "Operation ID already used for another request",
            ));
        }
        let (mut space, head, _) = self.read_head()?;
        if head != request.base_revision {
            return Err(Error::StaleRevision { current: head });
        }
        if let Some(cell) = &cell {
            let node = space
                .nodes
                .iter()
                .find(|node| node.id == cell.node_id)
                .ok_or(Error::Invalid("That Dataset is no longer in Space"))?;
            dataset::Workbook::check_attachment_target(&node.content, cell)?;
        }
        let mut layout_target = false;
        let mut collection = gallery_id
            .map(|id| {
                let node = space
                    .nodes
                    .iter()
                    .find(|node| node.id == id)
                    .ok_or(Error::Invalid("The media destination is not in this project"))?;
                layout_target = matches!(&node.content, Content::Portal { type_id, .. } if type_id == crate::workflow::LAYOUT);
                media_collection(node)
            })
            .transpose()?;
        let mut scheme = scheme_id.map(|id| load_scheme(&space, id)).transpose()?;
        let store = AssetStore::open(&self.root, &self.connection, true)?;
        store.recover(&self.connection)?;
        let finish = (|| {
            let (file_limit, mut remaining) =
                if layout_target || (gallery_id.is_none() && cell.is_none()) {
                    (MAX_SPACE_IMPORT_BYTES, MAX_SPACE_IMPORT_BYTES)
                } else {
                    (MAX_FILE_BYTES, MAX_BATCH_BYTES)
                };
            let mut items = Vec::new();
            let mut changed = false;
            let total_files = request.paths.len();
            for (index, source) in request.paths.into_iter().enumerate() {
                observe(ImportProgress::Copying {
                    file_index: index + 1,
                    total_files,
                    bytes: 0,
                    file_bytes: 0,
                })?;
                let position = Position {
                    x: request.position.x,
                    y: request.position.y + 150.0 * index as f64,
                };
                let result = (|| {
                    if collection.is_some() {
                        let format = AssetFormat::from_path(&source)?;
                        if layout_target && !(data_links::is_image(format) || format.is_vector()) {
                            return Err(Error::Invalid(
                                "Choose a raster or vector image for Framework",
                            ));
                        }
                        if !layout_target && !data_links::is_gallery_media(format) {
                            return Err(Error::Invalid(
                                "Choose an image or video format supported by Gallery",
                            ));
                        }
                    } else if cell.is_none() {
                        position.validate()?;
                    }
                    store.prepare_import(
                        &self.connection,
                        &source,
                        &mut remaining,
                        file_limit,
                        ImportBatch {
                            project_path: &self.canonical_root,
                            items: &items,
                            preserve_names: layout_target,
                        },
                        |bytes, file_bytes| {
                            observe(ImportProgress::Copying {
                                file_index: index + 1,
                                total_files,
                                bytes,
                                file_bytes,
                            })
                        },
                    )
                })();
                items.push(match result {
                    Ok(asset) => {
                        let name = source_name(&source)?;
                        let node_id = if let Some(gallery) = collection.as_mut() {
                            if let Some(item) = gallery
                                .items
                                .iter_mut()
                                .find(|item| item.asset_id == asset.asset_id)
                            {
                                changed |= item.version_id != asset.version_id;
                                item.version_id = asset.version_id;
                            } else {
                                gallery.items.push(GalleryItem {
                                    asset_id: asset.asset_id,
                                    version_id: asset.version_id,
                                });
                                changed = true;
                            }
                            None
                        } else if cell.is_some() {
                            None
                        } else if let Some(document) = &mut scheme {
                            let id = Uuid::new_v4();
                            document
                                .elements
                                .push(serde_json::from_value(serde_json::json!({
                                    "id": id, "kind": "asset", "position": position,
                                    "width": 232, "height": 144, "text": name, "asset": asset,
                                }))?);
                            changed = true;
                            Some(id)
                        } else {
                            let id = Uuid::new_v4();
                            space.nodes.push(Node {
                                id,
                                label: name.clone(),
                                position,
                                size: None,
                                color: None,
                                content: Content::Asset {
                                    asset: asset.clone(),
                                },
                            });
                            changed = true;
                            Some(id)
                        };
                        ImportItem {
                            name,
                            asset: Some(asset),
                            node_id,
                            error_code: None,
                            message: None,
                        }
                    }
                    Err(Error::ImportCanceled) => return Err(Error::ImportCanceled),
                    Err(error) => ImportItem {
                        name: source_name(&source).unwrap_or_else(|_| "Selected file".to_owned()),
                        asset: None,
                        node_id: None,
                        error_code: Some(error.code().to_owned()),
                        message: Some(error.to_string()),
                    },
                });
            }
            if let (Some(id), Some(gallery)) = (gallery_id, collection.as_ref()) {
                let node = space
                    .nodes
                    .iter_mut()
                    .find(|node| node.id == id)
                    .ok_or(Error::Invalid("Gallery is not in this project"))?;
                if layout_target {
                    gallery.validate()?;
                    let mut document = crate::workflow::Document::from_content(&node.content)?;
                    document.layout_imports = gallery.items.clone();
                    let Content::Portal { payload, .. } = &mut node.content else {
                        unreachable!()
                    };
                    *payload = serde_json::to_string(&document)?;
                } else {
                    set_gallery(node, gallery)?;
                }
            }
            if let (Some(id), Some(document)) = (scheme_id, scheme) {
                document.store(&mut space.node_mut(id)?.content)?;
            }
            if let Some(cell) = &cell
                && let Some(asset) = items.iter().find_map(|item| item.asset.clone())
            {
                let node = space
                    .nodes
                    .iter_mut()
                    .find(|node| node.id == cell.node_id)
                    .ok_or(Error::Invalid("That Dataset is no longer in Space"))?;
                dataset::Workbook::attach(&mut node.content, cell, asset)?;
                changed = true;
            }
            observe(ImportProgress::Committing { total_files })?;
            let tx = self
                .connection
                .transaction_with_behavior(TransactionBehavior::Immediate)?;
            let current: i64 =
                tx.query_row("SELECT revision FROM head WHERE id=1", [], |row| row.get(0))?;
            if current != head {
                return Err(Error::StaleRevision { current });
            }
            let mut revision = head;
            if changed {
                space.validate()?;
                let mut pending =
                    tx.prepare("SELECT EXISTS(SELECT 1 FROM asset_intents WHERE version_id=?1)")?;
                for asset in items.iter().filter_map(|item| item.asset.as_ref()) {
                    if pending
                        .query_row([asset.version_id.to_string()], |row| row.get::<_, bool>(0))?
                    {
                        record_asset_version(&tx, asset)?;
                    }
                }
                validate_asset_refs(&tx, &space)?;
                revision = head.checked_add(1).ok_or(Error::Limit)?;
                append_revision(
                    &tx,
                    revision,
                    &space,
                    &operation_id,
                    &fingerprint,
                    if layout_target {
                        "importLayout"
                    } else if gallery_id.is_some() {
                        "importGallery"
                    } else if cell.is_some() {
                        "attachDataset"
                    } else {
                        "importAssets"
                    },
                    Navigation {
                        undo: Some(head),
                        redo: None,
                    },
                )?;
            }
            let response = ImportResult { revision, items };
            tx.execute(
                "INSERT INTO asset_import_batches(operation_id, request_digest, response) VALUES (?1, ?2, ?3)",
                params![operation_id, fingerprint, encode(&response)?],
            )?;
            tx.commit()?;
            Ok(response)
        })();
        if finish.is_err() {
            store.recover(&self.connection)?;
        }
        finish
    }

    pub fn gallery_page(
        &self,
        node_id: Uuid,
        revision: Option<&str>,
        offset: usize,
        limit: usize,
    ) -> Result<AssetPage> {
        let (space, _, _) = self.read_head()?;
        let node = space
            .nodes
            .iter()
            .find(|node| node.id == node_id)
            .ok_or(Error::Invalid("Gallery is not in this project"))?;
        let collection = media_collection(node)?;
        asset_page(&self.connection, &collection, revision, offset, limit)
    }

    pub fn gallery_layout_page(
        &self,
        node_id: Uuid,
        revision: Option<&str>,
        offset: usize,
        limit: usize,
    ) -> Result<AssetPage> {
        let mut page = self.gallery_page(node_id, revision, offset, limit)?;
        let store = AssetStore::open(&self.root, &self.connection, false)?;
        page.image_dimensions = Some(
            page.items
                .iter()
                .filter(|asset| is_image(asset.format) && asset.format != AssetFormat::Raw)
                .filter_map(|asset| {
                    store
                        .image_dimensions(asset)
                        .ok()
                        .map(|size| (asset.version_id, size))
                })
                .collect(),
        );
        Ok(page)
    }

    pub fn gallery_preview(
        &self,
        node_id: Uuid,
        source_revision: &str,
        version_id: Uuid,
    ) -> Result<AssetPreview> {
        let asset = self.gallery_member(node_id, source_revision, version_id)?;
        AssetStore::open(&self.root, &self.connection, false)?.preview(&asset)
    }

    pub fn gallery_thumbnail(
        &self,
        node_id: Uuid,
        source_revision: &str,
        version_id: Uuid,
        edge: u32,
    ) -> Result<AssetPreview> {
        let asset = self.gallery_member(node_id, source_revision, version_id)?;
        if !is_image(asset.format) && !asset.format.is_vector() {
            return Err(Error::Invalid("Choose an image from this Gallery"));
        }
        AssetStore::open(&self.root, &self.connection, false)?.visual_thumbnail(&asset, edge)
    }

    pub fn export_gallery_video(
        &self,
        node_id: Uuid,
        source_revision: &str,
        version_id: Uuid,
        destination: &Path,
    ) -> Result<()> {
        let asset = self.gallery_member(node_id, source_revision, version_id)?;
        if !is_video(asset.format) {
            return Err(Error::Invalid("Choose a video from this Gallery"));
        }
        AssetStore::open(&self.root, &self.connection, false)?.export(&asset, destination)
    }

    pub fn export_gallery_image(
        &self,
        node_id: Uuid,
        source_revision: &str,
        version_id: Uuid,
        destination: &Path,
    ) -> Result<()> {
        let asset = self.gallery_member(node_id, source_revision, version_id)?;
        if !is_image(asset.format) {
            return Err(Error::Invalid("Choose an image from this Gallery"));
        }
        let store = AssetStore::open(&self.root, &self.connection, false)?;
        if asset.format.needs_display_image()
            && AssetFormat::from_path(destination)? == AssetFormat::Png
        {
            return store.export_display_image(&asset, destination);
        }
        store.export(&asset, destination)
    }

    fn gallery_member(
        &self,
        node_id: Uuid,
        source_revision: &str,
        version_id: Uuid,
    ) -> Result<AssetRef> {
        let (space, _, _) = self.read_head()?;
        let node = space
            .nodes
            .iter()
            .find(|node| node.id == node_id)
            .ok_or(Error::Invalid("Gallery is not in this project"))?;
        let collection = gallery(node)?;
        verify_source_revision(&collection, Some(source_revision))?;
        let item = collection
            .items
            .iter()
            .find(|item| item.version_id == version_id)
            .ok_or(Error::AssetUnavailable)?;
        gallery_asset(&mut self.connection.prepare(ASSET_METADATA_QUERY)?, item)
    }

    pub fn linked_assets(
        &self,
        target_id: Uuid,
        link_id: Uuid,
        revision: Option<&str>,
        offset: usize,
        limit: usize,
    ) -> Result<LinkedFilePage> {
        let (space, _, _) = self.read_data_head()?;
        let (source, link) = linked_source(&space, target_id, link_id)?;
        let collection = LinkedCollection::from_link(self, &space, source, link)?;
        let source_revision = collection.revision();
        check_source_revision(&source_revision, revision)?;
        let total = collection.len();
        let end = page_bounds(offset, limit, total)?;
        Ok(LinkedFilePage {
            source_revision,
            total,
            next_offset: (end < total).then_some(end),
            items: collection.files(&self.connection, offset..end)?,
            unavailable_count: collection.unavailable_count(),
        })
    }

    pub fn linked_text(
        &self,
        target_id: Uuid,
        link_id: Uuid,
        expected: Option<&str>,
    ) -> Result<LinkedText> {
        let (space, _, _) = self.read_data_head()?;
        let (source, link) = linked_source(&space, target_id, link_id)?;
        let is_link_list =
            link.data_type == DataType::LinkCollection && link.target.port_id == "text";
        if link.data_type != DataType::TextContent && !is_link_list {
            return Err(Error::Link(
                "LINK_INCOMPATIBLE",
                "This link does not provide text",
            ));
        }
        let asset_revision = match &source.content {
            Content::Asset { asset } => Some(asset.version_id.to_string()),
            _ => None,
        };
        if let Some(revision) = &asset_revision {
            check_source_revision(revision, expected)?;
        }
        let text = if is_link_list {
            Cow::Owned(sources::link_collection_text(&space, source.id)?)
        } else {
            sources::linked_text(
                &self.connection,
                &self.root,
                &space,
                source,
                &link.source.port_id,
            )?
            .ok_or(Error::Link(
                "SOURCE_NOT_FOUND",
                "The linked text is unavailable",
            ))?
            .text
        };
        let source_revision = asset_revision.unwrap_or_else(|| digest(text.as_bytes()));
        check_source_revision(&source_revision, expected)?;
        Ok(LinkedText {
            source_revision,
            display_text: sources::size_metric_text(&link.source.port_id, &text),
            text: text.into_owned(),
        })
    }

    pub fn checklist_completions(
        &self,
        node_id: Uuid,
        expected: Option<&str>,
        offset: usize,
        limit: usize,
    ) -> Result<ChecklistRecordPage> {
        let (space, _, _) = self.read_head()?;
        let node = space
            .nodes
            .iter()
            .find(|node| node.id == node_id)
            .ok_or(Error::Invalid("That checklist is no longer in Space"))?;
        let list = crate::checklist::Checklist::from_content(&node.content)?;
        let Content::Portal { payload, .. } = &node.content else {
            unreachable!()
        };
        let source_revision = digest(payload.as_bytes());
        check_source_revision(&source_revision, expected)?;
        let rows: Vec<_> = list.items.into_iter().filter(|item| item.done).collect();
        let total = rows.len();
        let end = page_bounds(offset, limit, total)?;
        Ok(ChecklistRecordPage {
            source_revision,
            total,
            next_offset: (end < total).then_some(end),
            groups: list.groups,
            rows: rows.into_iter().skip(offset).take(end - offset).collect(),
        })
    }

    pub fn dataset_page(&self, node_id: Uuid, query: &dataset::Query) -> Result<dataset::Page> {
        let (revision, workbook) = self.dataset_workbook(node_id)?;
        check_source_revision(&revision, query.source_revision.as_deref())?;
        workbook.first_page(revision, query)
    }

    pub fn dataset_workbook(&self, node_id: Uuid) -> Result<(String, dataset::Workbook)> {
        let (space, _, _) = self.read_data_head()?;
        let node = space
            .nodes
            .iter()
            .find(|node| node.id == node_id)
            .ok_or(Error::Invalid("That Dataset is no longer in Space"))?;
        self.dataset_output(&space, node)
    }

    pub fn linked_dataset(
        &self,
        target_id: Uuid,
        link_id: Uuid,
        expected: Option<&str>,
    ) -> Result<(String, dataset::Workbook)> {
        let (space, _, _) = self.read_data_head()?;
        let (node, link) = linked_source(&space, target_id, link_id)?;
        if link.data_type != data_links::DataType::TabularData {
            return Err(Error::Invalid("This link does not carry a Dataset"));
        }
        let (revision, workbook) = self.dataset_output(&space, node)?;
        check_source_revision(&revision, expected)?;
        Ok((revision, workbook))
    }

    pub fn export_workbook(
        &self,
        node_id: Uuid,
        expected: &str,
        sheet: usize,
        destination: &Path,
    ) -> Result<()> {
        if !destination.is_absolute() {
            return Err(Error::Invalid("Choose an absolute export path"));
        }
        let (revision, workbook) = self.dataset_workbook(node_id)?;
        check_source_revision(&revision, Some(expected))?;
        let extension = destination
            .extension()
            .and_then(|part| part.to_str())
            .map(str::to_ascii_lowercase);
        let write = |file: &mut cap_std::fs::File| match extension.as_deref() {
            Some("xlsx") => workbook.export_xlsx(file),
            Some("csv") => workbook.export_sheet(sheet, dataset::Delimiter::Comma, file),
            Some("tsv") => workbook.export_sheet(sheet, dataset::Delimiter::Tab, file),
            _ => Err(Error::Invalid("Choose .csv, .tsv or .xlsx for the export")),
        };
        let public_report = if extension.as_deref() == Some("xlsx") {
            workbook.sheets.iter().any(|sheet| sheet.public_report)
        } else {
            workbook
                .sheets
                .get(sheet)
                .is_some_and(|sheet| sheet.public_report)
        };
        if public_report {
            crate::assets::publish_public_report(destination, write)
        } else {
            crate::assets::publish_export(destination, write)
        }
    }

    pub fn dataset_attachment_preview(
        &self,
        cell: &dataset::CellAddress,
        version_id: Uuid,
    ) -> Result<AssetPreview> {
        let (_, workbook) = self.dataset_workbook(cell.node_id)?;
        let asset = workbook.attachment(cell, version_id)?;
        AssetStore::open(&self.root, &self.connection, false)?.preview(&asset)
    }

    pub fn export_dataset_attachment(
        &self,
        cell: &dataset::CellAddress,
        version_id: Uuid,
        destination: &Path,
    ) -> Result<()> {
        let (_, workbook) = self.dataset_workbook(cell.node_id)?;
        let asset = workbook.attachment(cell, version_id)?;
        if !destination.is_absolute() || AssetFormat::from_path(destination)? != asset.format {
            return Err(Error::Invalid(
                "Choose a destination matching the attachment format",
            ));
        }
        let store = AssetStore::open(&self.root, &self.connection, false)?;
        crate::assets::publish_export(destination, |file| {
            store.copy_verified_with_checkpoint(&asset, file, || Ok(()))
        })
    }

    pub fn export_dataset(
        &self,
        node_id: Uuid,
        source_revision: &str,
        delimiter: dataset::Delimiter,
        destination: &Path,
    ) -> Result<()> {
        if !destination.is_absolute()
            || !destination
                .extension()
                .and_then(|part| part.to_str())
                .is_some_and(|part| part.eq_ignore_ascii_case(delimiter.extension()))
        {
            return Err(Error::Invalid(
                "Choose an export filename with the selected delimiter's extension",
            ));
        }
        let (space, _, _) = self.read_head()?;
        let node = space
            .nodes
            .iter()
            .find(|node| node.id == node_id)
            .ok_or(Error::Invalid("That Dataset is no longer in Space"))?;
        let payload = Dataset::payload(&node.content)?;
        check_source_revision(&digest(payload.as_bytes()), Some(source_revision))?;
        let data = Dataset::decode(payload)?;
        crate::assets::publish_export(destination, |file| data.export(delimiter, file))
    }

    pub fn scheme_graph(&self, node_id: Uuid, expected: Option<&str>) -> Result<scheme::GraphData> {
        let (space, _, _) = self.read_head()?;
        let graph = load_scheme(&space, node_id)?.graph()?;
        check_source_revision(&graph.source_revision, expected)?;
        Ok(graph)
    }

    pub fn export_scheme(
        &self,
        node_id: Uuid,
        base_revision: i64,
        destination: &Path,
    ) -> Result<()> {
        if !destination.is_absolute()
            || !destination
                .extension()
                .and_then(|part| part.to_str())
                .is_some_and(|part| part.eq_ignore_ascii_case("json"))
        {
            return Err(Error::Invalid("Choose a JSON export filename"));
        }
        let (space, head, _) = self.read_head()?;
        if head != base_revision {
            return Err(Error::StaleRevision { current: head });
        }
        let mut scheme = load_scheme(&space, node_id)?;
        if let Some(viewport) = self.plain_viewport(node_id)? {
            scheme.viewport = viewport;
        }
        let bytes = scheme.portable()?;
        crate::assets::publish_export(destination, |file| Ok(file.write_all(&bytes)?))
    }

    pub fn revisions(&self, before: Option<i64>, limit: u16) -> Result<Vec<RevisionEntry>> {
        if !(1..=200).contains(&limit) {
            return Err(Error::Invalid("History page size must be 1–200"));
        }
        let mut statement = self.connection.prepare(
            "SELECT revision, actor, reason, occurred_at, digest FROM revisions
             WHERE ?1 IS NULL OR revision < ?1 ORDER BY revision DESC LIMIT ?2",
        )?;
        let rows = statement.query_map(params![before, limit], |row| {
            Ok(RevisionEntry {
                revision: row.get(0)?,
                actor: row.get(1)?,
                reason: row.get(2)?,
                occurred_at: row.get(3)?,
                digest: row.get(4)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

fn batch_replay(
    db: &Connection,
    operation_id: &str,
    fingerprint: &str,
) -> Result<Option<ImportResult>> {
    let prior: Option<(String, Vec<u8>)> = db
        .query_row(
            "SELECT request_digest, response FROM asset_import_batches WHERE operation_id=?1",
            [operation_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    match prior {
        Some((previous, response)) if previous == fingerprint => Ok(Some(decode(&response)?)),
        Some(_) => Err(Error::Invalid(
            "Operation ID already used for another request",
        )),
        None => Ok(None),
    }
}

const ASSET_METADATA_QUERY: &str = "SELECT metadata FROM asset_versions WHERE version_id=?1";

fn record_asset_version(db: &Connection, asset: &AssetRef) -> Result<()> {
    let version = asset.version_id.to_string();
    db.execute(
        "INSERT INTO asset_versions(version_id, metadata) VALUES (?1, ?2)",
        params![version, serde_json::to_string(asset)?],
    )?;
    db.execute(
        "INSERT INTO asset_locations(version_id, relative_path)
         SELECT version_id, relative_path FROM asset_intents
         WHERE version_id=?1 AND relative_path IS NOT NULL",
        [&version],
    )?;
    db.execute("DELETE FROM asset_intents WHERE version_id=?1", [&version])?;
    Ok(())
}

fn load_scheme(space: &Space, node_id: Uuid) -> Result<scheme::Document> {
    let node = space
        .nodes
        .iter()
        .find(|node| node.id == node_id)
        .ok_or(Error::Invalid("That Schematic is no longer in Space"))?;
    scheme::Document::decode(scheme::Document::payload(&node.content)?)
}

fn ensure_asset_schema(db: &Connection) -> Result<()> {
    let schema = include_str!("schema-assets-v1.sql");
    db.execute_batch(schema)?;
    let intents: String = db.query_row(
        "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'asset_intents'",
        [],
        |row| row.get(0),
    )?;
    if !intents.contains("bytes <= 10737418240") {
        let has_path: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('asset_intents') WHERE name='relative_path')",
            [], |row| row.get(0),
        )?;
        let migration = db.unchecked_transaction()?;
        migration.execute_batch("ALTER TABLE asset_intents RENAME TO asset_intents_legacy;")?;
        migration.execute_batch(schema)?;
        let path_column = if has_path { "relative_path" } else { "NULL" };
        migration.execute_batch(&format!(
            "INSERT INTO asset_intents(version_id, suffix, bytes, sha256, relative_path)
             SELECT version_id, suffix, bytes, sha256, {path_column} FROM asset_intents_legacy;
             DROP TABLE asset_intents_legacy;"
        ))?;
        migration.commit()?;
    }
    let has_path: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('asset_intents') WHERE name='relative_path')",
        [], |row| row.get(0),
    )?;
    if !has_path {
        db.execute_batch("ALTER TABLE asset_intents ADD COLUMN relative_path TEXT;")?;
    }
    Ok(())
}

fn validate_asset_refs(db: &Connection, space: &Space) -> Result<()> {
    let mut statement = db.prepare(ASSET_METADATA_QUERY)?;
    for node in &space.nodes {
        if let Some(asset) = crate::reference_monitor::asset(&node.content)? {
            validate_asset_ref(&mut statement, &asset)?;
        }
        if let Content::Asset { asset } = &node.content {
            validate_asset_ref(&mut statement, asset)?;
        }
        if matches!(&node.content, Content::Portal { type_id, .. } if type_id == scheme::TYPE_ID) {
            for element in load_scheme(space, node.id)?.elements {
                if let Some(asset) = element.asset {
                    validate_asset_ref(&mut statement, &asset)?;
                }
            }
        }
        if Dataset::payload(&node.content).is_ok() {
            for asset in dataset::Workbook::from_content(&node.content)?.assets() {
                validate_asset_ref(&mut statement, asset)?;
            }
        }
        if crate::cinema::portal(&node.content) {
            let journal = crate::cinema::Journal::from_content(&node.content)?;
            if let Some(patch) = journal.patch
                && managed_item(&mut statement, &patch)?.format != AssetFormat::Zip
            {
                return Err(Error::Invalid("The Cinema patch must be a ZIP"));
            }
            for session in journal.sessions {
                for (item, name) in session.assets() {
                    let asset = managed_item(&mut statement, item)?;
                    let format = if name == "notes.md" {
                        AssetFormat::Md
                    } else {
                        AssetFormat::Png
                    };
                    if asset.name != name || asset.format != format {
                        return Err(Error::Invalid("Invalid Cinema file"));
                    }
                }
            }
        }
        if let Ok(document) = crate::workflow::Document::from_content(&node.content) {
            for item in document.output {
                managed_item(&mut statement, &item)?;
            }
            if !document.layout_imports.is_empty() {
                if !matches!(&node.content, Content::Portal { type_id, .. } if type_id == crate::workflow::LAYOUT)
                {
                    return Err(Error::Invalid("Only Framework can own imported artwork"));
                }
                let collection = Gallery {
                    items: document.layout_imports,
                };
                collection.validate()?;
                for item in collection.items {
                    let asset = managed_item(&mut statement, &item)?;
                    if !(data_links::is_image(asset.format) || asset.format.is_vector()) {
                        return Err(Error::Invalid("Framework references an unsupported image"));
                    }
                }
            }
            if let Some(archive) = document.archive {
                let asset = managed_item(&mut statement, &archive)?;
                if asset.format != AssetFormat::Zip
                    || document.archive_name.as_ref() != Some(&asset.name)
                {
                    return Err(Error::Invalid("Invalid Documentary archive reference"));
                }
            }
        }
        if matches!(&node.content, Content::Portal { type_id, schema_version: 1, .. } if type_id == GALLERY)
        {
            for item in gallery(node)?.items {
                gallery_asset(&mut statement, &item)?;
            }
        }
        if matches!(&node.content, Content::Portal { type_id, schema_version: 1, .. } if type_id == crate::research::TYPE_ID)
        {
            let research = crate::research::Document::from_content(&node.content)?;
            for asset in research
                .sources
                .iter()
                .flat_map(|source| &source.versions)
                .filter_map(|version| version.material.asset())
            {
                validate_asset_ref(&mut statement, asset)?;
            }
        }
        if matches!(&node.content, Content::Portal { type_id, schema_version: 1, .. } if type_id == crate::editor::TYPE_ID)
        {
            let edit = crate::editor::Document::from_content(&node.content)?;
            for item in &edit.batch {
                managed_item(&mut statement, item)?;
            }
            if let Some(asset) = &edit.generated {
                validate_asset_ref(&mut statement, asset)?;
            }
            if let Some(recipe) = &edit.recipe {
                validate_asset_ref(&mut statement, &recipe.source)?;
            }
            for export in &edit.exports {
                validate_asset_ref(&mut statement, &export.recipe.source)?;
                validate_asset_ref(&mut statement, &export.asset)?;
            }
        }
    }
    Ok(())
}

fn media_collection(node: &Node) -> Result<Gallery> {
    if matches!(&node.content, Content::Portal { type_id, .. } if type_id == crate::workflow::LAYOUT)
    {
        return Ok(Gallery {
            items: crate::workflow::Document::from_content(&node.content)?.layout_imports,
        });
    }
    gallery(node)
}

fn gallery_asset(statement: &mut rusqlite::Statement<'_>, item: &GalleryItem) -> Result<AssetRef> {
    let asset = managed_item(statement, item)?;
    if !data_links::is_gallery_media(asset.format) {
        return Err(Error::Invalid(
            "Gallery references an unsupported media item",
        ));
    }
    Ok(asset)
}

fn managed_item(statement: &mut rusqlite::Statement<'_>, item: &GalleryItem) -> Result<AssetRef> {
    let stored: Option<String> = statement
        .query_row([item.version_id.to_string()], |row| row.get(0))
        .optional()?;
    let asset: AssetRef = serde_json::from_str(stored.as_deref().ok_or(Error::AssetUnavailable)?)?;
    if asset.asset_id != item.asset_id || asset.version_id != item.version_id {
        return Err(Error::Invalid(
            "The collection references an invalid resource",
        ));
    }
    asset.validate()?;
    Ok(asset)
}

fn resolved_space(space: &Space) -> Cow<'_, Space> {
    match data_links::resolved_links(&space.nodes, &space.links) {
        Cow::Borrowed(_) => Cow::Borrowed(space),
        Cow::Owned(links) => Cow::Owned(Space {
            links,
            ..space.clone()
        }),
    }
}

fn apply_connection(space: &mut Space, change: Change) -> Result<()> {
    let change = match change {
        Change::AddConnected {
            node,
            id,
            source,
            target,
        } => {
            if node.id != source.node_id && node.id != target.node_id {
                return Err(Error::Invalid("The new object must be connected"));
            }
            space.apply(Change::Add { node }, None)?;
            Change::Connect { id, source, target }
        }
        change => change,
    };
    space.apply(change, None)
}

fn new_connections(before: &[DataLink], after: &[DataLink]) -> Vec<DataLink> {
    let previous: BTreeMap<_, _> = before.iter().map(|link| (link.id, link)).collect();
    after
        .iter()
        .filter(|link| previous.get(&link.id).copied() != Some(*link))
        .cloned()
        .collect()
}

fn apply_linked_snapshot(
    db: &Connection,
    root: &Dir,
    space: &mut Space,
    link: &DataLink,
    staged_assets: &[AssetRef],
) -> Result<()> {
    let target = space.node_mut(link.target.node_id)?;
    if data_links::is_gallery_input(&target.content, &link.target.port_id) {
        return gallery_input::append_media(db, root, space, link, staged_assets);
    }
    if link.target.port_id == "data"
        && link.data_type == DataType::TableSource
        && let Content::Asset { asset } = &space.node_mut(link.source.node_id)?.content
        && asset.format.is_table()
    {
        let mut workbook = dataset::table_asset(&AssetStore::open(root, db, false)?, asset)?;
        workbook.mark_file_source(link.id);
        return dataset::Workbook::append_source(
            &mut space.node_mut(link.target.node_id)?.content,
            workbook,
        );
    }
    Ok(())
}

fn linked_source(space: &Space, target_id: Uuid, link_id: Uuid) -> Result<(&Node, &DataLink)> {
    let unavailable = || Error::Link("SOURCE_NOT_FOUND", "The source link is unavailable");
    let link = space
        .links
        .iter()
        .find(|link| link.id == link_id && link.target.node_id == target_id)
        .ok_or_else(unavailable)?;
    let source = space
        .nodes
        .iter()
        .find(|node| node.id == link.source.node_id)
        .ok_or_else(unavailable)?;
    let target = space
        .nodes
        .iter()
        .find(|node| node.id == target_id)
        .ok_or_else(unavailable)?;
    if !readable_link(source, target, link) {
        return Err(unavailable());
    }
    Ok((source, link))
}

fn check_source_revision(current: &str, expected: Option<&str>) -> Result<()> {
    if expected.is_some_and(|expected| expected != current) {
        return Err(Error::Link(
            "SOURCE_CHANGED",
            "The source changed. Refresh to read its current version",
        ));
    }
    Ok(())
}

fn verify_source_revision(collection: &Gallery, expected: Option<&str>) -> Result<String> {
    let current = collection.revision();
    check_source_revision(&current, expected)?;
    Ok(current)
}

fn page_bounds(offset: usize, limit: usize, total: usize) -> Result<usize> {
    if limit == 0 || limit > 100 || offset > total {
        return Err(Error::Invalid("Invalid asset page bounds"));
    }
    Ok((offset + limit).min(total))
}

enum ManagedCollection<'a> {
    Empty,
    File(Cow<'a, AssetRef>),
    Gallery {
        collection: Gallery,
        revision: String,
        skipped_videos: usize,
    },
}

impl<'a> ManagedCollection<'a> {
    fn pool(
        db: &Connection,
        root: &Dir,
        space: &'a Space,
        links: &[DataLink],
        root_id: Uuid,
        budget: &mut usize,
    ) -> Result<Self> {
        let mut items = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let origins = sources::pool_sources(space, links, root_id)?;
        *budget = budget.checked_sub(origins.len()).ok_or(Error::Limit)?;
        for (source, link) in origins {
            if matches!(&source.content, Content::Portal { type_id, .. }
                if type_id == crate::workflow::EDITOR || type_id == crate::dataset::TYPE_ID)
                || crate::file_filter::Filter::from_content(&source.content).is_some()
            {
                continue;
            }
            let collection = if let Content::Asset { asset } = &source.content {
                Self::File(Cow::Borrowed(asset))
            } else if link.source.port_id == "images"
                && matches!(&source.content, Content::Portal { type_id, .. } if type_id == GALLERY)
            {
                Self::all_gallery_media(source)?
            } else if matches!(
                link.data_type,
                DataType::ImageCollection | DataType::FileCollection
            ) && !matches!(&source.content, Content::Portal { type_id, .. } if type_id == crate::directory::DIRECTORY_TYPE)
            {
                Self::from_link(db, root, space, source, link)?
            } else {
                continue;
            };
            for asset in collection.assets(db, 0..collection.len())? {
                if seen.insert(asset.version_id) {
                    if items.len() >= 5_000 {
                        return Err(Error::Limit);
                    }
                    items.push(GalleryItem {
                        asset_id: asset.asset_id,
                        version_id: asset.version_id,
                    });
                }
            }
        }
        Ok(Self::from_items(items))
    }
    fn all_gallery_media(node: &Node) -> Result<Self> {
        let collection = gallery(node).map_err(|_| {
            Error::Link("SOURCE_NOT_FOUND", "The collection provider is unavailable")
        })?;
        Ok(Self::Gallery {
            revision: collection.revision(),
            collection,
            skipped_videos: 0,
        })
    }

    fn from_items(items: Vec<GalleryItem>) -> Self {
        let collection = Gallery { items };
        Self::Gallery {
            revision: collection.revision(),
            collection,
            skipped_videos: 0,
        }
    }

    fn still_images(mut self, db: &Connection, include_vectors: bool) -> Result<Self> {
        if let Self::Gallery {
            collection,
            skipped_videos,
            ..
        } = &mut self
        {
            let mut statement = db.prepare(ASSET_METADATA_QUERY)?;
            let mut images = Vec::with_capacity(collection.items.len());
            for item in &collection.items {
                let asset = gallery_asset(&mut statement, item)?;
                if is_video(asset.format) {
                    *skipped_videos += 1;
                } else if !asset.format.is_vector() || include_vectors {
                    images.push(*item);
                }
            }
            collection.items = images;
        }
        Ok(self)
    }

    fn from_link(
        db: &Connection,
        root: &Dir,
        space: &'a Space,
        node: &'a Node,
        link: &DataLink,
    ) -> Result<Self> {
        if !matches!(
            link.data_type,
            DataType::FileCollection | DataType::ImageCollection
        ) {
            return Err(Error::Link(
                "LINK_INCOMPATIBLE",
                "This source does not provide an asset collection",
            ));
        }
        match &node.content {
            Content::Asset { asset } => Ok(Self::File(Cow::Borrowed(asset))),
            content if crate::reference_monitor::is_monitor(content) => {
                Ok(crate::reference_monitor::asset(content)?.map_or(Self::Empty, |asset| Self::File(Cow::Owned(asset))))
            }
            Content::Portal { type_id, .. } if type_id == data_links::POOL => {
                let links = data_links::resolved_links(&space.nodes, &space.links);
                Self::pool(db, root, space, &links, node.id, &mut 50_000)
            }
            Content::Portal { type_id, .. }
                if type_id == crate::editor::TYPE_ID && link.source.port_id == "batch" =>
            {
                Ok(Self::from_items(
                    crate::editor::Document::from_content(&node.content)?.batch,
                ))
            }
            Content::Portal { type_id, .. } if type_id == crate::editor::TYPE_ID => {
                Ok(editor::output_asset(db, root, space, node.id)?
                    .map_or(Self::Empty, |asset| Self::File(Cow::Owned(asset))))
            }
            content if crate::cinema::portal(content) => {
                let journal = crate::cinema::Journal::from_content(content)?;
                let items = if link.source.port_id == "patch" {
                    journal.patch.into_iter().collect()
                } else {
                    journal.batch()
                };
                Ok(Self::from_items(items))
            }
            Content::Portal { type_id, .. } if crate::workflow::produces_files(type_id) => {
                let document = crate::workflow::Document::from_content(&node.content)?;
                let items = if link.source.port_id == "archive" {
                    document.archive.into_iter().collect()
                } else {
                    document.output
                };
                Ok(Self::from_items(items))
            }
            _ if link.target.port_id == "files"
                && space.nodes.iter().any(|target| {
                    target.id == link.target.node_id
                        && matches!(&target.content, Content::Portal { type_id, .. } if matches!(type_id.as_str(), crate::workflow::DOCUMENTS | crate::workflow::CONVERTER))
                }) => Self::all_gallery_media(node),
            _ => {
                let collection = Self::all_gallery_media(node)?;
                if link.data_type == DataType::ImageCollection {
                    collection.still_images(db, link.target.port_id == "files")
                } else {
                    Ok(collection)
                }
            }
        }
    }

    fn len(&self) -> usize {
        match self {
            Self::Empty => 0,
            Self::File(_) => 1,
            Self::Gallery { collection, .. } => collection.items.len(),
        }
    }

    fn revision(&self) -> String {
        match self {
            Self::Empty => Gallery { items: Vec::new() }.revision(),
            Self::File(asset) => Gallery {
                items: vec![GalleryItem {
                    asset_id: asset.asset_id,
                    version_id: asset.version_id,
                }],
            }
            .revision(),
            Self::Gallery { revision, .. } => revision.clone(),
        }
    }

    fn skipped_videos(&self) -> usize {
        match self {
            Self::Empty | Self::File(_) => 0,
            Self::Gallery { skipped_videos, .. } => *skipped_videos,
        }
    }

    fn assets(&self, db: &Connection, range: Range<usize>) -> Result<Vec<AssetRef>> {
        let mut statement = db.prepare(ASSET_METADATA_QUERY)?;
        match self {
            Self::Empty => Ok(vec![]),
            Self::File(asset) => {
                validate_asset_ref(&mut statement, asset)?;
                Ok(if range.is_empty() {
                    vec![]
                } else {
                    vec![asset.as_ref().clone()]
                })
            }
            Self::Gallery { collection, .. } => collection.items[range]
                .iter()
                .map(|item| managed_item(&mut statement, item))
                .collect(),
        }
    }

    fn version(&self, db: &Connection, version_id: Uuid) -> Result<Option<AssetRef>> {
        match self {
            Self::File(asset) if asset.version_id == version_id => {
                validate_asset_ref(&mut db.prepare(ASSET_METADATA_QUERY)?, asset)?;
                Ok(Some(asset.as_ref().clone()))
            }
            Self::Empty | Self::File(_) => Ok(None),
            Self::Gallery { collection, .. } => collection
                .items
                .iter()
                .find(|item| item.version_id == version_id)
                .map(|item| managed_item(&mut db.prepare(ASSET_METADATA_QUERY)?, item))
                .transpose(),
        }
    }
}

fn asset_page(
    db: &Connection,
    gallery: &Gallery,
    expected: Option<&str>,
    offset: usize,
    limit: usize,
) -> Result<AssetPage> {
    let source_revision = verify_source_revision(gallery, expected)?;
    let total = gallery.items.len();
    let end = page_bounds(offset, limit, total)?;
    let mut statement = db.prepare(ASSET_METADATA_QUERY)?;
    let items = gallery.items[offset..end]
        .iter()
        .map(|item| gallery_asset(&mut statement, item))
        .collect::<Result<_>>()?;
    Ok(AssetPage {
        source_revision,
        total,
        next_offset: (end < total).then_some(end),
        items,
        image_dimensions: None,
    })
}

fn validate_asset_ref(statement: &mut rusqlite::Statement<'_>, asset: &AssetRef) -> Result<()> {
    let data: Option<String> = statement
        .query_row([asset.version_id.to_string()], |row| row.get(0))
        .optional()?;
    let recorded: Option<AssetRef> = data.as_deref().map(serde_json::from_str).transpose()?;
    if recorded.as_ref() != Some(asset) {
        return Err(Error::Invalid(
            "This asset version is not part of the project",
        ));
    }
    Ok(())
}

fn append_revision(
    db: &Connection,
    revision: i64,
    state: &Space,
    operation_id: &str,
    fingerprint: &str,
    reason: &str,
    navigation: Navigation,
) -> Result<()> {
    let snapshot = encode(state)?;
    let hash = digest(&snapshot);
    db.execute(
        "INSERT INTO revisions(revision, operation_id, actor, reason, snapshot, digest, request_digest)
         VALUES (?1, ?2, 'local-user', ?3, ?4, ?5, ?6)",
        params![revision, operation_id, reason, snapshot, hash, fingerprint],
    )?;
    db.execute(
        "INSERT INTO revision_navigation(revision, undo_revision, redo_revision) VALUES (?1, ?2, ?3)",
        params![revision, navigation.undo, navigation.redo],
    )?;
    db.execute("UPDATE head SET revision=?1 WHERE id=1", [revision])?;
    Ok(())
}

fn navigation_for(connection: &Connection, revision: i64) -> Result<Navigation> {
    let value = connection
        .query_row(
            "SELECT undo_revision, redo_revision FROM revision_navigation WHERE revision=?1",
            [revision],
            |row| {
                Ok(Navigation {
                    undo: row.get(0)?,
                    redo: row.get(1)?,
                })
            },
        )
        .optional()?;
    // Early v1 projects recorded only linear edits. Those immutable snapshots remain valid.
    let value = value.unwrap_or(Navigation {
        undo: (revision > 0).then_some(revision - 1),
        redo: None,
    });
    if [value.undo, value.redo]
        .into_iter()
        .flatten()
        .any(|target| target < 0 || target >= revision)
    {
        return Err(Error::Corrupt("Invalid revision navigation"));
    }
    Ok(value)
}

fn reason(edit: &Change) -> &'static str {
    match edit {
        Change::Add { .. } => "add",
        Change::BuildGraph { .. } => "buildGraph",
        Change::AddConnected { .. } => "addConnected",
        Change::Move { .. } => "move",
        Change::MoveSelection { .. } => "moveSelection",
        Change::ResizeNode { .. } => "resizeNode",
        Change::SetSpaceColor { .. } | Change::SetSpaceColors { .. } => "setSpaceColor",
        Change::RenameProject { .. } => "renameProject",
        Change::RenameNode { .. } => "renameNode",
        Change::EditNote { .. } => "editNote",
        Change::EditArrow { .. } => "editArrow",
        Change::SetDirectoryFolder { .. } => "setDirectoryFolder",
        Change::SetDirectoryExclusion { .. } => "setDirectoryExclusion",
        Change::EditChecklist { .. } => "editChecklist",
        Change::ImportDataset { .. } => "importDataset",
        Change::EditDatasetCell { .. } => "editDatasetCell",
        Change::EditDataset { .. } => "editDataset",
        Change::EditScheme { .. } => "editScheme",
        Change::EditCalendar { .. } => "editCalendar",
        Change::CompleteCalendarSchedule { .. } => "completeCalendarSchedule",
        Change::EditLinkInspection { .. } => "editLinkInspection",
        Change::EditSources { .. } => "editSources",
        Change::EditWorkflow { .. } => "editWorkflow",
        Change::EditTypingTrainer { .. } => "editTypingTrainer",
        Change::EditTranslationTrainer { .. } => "editTranslationTrainer",
        Change::PublishWorkflow { .. } => "runWorkflow",
        Change::EditSite { .. } => "editSite",
        Change::EditCinema { .. } => "editCinema",
        Change::EditResearch { .. } => "editResearch",
        Change::EditEditor { .. } => "editEditor",
        Change::SetPipelineBatch { .. } => "runPipelineBatch",
        Change::EditEditorCanvas { .. } => "editEditorCanvas",
        Change::SaveIntelligentResult { .. } => "saveIntelligentResult",
        Change::EditGallery { .. } => "editGallery",
        Change::SetPaletteColors { .. } => "setPaletteColors",
        Change::SetMetadataData { .. } => "setMetadataData",
        Change::Connect { .. } => "connect",
        Change::Disconnect { .. } => "disconnect",
        Change::DeleteNode { .. } => "deleteNode",
        Change::DeleteSelection { .. } => "deleteSelection",
        Change::GroupSelection { .. } => "groupSelection",
        Change::RenameGroup { .. } => "renameGroup",
        Change::ResizeGroup { .. } => "resizeGroup",
        Change::Ungroup { .. } => "ungroup",
        Change::Paste { .. } => "paste",
        Change::RestoreRevision { .. } => "restoreRevision",
        Change::SaveVersion => "saveVersion",
        Change::Undo => "undo",
        Change::Redo => "redo",
    }
}

fn publish_new_project(root: &Path, staging: &PathBuf) -> Result<()> {
    for entry in fs::read_dir(root)? {
        if entry?.path() != *staging {
            return Err(Error::AlreadyExists);
        }
    }
    fs::rename(staging, root.join(".forge"))?;
    Ok(())
}

fn read_snapshot(connection: &Connection, project_id: Uuid, revision: i64) -> Result<Space> {
    let stored: Option<(Vec<u8>, String)> = connection
        .query_row(
            "SELECT snapshot, digest FROM revisions WHERE revision=?1 AND length(snapshot) <= ?2",
            params![revision, MAX_SPACE_BYTES as i64],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let (encoded, hash) = stored.ok_or(Error::Corrupt("Missing or oversized revision"))?;
    if digest(&encoded) != hash {
        return Err(Error::Corrupt("Project revision checksum mismatch"));
    }
    let mut snapshot: Space = decode(&encoded)?;
    if snapshot.project_id != project_id {
        return Err(Error::Corrupt("Revision belongs to another project"));
    }
    snapshot.remove_retired_links();
    snapshot.validate()?;
    Ok(snapshot)
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn encode(value: &impl Serialize) -> Result<Vec<u8>> {
    let bytes = serde_json::to_vec(value)?;
    if bytes.len() > MAX_SPACE_BYTES {
        return Err(Error::Limit);
    }
    Ok(bytes)
}

fn decode<T: DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    if bytes.len() > MAX_SPACE_BYTES {
        return Err(Error::Limit);
    }
    Ok(serde_json::from_slice(bytes)?)
}

fn read_project_manifest(
    root: &Path,
    expected_project_id: Option<Uuid>,
) -> Result<(PathBuf, Manifest)> {
    check_directory(root)?;
    let metadata = root.join(".forge");
    check_directory(&metadata)?;
    let manifest_path = metadata.join("project.json");
    check_file(&manifest_path)?;
    if fs::metadata(&manifest_path)?.len() > 4096 {
        return Err(Error::Corrupt("Project manifest is unexpectedly large"));
    }
    let manifest: Manifest = serde_json::from_reader(File::open(manifest_path)?)?;
    if manifest.format != "forge-project" || manifest.project_id.is_nil() {
        return Err(Error::Corrupt("Invalid Forge project identity"));
    }
    if expected_project_id.is_some_and(|expected| expected != manifest.project_id) {
        return Err(Error::Invalid("This folder belongs to a different project"));
    }
    if manifest.schema_version != SCHEMA {
        return Err(Error::UnsupportedSchema(manifest.schema_version));
    }
    Ok((metadata, manifest))
}

fn check_directory(path: &Path) -> Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_dir() || is_link(&metadata) {
        return Err(Error::Invalid("Project path must be an ordinary directory"));
    }
    Ok(())
}

fn check_file(path: &Path) -> Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() || is_link(&metadata) {
        return Err(Error::Invalid("Project metadata must be an ordinary file"));
    }
    Ok(())
}

pub(crate) fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}
