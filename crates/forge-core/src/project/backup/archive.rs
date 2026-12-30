use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::OpenOptions as SafeOptions;

use super::*;

const ARCHIVE_DIR: &str = ".archive";
const MAX_ARCHIVE_ENTRIES: usize = 250_000;
const RUNTIME_METADATA: [&str; 4] = [
    "writer.lock",
    "workspace.sqlite-journal",
    "workspace.sqlite-wal",
    "workspace.sqlite-shm",
];

impl Project {
    pub fn archive_project(&self, base_revision: i64) -> Result<String> {
        let (space, revision, _) = self.read_head()?;
        if revision != base_revision {
            return Err(Error::StaleRevision { current: revision });
        }
        self.require_complete_archive()?;
        let stamp: String = self.connection.query_row(
            "SELECT strftime('%d-%m-%Y_%H-%M', 'now', 'localtime')",
            [],
            |row| row.get(0),
        )?;
        let name = archive_name(&space.title, &stamp);
        let directory = self.canonical_root.join(ARCHIVE_DIR);
        match self.root.create_dir(ARCHIVE_DIR) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error.into()),
        }
        check_directory(&directory)?;
        // Keep the output directory open while staging and publishing the ZIP.
        let _directory = self.root.open_dir_nofollow(ARCHIVE_DIR)?;
        let destination = directory.join(&name);
        if destination.symlink_metadata().is_ok() {
            return Err(name_in_use());
        }

        let scratch = files::Scratch::create(&directory)?;
        let database = scratch.path().join("workspace.sqlite");
        let snapshot_path = database.to_str().ok_or(Error::Invalid(
            "The archive path cannot be represented as UTF-8",
        ))?;
        self.connection
            .execute("VACUUM main INTO ?1", [snapshot_path])?;

        let draft = scratch.path().join("project.zip");
        let mut zip = ZipWriter::new(
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&draft)?,
        );
        write_tree(&mut zip, &self.root, "", &database, &self.canonical_root)?;
        zip_result(zip.finish())?.sync_all()?;

        files::publish(&draft, &destination).map_err(|error| match error {
            Error::ExportExists => name_in_use(),
            other => other,
        })?;
        Ok(format!("{ARCHIVE_DIR}/{name}"))
    }

    pub fn restore_archive(archive: &Path, destination: &Path) -> Result<Self> {
        let destination = files::absolute_destination(destination)?;
        if destination.symlink_metadata().is_ok() {
            return Err(Error::ExportExists);
        }
        let parent = destination.parent().expect("checked destination");
        if parent.ancestors().any(|folder| {
            folder
                .join(".forge/project.json")
                .symlink_metadata()
                .is_ok()
        }) {
            return Err(boundary(
                "Choose a parent outside an existing Forge project",
            ));
        }

        let mut file = files::open_archive(archive)?;
        let archive_bytes = file.metadata()?.len();
        let count = validate_directory_trailer(&mut file, archive_bytes, 2..=MAX_ARCHIVE_ENTRIES)?;
        file.rewind()?;
        let mut zip = zip_result(ZipArchive::new(file))?;
        if zip.offset() != 0
            || zip.len() != count
            || zip.has_duplicate_names()
            || zip_result(zip.has_overlapping_entries())?
        {
            return Err(invalid_archive(
                "Archive contains duplicate or overlapping ZIP entries",
            ));
        }
        let (mut folders, space) = inspect_tree(&mut zip)?;
        files::ensure_space(parent, space)?;
        let scratch = files::Scratch::create(parent)?;
        {
            let root = Dir::open_ambient_dir(scratch.path(), ambient_authority())?;
            folders.sort_unstable_by_key(|folder| folder.len());
            for folder in folders {
                root.create_dir(folder)?;
            }
            extract_files(&mut zip, &root)?;
        }
        drop(zip);

        let mut project = Self::open(scratch.path())?;
        project.verify_integrity()?;
        verify_assets(&project)?;
        let id = reidentify(&mut project)?;
        project.id = id;
        project.view()?;
        // Release SQLite and the writer lock before publishing the directory on Windows.
        drop(project);
        files::publish(scratch.path(), &destination)?;
        scratch.release();
        Self::open_expected(&destination, Some(id))
    }
}

