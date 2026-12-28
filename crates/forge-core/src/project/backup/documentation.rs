use super::*;
use crate::project::clipboard::clipboard_references;
use crate::workflow::{DOCUMENTS, Document};
use std::collections::BTreeSet;

const DIRECTORY: &str = ".forge/";
const SNAPSHOT: &str = "workspace.sqlite";
const PROJECT_FILE: &str = "project.json";
const ASSETS: &str = "assets.json";
const INDEX: &str = "manifest.json";
const FORMAT_NAME: &str = "forge-documentation";
const MAX_DATABASE: u64 = 128 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Revision {
    format: String,
    version: u32,
    forge_version: String,
    source_project_id: Uuid,
    source_revision: i64,
    source_root: PathBuf,
    components: BTreeSet<String>,
    checksums: BTreeMap<String, String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RequiredAsset {
    asset: AssetRef,
    nodes: Vec<Uuid>,
    storage: String,
    original: Option<PathBuf>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingAsset {
    pub version_id: Uuid,
    pub name: String,
    pub nodes: Vec<Uuid>,
}

fn index_assets(space: &Space) -> Result<BTreeMap<Uuid, Vec<Uuid>>> {
    let mut versions = BTreeMap::<Uuid, Vec<Uuid>>::new();
    for node in &space.nodes {
        for version in clipboard_references(node)?
            .into_iter()
            .collect::<BTreeSet<_>>()
        {
            versions.entry(version).or_default().push(node.id);
        }
    }
    Ok(versions)
}

fn snapshot_space(mut space: Space) -> Result<(Space, BTreeSet<String>)> {
    let mut components = BTreeSet::new();
    for node in &mut space.nodes {
        let Content::Portal { type_id, .. } = &node.content else {
            continue;
        };
        if type_id == DOCUMENTS {
            Document::update(&mut node.content, None, Some(Vec::new()), None, None)?;
        } else if type_id == crate::editor::TYPE_ID {
            let document = crate::editor::Document::from_content(&node.content)?;
            for element in document.canvas.iter().flat_map(|canvas| &canvas.elements) {
                let model = match element.kind {
                    scheme::ShapeKind::SelectObject => "sam3",
                    scheme::ShapeKind::AutoMask => "biRefNetV2",
                    scheme::ShapeKind::Parallax => "parallax",
                    _ => continue,
                };
                components.insert(model.to_owned());
            }
        }
    }
    space.validate()?;
    Ok((space, components))
}

// Build a fresh database for a single head, without copying old revisions, sessions or jobs.
fn seed(
    project: &Project,
    mut space: Space,
    viewport: Viewport,
    assets: &[RequiredAsset],
) -> Result<()> {
    space.project_id = project.id;
    let snapshot = encode(&space)?;
    let tx = project.connection.unchecked_transaction()?;
    tx.execute("UPDATE revisions SET reason='documentationSnapshot', snapshot=?1, digest=?2 WHERE revision=0",
        params![&snapshot, digest(&snapshot)])?;
    tx.execute(
        "UPDATE head SET viewport=?1 WHERE id=1",
        [encode(&viewport)?],
    )?;
    for item in assets {
        record_asset_version(&tx, &item.asset)?;
    }
    validate_asset_refs(&tx, &space)?;
    tx.commit()?;
    Ok(())
}

fn read_member(zip: &mut ZipArchive<File>, name: &str, limit: u64) -> Result<Vec<u8>> {
    let mut file = zip_result(zip.by_name(&format!("{DIRECTORY}{name}")))?;
    if file.size() == 0 || file.size() > limit || file.encrypted() || file.is_dir() {
        return Err(invalid_archive("Invalid Documentation snapshot member"));
    }
    let mut bytes = Vec::new();
    (&mut file).take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != file.size() {
        return Err(invalid_archive("Incomplete Documentation snapshot member"));
    }
    Ok(bytes)
}

fn open_revision(path: &Path) -> Result<(ZipArchive<File>, Revision)> {
    let mut input = files::open_archive(path)?;
    let size = input.metadata()?.len();
    let count = validate_directory_trailer(&mut input, size, 4..=5000)?;
    input.rewind()?;
    let mut zip = zip_result(ZipArchive::new(input))?;
    if zip.len() != count
        || zip.offset() != 0
        || zip.has_duplicate_names()
        || zip_result(zip.has_overlapping_entries())?
    {
        return Err(invalid_archive("Invalid Documentation ZIP"));
    }
    let mut names = HashSet::new();
    for index in 0..zip.len() {
        let entry = zip_result(zip.by_index(index))?;
        let name = zip_result(entry.name())?;
        if matches!(name.as_ref(), ".docs/" | ".history/")
            && names.insert(name.trim_end_matches('/').to_uppercase())
            && entry.is_dir()
            && entry.size() == 0
            && !entry.encrypted()
        {
            continue;
        }
        if !files::valid_relative(name.as_ref())
            || !names.insert(name.to_uppercase())
            || entry.encrypted()
            || (name
                .split('/')
                .next()
                .is_some_and(|part| part.eq_ignore_ascii_case(".forge"))
                && !matches!(
                    name.as_ref(),
                    ".forge/project.json"
                        | ".forge/workspace.sqlite"
                        | ".forge/assets.json"
                        | ".forge/manifest.json"
                ))
        {
            return Err(invalid_archive(
                "Unexpected entry in Documentation revision",
            ));
        }
    }
    let revision: Revision = serde_json::from_slice(&read_member(&mut zip, INDEX, 64 * 1024)?)?;
    if revision.format != FORMAT_NAME
        || revision.version != 1
        || revision.source_project_id.is_nil()
        || revision.source_revision < 0
        || revision.checksums.len() != 3
    {
        return Err(invalid_archive(
            "Choose a Documentation revision with the Forge source enabled",
        ));
    }
    Ok((zip, revision))
}

fn checked_member(
    zip: &mut ZipArchive<File>,
    revision: &Revision,
    name: &str,
    limit: u64,
) -> Result<Vec<u8>> {
    let bytes = read_member(zip, name, limit)?;
    if revision.checksums.get(name) != Some(&digest(&bytes)) {
        return Err(invalid_archive("Documentation snapshot checksum mismatch"));
    }
    Ok(bytes)
}

fn local_source(path: &Path) -> Option<cap_std::fs::File> {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return None;
    }
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(std::path::Component::Prefix(prefix))
        if matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    {
        return None;
    }
    let file = crate::assets::open_source(path).ok()?;
    files::fingerprint_archive_member(&file).ok()?;
    Some(file)
}

fn try_file(store: &AssetStore, path: &Path, asset: &AssetRef) -> Result<bool> {
    let Some(mut file) = local_source(path) else {
        return Ok(false);
    };
    if file.metadata()?.len() != asset.bytes {
        return Ok(false);
    }
    match store.restore_missing_version(&mut file, asset) {
        Ok(()) => Ok(true),
        Err(Error::AssetIntegrity | Error::Invalid(_)) => Ok(false),
        Err(error) => Err(error),
    }
}

impl Project {
    pub fn documentation_snapshot(
        &self,
        directory: &Path,
        base_revision: i64,
        origins: BTreeMap<Uuid, PathBuf>,
    ) -> Result<()> {
        let (space, revision, viewport) = self.read_head()?;
        if revision != base_revision {
            return Err(Error::StaleRevision { current: revision });
        }
        let (space, components) = snapshot_space(space)?;
        let locations = crate::assets::AssetLocations::load(&self.connection)?;
        let mut items = Vec::new();
        for (version, nodes) in index_assets(&space)? {
            let metadata: String =
                self.connection
                    .query_row(ASSET_METADATA_QUERY, [version.to_string()], |row| {
                        row.get(0)
                    })?;
            let asset: AssetRef = serde_json::from_str(&metadata)?;
            let storage = locations.path(&asset);
            let original = origins
                .get(&version)
                .filter(|path| path.is_absolute())
                .cloned();
            items.push(RequiredAsset {
                asset,
                nodes,
                storage,
                original,
            });
        }
        let project = Self::create(directory, space.title.clone())?;
        seed(&project, space, viewport, &items)?;
        let meta = directory.join(".forge");
        let mut cameras = self
            .connection
            .prepare("SELECT node_id, viewport FROM plain_viewports")?;
        for row in cameras.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
        })? {
            let (node, bytes) = row?;
            project.connection.execute(
                "INSERT INTO plain_viewports(node_id, viewport) VALUES (?1,?2)",
                params![node, bytes],
            )?;
        }
        drop(project);
        fs::write(meta.join(ASSETS), serde_json::to_vec_pretty(&items)?)?;
        let mut checksums = BTreeMap::new();
        for name in [PROJECT_FILE, SNAPSHOT, ASSETS] {
            checksums.insert(name.to_owned(), digest(&fs::read(meta.join(name))?));
        }
        let index = Revision {
            format: FORMAT_NAME.into(),
            version: 1,
            forge_version: env!("CARGO_PKG_VERSION").into(),
            source_project_id: self.id,
            source_revision: revision,
            source_root: self.canonical_root.clone(),
            components,
            checksums,
        };
        fs::write(meta.join(INDEX), serde_json::to_vec_pretty(&index)?)?;
        Ok(())
    }

    pub fn inspect_documentation(path: &Path) -> Result<Uuid> {
        Ok(open_revision(path)?.1.source_project_id)
    }

    pub fn restore_documentation(
        path: &Path,
        destination: &Path,
        source_id: Uuid,
        trusted_root: Option<PathBuf>,
        allow_saved_paths: bool,
        origins: BTreeMap<Uuid, PathBuf>,
    ) -> Result<Self> {
        let destination = files::absolute_destination(destination)?;
        let parent = destination.parent().expect("checked destination");
        if destination.symlink_metadata().is_ok()
            || parent
                .ancestors()
                .any(|folder| folder.join(".forge/project.json").exists())
        {
            return Err(boundary(
                "Choose a new folder outside an existing Forge project",
            ));
        }
        let (mut zip, revision) = open_revision(path)?;
        if revision.source_project_id != source_id {
            return Err(invalid_archive("The selected revision changed"));
        }
        let manifest: Manifest =
            serde_json::from_slice(&checked_member(&mut zip, &revision, PROJECT_FILE, 4096)?)?;
        let assets: Vec<RequiredAsset> =
            serde_json::from_slice(&checked_member(&mut zip, &revision, ASSETS, MAX_MANIFEST)?)?;
        if manifest.format != "forge-project"
            || manifest.schema_version != SCHEMA
            || manifest.project_id.is_nil()
            || assets.len() > MAX_MEMBERS
        {
            return Err(invalid_archive("Unsupported Documentation snapshot"));
        }
        let source = files::Scratch::create(parent)?;
        let db_path = source.path().join(SNAPSHOT);
        fs::write(
            &db_path,
            checked_member(&mut zip, &revision, SNAPSHOT, MAX_DATABASE)?,
        )?;
        let db = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")?;
        let (head, encoded): (i64, Vec<u8>) = db.query_row(
            "SELECT revision, viewport FROM head WHERE id=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if head != 0 {
            return Err(invalid_archive("Expected one Documentation revision"));
        }
        let viewport: Viewport = decode(&encoded)?;
        viewport.validate()?;
        let space = read_snapshot(&db, manifest.project_id, head)?;
        let mut expected = index_assets(&space)?;
        for item in &assets {
            item.asset.validate()?;
            if expected.remove(&item.asset.version_id).as_ref() != Some(&item.nodes)
                || !crate::assets::valid_storage_path(&item.storage)
            {
                return Err(invalid_archive(
                    "The asset list differs from the saved canvas",
                ));
            }
        }
        if !expected.is_empty() {
            return Err(invalid_archive("Incomplete Documentation asset list"));
        }
        let scratch = files::Scratch::create(parent)?;
        let project = Self::create(scratch.path(), space.title.clone())?;
        seed(&project, space, viewport, &assets)?;
        let mut cameras =
            db.prepare("SELECT node_id, viewport FROM plain_viewports LIMIT 25000")?;
        for row in cameras.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
        })? {
            let (node, bytes) = row?;
            let node =
                Uuid::parse_str(&node).map_err(|_| invalid_archive("Invalid canvas identifier"))?;
            project.save_plain_viewport(node, decode(&bytes)?)?;
        }
        drop(cameras);
        drop(db);
        let store = AssetStore::open(&project.root, &project.connection, true)?;
        project.connection.execute_batch("CREATE TABLE documentation_missing(version_id TEXT PRIMARY KEY REFERENCES asset_versions(version_id)) STRICT;")?;
        let mut candidates_by_size = BTreeMap::<u64, Vec<usize>>::new();
        for i in 0..zip.len() {
            let entry = zip_result(zip.by_index(i))?;
            if !entry.is_dir() && entry.name().is_ok_and(|name| !name.starts_with(DIRECTORY)) {
                candidates_by_size.entry(entry.size()).or_default().push(i);
            }
        }
        let root = trusted_root
            .as_ref()
            .or_else(|| allow_saved_paths.then_some(&revision.source_root));
        for item in &assets {
            let asset = &item.asset;
            let mut found = false;
            // Only paths authorized in the local profile can be opened without a new picker.
            if let Some(path) = origins.get(&asset.version_id) {
                found = try_file(&store, path, asset)?;
            }
            if !found
                && allow_saved_paths
                && let Some(path) = &item.original
            {
                found = try_file(&store, path, asset)?;
            }
            if !found && let Some(root) = root {
                found = try_file(&store, &root.join(&item.storage), asset)?;
            }
            if !found && let Some(candidates) = candidates_by_size.get(&asset.bytes) {
                for index in candidates {
                    let mut member = zip_result(zip.by_index(*index))?;
                    match store.restore_missing_version(&mut member, asset) {
                        Ok(()) => {
                            found = true;
                            break;
                        }
                        Err(Error::AssetIntegrity | Error::Invalid(_)) => (),
                        Err(error) => return Err(error),
                    }
                }
            }
            if !found {
                project.connection.execute(
                    "INSERT INTO documentation_missing VALUES (?1)",
                    [asset.version_id.to_string()],
                )?;
            }
        }
        let id = project.id;
        project.verify_integrity()?;
        project.view_with_editor_outputs(false)?;
        drop(store);
        drop(project);
        files::publish(scratch.path(), &destination)?;
        scratch.release();
        Self::open_expected(&destination, Some(id))
    }

    pub(super) fn require_complete_archive(&self) -> Result<()> {
        let incomplete: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='documentation_missing')",
            [], |row| row.get(0))?;
        if incomplete
            && self.connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM documentation_missing)",
                [],
                |row| row.get::<_, bool>(0),
            )?
        {
            return Err(Error::Link(
                "DOCUMENTATION_ASSETS_MISSING",
                "Reconnect missing files before creating a full project archive",
            ));
        }
        Ok(())
    }

    pub(in crate::project) fn missing_assets(&self, space: &Space) -> Result<Vec<MissingAsset>> {
        let exists = self.connection.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='documentation_missing')",
            [], |row| row.get::<_, bool>(0))?;
        if !exists {
            return Ok(Vec::new());
        }
        let mut query = self.connection.prepare(
            "SELECT metadata FROM asset_versions JOIN documentation_missing USING(version_id)",
        )?;
        let values = query
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if values.is_empty() {
            return Ok(Vec::new());
        }
        let mut owners = index_assets(space)?;
        let mut missing = Vec::new();
        for value in values {
            let asset: AssetRef = serde_json::from_str(&value)?;
            if let Some(nodes) = owners.remove(&asset.version_id) {
                missing.push(MissingAsset {
                    version_id: asset.version_id,
                    name: asset.name,
                    nodes,
                });
            }
        }
        Ok(missing)
    }

    pub fn relink_documentation(
        &self,
        paths: &[PathBuf],
        folder: Option<PathBuf>,
    ) -> Result<usize> {
        let (space, _, _) = self.read_head()?;
        let missing = self.missing_assets(&space)?;
        if missing.is_empty() {
            return Ok(0);
        }
        let mut candidates = paths.to_vec();
        if let Some(folder) = folder {
            let mut pending = vec![(folder, 0)];
            while let Some((directory, depth)) = pending.pop() {
                if depth > 32 || !directory.symlink_metadata()?.is_dir() {
                    continue;
                }
                for entry in std::fs::read_dir(directory)? {
                    let entry = entry?;
                    let kind = entry.file_type()?;
                    if kind.is_dir() {
                        pending.push((entry.path(), depth + 1));
                    } else if kind.is_file() {
                        candidates.push(entry.path());
                    }
                    if candidates.len() + pending.len() > 250_000 {
                        return Err(Error::Invalid(
                            "Choose a smaller folder to reconnect assets",
                        ));
                    }
                }
            }
        }
        let store = AssetStore::open(&self.root, &self.connection, true)?;
        let mut restored = 0;
        for item in missing {
            let metadata: String = self.connection.query_row(
                ASSET_METADATA_QUERY,
                [item.version_id.to_string()],
                |row| row.get(0),
            )?;
            let asset: AssetRef = serde_json::from_str(&metadata)?;
            for path in &candidates {
                if try_file(&store, path, &asset)? {
                    self.connection.execute(
                        "DELETE FROM documentation_missing WHERE version_id=?1",
                        [item.version_id.to_string()],
                    )?;
                    restored += 1;
                    break;
                }
            }
        }
        Ok(restored)
    }
}
