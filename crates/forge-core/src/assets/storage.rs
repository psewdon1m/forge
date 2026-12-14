use super::*;
use std::{collections::VecDeque, time::Duration};

const IMPORT_REUSE_SCAN_BUDGET: Duration = Duration::from_millis(150);
const IMPORT_REUSE_BUDGET: Duration = Duration::from_millis(250);
const IMPORT_REUSE_TIMEOUT: &str = "IMPORT_REUSE_TIMEOUT";

#[derive(Default)]
pub(crate) struct AssetLocations(pub(super) HashMap<Uuid, String>);

impl AssetLocations {
    pub(crate) fn load(db: &Connection) -> Result<Self> {
        let mut query = db.prepare("SELECT version_id, relative_path FROM asset_locations")?;
        let mut rows = query.query([])?;
        let mut paths = HashMap::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let path: String = row.get(1)?;
            let id = Uuid::parse_str(&id).map_err(|_| Error::AssetIntegrity)?;
            if id.is_nil() || !valid_storage_path(&path) {
                return Err(Error::AssetIntegrity);
            }
            paths.insert(id, path);
        }
        Ok(Self(paths))
    }

    pub(crate) fn path(&self, asset: &AssetRef) -> String {
        self.0
            .get(&asset.version_id)
            .cloned()
            .unwrap_or_else(|| legacy_path(asset))
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

fn legacy_path(asset: &AssetRef) -> String {
    format!(
        "assets/{}",
        blob_name(asset.version_id, asset.format.suffix())
    )
}

pub(crate) fn skipped_working_component(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        ".forge"
            | ".archive"
            | ".git"
            | ".ssh"
            | ".aws"
            | ".gnupg"
            | ".cache"
            | "node_modules"
            | "__pycache__"
            | "id_rsa"
            | "id_ed25519"
            | ".env"
    ) || lower.starts_with(".env.")
        || lower.starts_with(".forge-backup-")
        || [".key", ".pem", ".pfx", ".p12"]
            .iter()
            .any(|suffix| lower.ends_with(suffix))
}

pub(crate) fn valid_storage_path(path: &str) -> bool {
    if path.len() > 8192
        || path.split('/').count() > 33
        || !path.split('/').all(|part| {
            !matches!(part, "." | "..")
                && !skipped_working_component(part)
                && crate::directory::component(part, false).is_ok()
        })
    {
        return false;
    }
    let Some((top, rest)) = path.split_once('/') else {
        return !path.eq_ignore_ascii_case("assets");
    };
    if !top.eq_ignore_ascii_case("assets") {
        return true;
    }
    if top != "assets" {
        return false;
    }
    let Some((id, suffix)) = rest
        .strip_prefix("asset-")
        .and_then(|rest| rest.split_once('.'))
    else {
        return false;
    };
    Uuid::parse_str(id).is_ok_and(|id| !id.is_nil()) && AssetFormat::is_storage_suffix(suffix)
}

pub(super) fn project_relative(root: &Path, source: &Path) -> Result<Option<String>> {
    let source = fs::canonicalize(source)?;
    let Ok(relative) = source.strip_prefix(root) else {
        return Ok(None);
    };
    let Some(parts) = relative
        .components()
        .map(|part| part.as_os_str().to_str())
        .collect::<Option<Vec<_>>>()
    else {
        return Err(Error::Invalid("The project filename must be valid UTF-8"));
    };
    let path = parts.join("/");
    if !valid_storage_path(&path) {
        return Err(Error::Invalid(
            "Choose a file in the working project folders",
        ));
    }
    Ok(Some(path))
}