fn inspect_tree(zip: &mut ZipArchive<File>) -> Result<(Vec<String>, u64)> {
    let mut names = HashSet::new();
    let mut entries = BTreeMap::new();
    let mut unpacked = 0u64;
    for index in 0..zip.len() {
        let entry = zip_result(zip.by_index(index))?;
        let path = std::str::from_utf8(entry.name_raw())
            .map_err(|_| invalid_archive("Archive member name is not UTF-8"))?;
        let folder = entry.is_dir();
        let name = if folder {
            path.strip_suffix('/').unwrap_or(path)
        } else {
            path
        };
        let mut parts = name.split('/');
        let top = parts.next().expect("root component");
        let is_runtime_metadata = top.eq_ignore_ascii_case(".forge")
            && parts.next().is_some_and(|part| {
                RUNTIME_METADATA
                    .iter()
                    .any(|excluded| part.eq_ignore_ascii_case(excluded))
            });
        let kind = entry.unix_mode().unwrap_or(0) & 0o170000;
        if zip_result(entry.name())? != path
            || top.eq_ignore_ascii_case(ARCHIVE_DIR)
            || is_runtime_metadata
            || !name
                .split('/')
                .all(|part| files::valid_component(part, 255))
            || !names.insert(name.to_uppercase())
            || entry.encrypted()
            || (kind != 0 && kind != if folder { 0o040000 } else { 0o100000 })
            || !matches!(
                entry.compression(),
                CompressionMethod::Stored | CompressionMethod::Deflated
            )
            || (folder && entry.size() != 0)
        {
            return Err(invalid_archive(
                "ZIP contains an unsafe path or unsupported entry",
            ));
        }
        unpacked = unpacked
            .checked_add(entry.size())
            .ok_or_else(|| archive_limit("Archive is too large to restore"))?;
        entries.insert(name.to_owned(), (folder, entry.size()));
    }
    let manifest = entries.get(".forge/project.json");
    let database = entries.get(".forge/workspace.sqlite");
    if !matches!(manifest, Some((false, 1..=4096))) || !matches!(database, Some((false, 1..))) {
        return Err(invalid_archive(
            "Choose a ZIP created with File → Archive in Forge",
        ));
    }
    if entries.keys().any(|name| {
        name.rsplit_once('/')
            .is_some_and(|(parent, _)| !matches!(entries.get(parent), Some((true, _))))
    }) {
        return Err(invalid_archive(
            "Archive paths lack a matching parent folder",
        ));
    }
    // Allow room for SQLite's rollback journal while assigning the restored identity.
    let space = unpacked.saturating_add(database.expect("validated database").1);
    let folders = entries
        .into_iter()
        .filter_map(|(name, (folder, _))| folder.then_some(name))
        .collect();
    Ok((folders, space))
}

fn extract_files(zip: &mut ZipArchive<File>, root: &Dir) -> Result<()> {
    let mut options = SafeOptions::new();
    options
        .write(true)
        .create_new(true)
        .follow(FollowSymlinks::No);
    for index in 0..zip.len() {
        let mut entry = zip_result(zip.by_index(index))?;
        if entry.is_dir() {
            continue;
        }
        let expected = entry.size();
        let mut target = root.open_with(zip_result(entry.name())?.as_ref(), &options)?;
        if io::copy(
            &mut (&mut entry).take(expected.saturating_add(1)),
            &mut target,
        )
        .map_err(|error| {
            if error.kind() == io::ErrorKind::InvalidData {
                invalid_archive("Archive entry failed its ZIP integrity check")
            } else {
                error.into()
            }
        })? != expected
        {
            return Err(invalid_archive(
                "An archive file differs from its declared size",
            ));
        }
        target.sync_all()?;
    }
    Ok(())
}

fn verify_assets(project: &Project) -> Result<()> {
    let assets = super::records::assets(&project.connection)?;
    if assets.is_empty() {
        return Ok(());
    }
    let locations = crate::assets::AssetLocations::load(&project.connection)?;
    let store = AssetStore::open(&project.root, &project.connection, false)?;
    for (path, versions) in super::registered_versions(&assets, &locations) {
        let mut verified = false;
        let managed = path.starts_with("assets/");
        for asset in versions {
            match store.copy_verified_with_checkpoint(asset, &mut io::sink(), || Ok(())) {
                Ok(()) => {
                    verified = true;
                    if !managed {
                        break;
                    }
                }
                Err(Error::AssetIntegrity) if !managed => {}
                Err(error) => return Err(error),
            }
        }
        if !verified {
            return Err(Error::AssetIntegrity);
        }
    }
    Ok(())
}