fn is_reparse(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

impl AssetStore {
    pub(super) fn open_storage(&self, path: &str) -> Result<File> {
        if !valid_storage_path(path) {
            return Err(Error::AssetIntegrity);
        }
        let mut parts = path.rsplitn(2, '/');
        let name = parts.next().expect("filename");
        let mut dir = self.root.try_clone()?;
        if let Some(parents) = parts.next() {
            for part in parents.split('/') {
                if is_reparse(&dir.symlink_metadata(part)?) {
                    return Err(Error::AssetIntegrity);
                }
                dir = dir.open_dir_nofollow(part)?;
            }
        }
        let meta = dir.symlink_metadata(name)?;
        if !meta.is_file() || is_reparse(&meta) {
            return Err(Error::AssetIntegrity);
        }
        let mut options = OpenOptions::new();
        options.read(true).follow(FollowSymlinks::No);
        #[cfg(windows)]
        {
            use cap_std::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
            options.share_mode(FILE_SHARE_READ);
        }
        #[cfg(unix)]
        {
            use cap_std::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NONBLOCK);
        }
        let file = dir.open_with(name, &options)?;
        if !file.metadata()?.is_file() {
            return Err(Error::AssetIntegrity);
        }
        if !path.starts_with("assets/") {
            #[cfg(windows)]
            crate::directory::fingerprint_regular(&file)?;
            #[cfg(unix)]
            {
                use cap_std::fs::MetadataExt;
                if file.metadata()?.nlink() != 1 {
                    return Err(Error::AssetIntegrity);
                }
            }
        }
        Ok(file)
    }

    pub(super) fn start_import_reuse_search(&self) {
        // The same store handles the whole batch. Explicit cleanup can still compare the full tree.
        if self.import_reuse_deadline.get().is_none() {
            self.import_reuse_deadline
                .set(Some(Instant::now() + IMPORT_REUSE_BUDGET));
        }
    }

    fn index_working_files(
        &self,
        deadline: Option<Instant>,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<HashMap<u64, Vec<String>>> {
        let mut files = HashMap::<u64, Vec<String>>::new();
        let mut folders = VecDeque::from([(self.root.try_clone()?, String::new(), 0)]);
        'walk: while let Some((dir, prefix, depth)) = folders.pop_front() {
            checkpoint()?;
            if deadline.is_some_and(|end| Instant::now() >= end) {
                break;
            }
            for (index, entry) in dir.entries()?.enumerate() {
                if deadline.is_some_and(|end| Instant::now() >= end) {
                    break 'walk;
                }
                if index % 64 == 0 {
                    checkpoint()?;
                }
                let entry = entry?;
                let Ok(name) = entry.file_name().into_string() else {
                    continue;
                };
                if skipped_working_component(&name)
                    || prefix.is_empty() && name.eq_ignore_ascii_case("assets")
                    || crate::directory::component(&name, false).is_err()
                {
                    continue;
                }
                let path = if prefix.is_empty() {
                    name.clone()
                } else {
                    format!("{prefix}/{name}")
                };
                // On Windows the directory enumeration already supplied these attributes.
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                if is_reparse(&meta) {
                    continue;
                }
                if meta.is_dir() && depth < 32 {
                    if let Ok(child) = dir.open_dir_nofollow(&name) {
                        folders.push_back((child, path, depth + 1));
                    }
                } else if meta.is_file()
                    && (1..=MAX_SPACE_IMPORT_BYTES).contains(&meta.len())
                    && AssetFormat::from_path(Path::new(&name)).is_ok()
                {
                    files.entry(meta.len()).or_default().push(path);
                }
            }
        }
        for paths in files.values_mut() {
            paths.sort_unstable();
        }
        Ok(files)
    }

    pub(super) fn root_candidates(
        &self,
        bytes: u64,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Vec<String>> {
        if self.working_files.borrow().is_none() {
            let deadline = self
                .import_reuse_deadline
                .get()
                .map(|end| end - (IMPORT_REUSE_BUDGET - IMPORT_REUSE_SCAN_BUDGET));
            self.working_files
                .replace(Some(self.index_working_files(deadline, checkpoint)?));
        }
        Ok(self
            .working_files
            .borrow()
            .as_ref()
            .and_then(|files| files.get(&bytes))
            .cloned()
            .unwrap_or_default())
    }

    pub(super) fn verified_path(
        &self,
        path: &str,
        asset: &AssetRef,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Option<File>> {
        let Ok(mut file) = self.open_storage(path) else {
            return Ok(None);
        };
        if file.metadata()?.len() != asset.bytes {
            return Ok(None);
        }
        match Self::verify_blob(&mut file, asset, &mut io::sink(), checkpoint) {
            Ok(()) => Ok(Some(file)),
            Err(Error::AssetIntegrity) => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub(super) fn find_working_copy(
        &self,
        paths: &[String],
        asset: &AssetRef,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Option<String>> {
        let same_name = |path: &String| path.rsplit('/').next() == Some(asset.name.as_str());
        for path in paths
            .iter()
            .filter(|path| same_name(path))
            .chain(paths.iter().filter(|path| !same_name(path)))
        {
            let deadline = self.import_reuse_deadline.get();
            let mut check = || {
                checkpoint()?;
                if deadline.is_some_and(|end| Instant::now() >= end) {
                    return Err(Error::Link(
                        IMPORT_REUSE_TIMEOUT,
                        "Working copy search reached its time limit",
                    ));
                }
                Ok(())
            };
            match check().and_then(|()| self.verified_path(path, asset, &mut check)) {
                Ok(Some(_)) => return Ok(Some(path.clone())),
                Ok(None) => {}
                Err(Error::Link(IMPORT_REUSE_TIMEOUT, _)) => break,
                Err(error) => return Err(error),
            }
        }
        Ok(None)
    }

    pub(super) fn stage_reference(
        &self,
        db: &Connection,
        asset: AssetRef,
        path: String,
    ) -> Result<AssetRef> {
        if !valid_storage_path(&path) {
            return Err(Error::AssetIntegrity);
        }
        db.execute(
            "INSERT INTO asset_intents(version_id,suffix,bytes,sha256,relative_path) VALUES (?1,?2,?3,?4,?5)",
            params![asset.version_id.to_string(), asset.format.suffix(), asset.bytes as i64, asset.sha256, path],
        )?;
        self.locations.borrow_mut().0.insert(asset.version_id, path);
        Ok(asset)
    }

    pub(super) fn duplicate_storage(
        &self,
        db: &Connection,
        asset: &AssetRef,
    ) -> Result<Option<String>> {
        if crate::reference_monitor::is_asset(asset) {
            return Ok(None);
        }
        let mut query = db.prepare(
            "SELECT version_id, json_extract(metadata,'$.format'), NULL
             FROM asset_versions WHERE json_extract(metadata,'$.bytes')=?1 AND json_extract(metadata,'$.sha256')=?2
             UNION ALL SELECT version_id,suffix,relative_path FROM asset_intents WHERE bytes=?1 AND sha256=?2",
        )?;
        let mut rows = query.query(params![asset.bytes as i64, asset.sha256])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let suffix: String = row.get(1)?;
            let pending: Option<String> = row.get(2)?;
            let id = Uuid::parse_str(&id).map_err(|_| Error::AssetIntegrity)?;
            if id == asset.version_id {
                continue;
            }
            let path = pending
                .or_else(|| self.locations.borrow().0.get(&id).cloned())
                .unwrap_or_else(|| {
                    let suffix = if suffix == "opaque" {
                        AssetFormat::Opaque.suffix()
                    } else {
                        AssetFormat::from_path(Path::new(&format!("file.{suffix}")))
                            .map_or(suffix.as_str(), |format| format.suffix())
                    };
                    format!("assets/{}", blob_name(id, suffix))
                });
            if self.verified_path(&path, asset, &mut || Ok(()))?.is_some() {
                return Ok(Some(path));
            }
        }
        self.find_working_copy(
            &self.root_candidates(asset.bytes, &mut || Ok(()))?,
            asset,
            &mut || Ok(()),
        )
    }

    pub(crate) fn compact(&self, db: &Connection) -> Result<AssetCleanup> {
        self.recover(db)?;
        let assets = {
            let mut query = db.prepare("SELECT metadata FROM asset_versions ORDER BY rowid")?;
            let rows = query.query_map([], |row| row.get::<_, String>(0))?;
            rows.map(|row| Ok(serde_json::from_str::<AssetRef>(&row?)?))
                .collect::<Result<Vec<_>>>()?
        };
        let mut groups: HashMap<_, Vec<&AssetRef>> = HashMap::new();
        for asset in &assets {
            asset.validate()?;
            if crate::reference_monitor::is_asset(asset) {
                continue;
            }
            groups
                .entry((asset.bytes, asset.sha256.as_str()))
                .or_default()
                .push(asset);
        }
        let mut remove = Vec::new();
        let mut report = AssetCleanup::default();
        let tx = db.unchecked_transaction()?;
        for group in groups.values() {
            let sample = group[0];
            let candidates = self.root_candidates(sample.bytes, &mut || Ok(()))?;
            let mut canonical = self.find_working_copy(&candidates, sample, &mut || Ok(()))?;
            if canonical.is_none() && group.len() > 1 {
                for asset in group {
                    let path = self.locations.borrow().path(asset);
                    if self.verified_path(&path, asset, &mut || Ok(()))?.is_some() {
                        canonical = Some(path);
                        break;
                    }
                }
            }
            let Some(canonical) = canonical else {
                continue;
            };
            for asset in group {
                let legacy = legacy_path(asset);
                if legacy == canonical {
                    continue;
                }
                let current = self.locations.borrow().path(asset);
                let can_redirect = current.starts_with("assets/") && current != canonical;
                let redundant = self
                    .verified_path(&legacy, asset, &mut || Ok(()))?
                    .is_some();
                if can_redirect {
                    if !redundant
                        && self
                            .verified_path(&current, asset, &mut || Ok(()))?
                            .is_none()
                    {
                        // A verified equal copy can recover this registered version too.
                        report.recovered_versions += 1;
                    }
                    tx.execute(
                        "INSERT INTO asset_locations(version_id,relative_path) VALUES (?1,?2)
                         ON CONFLICT(version_id) DO UPDATE SET relative_path=excluded.relative_path",
                        params![asset.version_id.to_string(), canonical],
                    )?;
                    report.redirected_versions += 1;
                }
                if redundant {
                    let retained = if can_redirect {
                        canonical.clone()
                    } else {
                        current
                    };
                    if legacy != retained {
                        remove.push((asset, legacy, retained));
                    }
                }
            }
        }
        tx.commit()?;
        for (asset, legacy, retained) in remove {
            // Reopen the retained copy before unlinking any bytes. Windows keeps this handle read-locked.
            let Some(_retained) = self.verified_path(&retained, asset, &mut || Ok(()))? else {
                report.kept_files += 1;
                continue;
            };
            if self
                .verified_path(&legacy, asset, &mut || Ok(()))?
                .is_none()
            {
                report.kept_files += 1;
                continue;
            }
            let blob = blob_name(asset.version_id, asset.format.suffix());
            if self.blobs.remove_file(blob).is_err() {
                report.kept_files += 1;
                continue;
            }
            report.removed_files += 1;
            report.removed_bytes += asset.bytes;
            if !retained.starts_with("assets/") {
                report.working_file_copies += 1;
            }
        }
        Ok(report)
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetCleanup {
    removed_files: usize,
    removed_bytes: u64,
    working_file_copies: usize,
    redirected_versions: usize,
    recovered_versions: usize,
    kept_files: usize,
}