fn reidentify(project: &mut Project) -> Result<Uuid> {
    let (_, head, _) = project.read_head()?;
    let source = project.id;
    let id = Uuid::new_v4();
    let tx = project.connection.transaction()?;
    let (last, count): (i64, i64) =
        tx.query_row("SELECT max(revision), count(*) FROM revisions", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
    if last != head || head.checked_add(1) != Some(count) {
        return Err(invalid_archive("The project history is incomplete"));
    }
    for revision in 0..=head {
        let mut space = read_snapshot(&tx, source, revision)?;
        validate_asset_refs(&tx, &space)?;
        space.project_id = id;
        let bytes = encode(&space)?;
        tx.execute(
            "UPDATE revisions SET snapshot=?1, digest=?2 WHERE revision=?3",
            params![&bytes, digest(&bytes), revision],
        )?;
    }
    tx.commit()?;
    let manifest = Manifest {
        format: "forge-project".into(),
        project_id: id,
        schema_version: SCHEMA,
        source_project_id: Some(source),
    };
    let mut file = File::create(project.canonical_root.join(".forge/project.json"))?;
    serde_json::to_writer_pretty(&mut file, &manifest)?;
    file.write_all(b"\n")?;
    file.sync_all()?;
    Ok(id)
}

fn name_in_use() -> Error {
    Error::Link(
        "ARCHIVE_EXISTS",
        "An archive already exists for this minute. Try again next minute.",
    )
}

fn archive_name(title: &str, stamp: &str) -> String {
    let suffix = format!("_{stamp}.zip");
    let mut name = String::new();
    let mut utf16 = 0;
    for ch in title.trim().chars() {
        let ch = if ch.is_control() || "\\/:*?\"<>|".contains(ch) {
            '_'
        } else {
            ch
        };
        utf16 += ch.len_utf16();
        // Leave room for the timestamp and an optional prefix for reserved names.
        if utf16 + suffix.len() >= 240 || name.len() + ch.len_utf8() + suffix.len() >= 255 {
            break;
        }
        name.push(ch);
    }
    name.push_str(&suffix);
    if directory::component(&name, false).is_err() {
        name.insert(0, '_');
    }
    name
}

fn write_tree(
    zip: &mut ZipWriter<File>,
    dir: &Dir,
    prefix: &str,
    database: &Path,
    root: &Path,
) -> Result<()> {
    for entry in dir.entries()? {
        let name = entry?
            .file_name()
            .into_string()
            .map_err(|_| Error::Invalid("A project filename cannot be represented as UTF-8"))?;
        if prefix.is_empty() && name.eq_ignore_ascii_case(ARCHIVE_DIR) {
            continue;
        }
        if name.contains(['\\', '/', ':']) || name.chars().any(char::is_control) {
            return Err(Error::Invalid(
                "A project filename cannot be written safely to ZIP",
            ));
        }
        let in_metadata = prefix.eq_ignore_ascii_case(".forge/");
        if in_metadata
            && RUNTIME_METADATA
                .iter()
                .any(|excluded| name.eq_ignore_ascii_case(excluded))
        {
            continue;
        }
        if in_metadata && name.eq_ignore_ascii_case("workspace.sqlite") {
            let mut snapshot = File::open(database)?;
            start_file(zip, ".forge/workspace.sqlite", snapshot.metadata()?.len())?;
            io::copy(&mut snapshot, zip)?;
            continue;
        }
        let metadata = dir.symlink_metadata(&name)?;
        #[cfg(windows)]
        {
            use cap_std::fs::MetadataExt;
            if metadata.file_attributes() & 0x400 != 0 {
                return Err(linked_entry());
            }
        }
        let path = format!("{prefix}{name}");
        if metadata.is_dir() {
            let child = dir.open_dir_nofollow(&name)?;
            let path = format!("{path}/");
            zip_result(zip.add_directory(&path, SimpleFileOptions::default()))?;
            write_tree(zip, &child, &path, database, root)?;
        } else if metadata.is_file() {
            if path == ".forge/research/registry.sqlite" {
                // The desktop owns a live SQLite connection. Copy a consistent snapshot
                // instead of asking Windows for exclusive read access to its database.
                let registry = Connection::open_with_flags(
                    root.join(&path),
                    OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
                )?;
                let snapshot = database.with_file_name("registry.sqlite");
                let destination = snapshot.to_str().ok_or(Error::Invalid(
                    "The archive path cannot be represented as UTF-8",
                ))?;
                registry.execute("VACUUM main INTO ?1", [destination])?;
                let mut file = File::open(snapshot)?;
                start_file(zip, &path, file.metadata()?.len())?;
                io::copy(&mut file, zip)?;
                continue;
            }
            // A ZIP member contains bytes at this path, independent of any hard-link aliases.
            let mut file = files::open_nofollow(dir, &name)?;
            let fingerprint = files::fingerprint_archive_member(&file)?;
            start_file(zip, &path, fingerprint.0)?;
            if io::copy(&mut (&mut file).take(fingerprint.0.saturating_add(1)), zip)?
                != fingerprint.0
                || files::fingerprint_archive_member(&file)? != fingerprint
            {
                return Err(workspace_changed());
            }
        } else {
            return Err(linked_entry());
        }
    }
    Ok(())
}

fn start_file(zip: &mut ZipWriter<File>, name: &str, bytes: u64) -> Result<()> {
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .large_file(bytes >= 2 * 1024 * 1024 * 1024);
    zip_result(zip.start_file(name, options))
}

fn linked_entry() -> Error {
    Error::Invalid("Project Archive cannot include a filesystem link or special entry")
}
