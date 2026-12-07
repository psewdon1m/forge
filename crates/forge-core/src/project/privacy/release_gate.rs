use std::{
    collections::{BTreeMap, HashSet},
    io::{self, Read},
    path::Path,
};

use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{
    super::{LinkedCollection, Project, SourceFile, Space, linked_source},
    receipts::{
        self, MAX_RASTER_BYTES, MAX_RELEASE_BYTES, POLICY_DIGEST, POLICY_ID, Receipt, rejected,
    },
    source_snapshot::SourceSnapshot,
};
use crate::{AssetRef, Content, Error, Result, workflow};

const PUBLICATION: &str = "publication";
const MAX_RELEASE_FILES: usize = 256;

impl Project {
    pub fn publish_verified_export(
        &self,
        target: Uuid,
        revision: i64,
        destination: &Path,
        mut checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<usize> {
        let (space, current, _) = self.read_data_head()?;
        if current != revision {
            return Err(rejected(
                "The workflow changed. Run the current workflow to publish",
            ));
        }
        let saver = space.nodes.iter().find(|node| node.id == target
            && matches!(&node.content, Content::Portal { type_id, .. } if type_id == workflow::SAVER))
            .ok_or_else(|| rejected("Choose a Saver with Verified Export enabled"))?;
        let document = workflow::Document::from_content(&saver.content)?;
        let config = &document.config;
        if config["requireVerification"].as_bool() != Some(true)
            || config["policyId"].as_str() != Some(POLICY_ID)
            || config["policyDigest"].as_str() != Some(POLICY_DIGEST)
        {
            return Err(rejected("Choose the current verified publication policy"));
        }

        let assets = self.release_assets(&space, target)?;
        let mut batches: BTreeMap<(Uuid, Uuid), Vec<Receipt>> = BTreeMap::new();
        for asset in &assets {
            let receipt = receipts::for_asset(&self.connection, asset)?;
            batches
                .entry((receipt.target_id, receipt.batch_id))
                .or_default()
                .push(receipt);
        }
        self.check_approvals(&space, &batches, &mut checkpoint)?;

        let destination = destination.canonicalize()?;
        if let Ok(relative) = destination.strip_prefix(&self.canonical_root)
            && relative
                .iter()
                .next()
                .and_then(|name| name.to_str())
                .is_some_and(|name| {
                    [".forge", ".archive", "assets", ".history"]
                        .iter()
                        .any(|reserved| name.eq_ignore_ascii_case(reserved))
                })
        {
            return Err(rejected(
                "Choose a publication folder outside project internals",
            ));
        }
        let folder = Dir::open_ambient_dir(&destination, ambient_authority())?;
        let names: Vec<_> = assets
            .iter()
            .enumerate()
            .map(|(index, asset)| format!("file-{:04}.{}", index + 1, asset.format.suffix()))
            .collect();
        match folder.open_dir_nofollow(PUBLICATION) {
            Ok(previous) => {
                let identity = directory_identity(&previous)?;
                check_files(&previous, &assets, &names, &mut checkpoint)?;
                check_directory_identity(&folder, PUBLICATION, identity)?;
                return Ok(assets.len());
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(rejected("The publication path must be a regular folder")),
        }

        let temporary = format!(".publication-{}.part", Uuid::new_v4());
        folder.create_dir(&temporary).map_err(|_| {
            rejected("Could not create a staging folder for the verified publication")
        })?;
        let staged = folder.open_dir_nofollow(&temporary).map_err(|_| {
            let _ = folder.remove_dir(&temporary);
            rejected("Could not open the verified publication staging folder")
        })?;
        let identity = directory_identity(&staged)?;
        let prepared = (|| {
            let mut create = OpenOptions::new();
            create
                .write(true)
                .create_new(true)
                .follow(FollowSymlinks::No);
            for (asset, name) in assets.iter().zip(&names) {
                checkpoint()?;
                let mut output = staged
                    .open_with(name, &create)
                    .map_err(|_| rejected("Could not create the staged publication file"))?;
                let mut source = SourceFile::Managed(asset.clone());
                SourceSnapshot::copy(
                    self,
                    &mut source,
                    &mut output,
                    MAX_RASTER_BYTES,
                    &mut checkpoint,
                )
                .map_err(source_error)?;
                output
                    .sync_all()
                    .map_err(|_| rejected("Could not flush the staged publication file"))?;
            }
            check_files(&staged, &assets, &names, &mut checkpoint)?;
            drop(staged);
            let (current, head, _) = self.read_data_head()?;
            if head != revision || self.release_assets(&current, target)? != assets {
                return Err(rejected(
                    "The publication inputs changed during verification",
                ));
            }
            self.check_approvals(&current, &batches, &mut checkpoint)?;
            checkpoint()?;
            if !matches!(folder.symlink_metadata(PUBLICATION), Err(error) if error.kind() == io::ErrorKind::NotFound)
            {
                return Err(rejected("A publication already exists at this destination"));
            }
            check_directory_identity(&folder, &temporary, identity)?;
            folder
                .rename(&temporary, &folder, PUBLICATION)
                .map_err(|_| rejected("Could not commit the verified publication folder"))?;
            let confirmed = folder
                .open_dir_nofollow(PUBLICATION)
                .map_err(Error::from)
                .and_then(|published| {
                    if directory_identity(&published)? != identity {
                        return Err(rejected("The published folder changed during verification"));
                    }
                    check_files(&published, &assets, &names, &mut checkpoint)?;
                    check_directory_identity(&folder, PUBLICATION, identity)
                });
            if confirmed.is_err() {
                check_directory_identity(&folder, PUBLICATION, identity)
                    .and_then(|()| Ok(folder.rename(PUBLICATION, &folder, &temporary)?))
                    .map_err(|_| rejected("Verification failed after publication and the folder could not be withdrawn"))?;
            }
            confirmed
        })();
        if prepared.is_err() {
            remove_staging(&folder, &temporary, identity, &names);
        }
        prepared?;
        Ok(assets.len())
    }

    fn release_assets(&self, space: &Space, target: Uuid) -> Result<Vec<AssetRef>> {
        let mut assets = Vec::new();
        let mut unique = HashSet::new();
        let mut bytes = 0_u64;
        for link in space
            .links
            .iter()
            .filter(|link| link.target.node_id == target && link.target.port_id == "files")
        {
            let (node, link) = linked_source(space, target, link.id)?;
            let collection = LinkedCollection::from_link(self, space, node, link)?;
            if collection.unavailable_count() != 0
                || collection.len() == 0
                || collection.len() > MAX_RELEASE_FILES
            {
                return Err(rejected(
                    "Every linked collection must be complete and within the publication budget",
                ));
            }
            for file in collection.files(&self.connection, 0..collection.len())? {
                let SourceFile::Managed(asset) = file else {
                    return Err(rejected(
                        "Direct source files have no verification receipts",
                    ));
                };
                if unique.insert(asset.version_id) {
                    bytes = bytes.checked_add(asset.bytes).ok_or(Error::Limit)?;
                    assets.push(asset);
                }
                if bytes > MAX_RELEASE_BYTES || assets.len() > MAX_RELEASE_FILES {
                    return Err(rejected("The files exceed the verified publication budget"));
                }
            }
        }
        if assets.is_empty() {
            return Err(rejected("Connect a complete verified file collection"));
        }
        Ok(assets)
    }

    fn check_approvals(
        &self,
        space: &Space,
        batches: &BTreeMap<(Uuid, Uuid), Vec<Receipt>>,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<()> {
        let changed =
            || rejected("The approved source or output batch changed. Run the Cleaner again");
        let mut checked_bytes = 0_u64;
        for (&(producer, batch), receipts) in batches {
            let (approved_mode, approved) = self
                .complete_privacy_batch(producer, batch)
                .ok_or_else(changed)?;
            if approved.len() != receipts.len() {
                return Err(rejected(
                    "A verified publication must contain the complete approved batch",
                ));
            }
            let (inputs, unavailable, mode) =
                self.cleaner_input(space, producer).map_err(|_| changed())?;
            if mode != approved_mode || unavailable != 0 || inputs.len() != receipts.len() {
                return Err(changed());
            }
            let approved_versions: HashSet<_> =
                approved.iter().map(|asset| asset.version_id).collect();
            let bindings: BTreeMap<_, _> = receipts
                .iter()
                .map(|receipt| (receipt.source_version_id, receipt.source_digest.as_str()))
                .collect();
            for receipt in receipts {
                if !approved_versions.contains(&receipt.version_id()) {
                    return Err(changed());
                }
            }
            for mut source in inputs {
                let expected = bindings.get(&source.version_id()).ok_or_else(changed)?;
                // Until release approvals include a dependency graph, an upstream
                // privacy output cannot substitute for the original approved source.
                if self.is_verified_cleaner_version(source.version_id()) {
                    return Err(rejected(
                        "A chained privacy result requires approval of its full lineage",
                    ));
                }
                checked_bytes = checked_bytes
                    .checked_add(source.bytes())
                    .ok_or(Error::Limit)?;
                if checked_bytes > MAX_RELEASE_BYTES {
                    return Err(Error::Limit);
                }
                let actual = SourceSnapshot::copy(
                    self,
                    &mut source,
                    &mut io::sink(),
                    MAX_RASTER_BYTES,
                    &mut *checkpoint,
                )
                .map_err(source_error)?;
                if actual.sha256 != *expected {
                    return Err(changed());
                }
            }
        }
        Ok(())
    }
}

fn source_error(error: Error) -> Error {
    match error {
        Error::AnalysisCanceled | Error::ImportCanceled => error,
        _ => rejected("A bound file no longer matches its verification receipt"),
    }
}

fn check_files(
    folder: &Dir,
    assets: &[AssetRef],
    names: &[String],
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<()> {
    let failure = || rejected("The publication contains missing, unexpected or changed bytes");
    let mut found = HashSet::new();
    for entry in folder.entries()? {
        checkpoint()?;
        let entry = entry?;
        let name = entry.file_name().into_string().map_err(|_| failure())?;
        if !names.contains(&name) || !entry.file_type()?.is_file() || !found.insert(name) {
            return Err(failure());
        }
    }
    if found.len() != names.len() {
        return Err(failure());
    }
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    let mut buffer = vec![0; 128 * 1024];
    for (asset, name) in assets.iter().zip(names) {
        let mut file = folder.open_with(name, &options).map_err(|_| failure())?;
        let initial = file.metadata()?;
        if !initial.is_file() || initial.len() != asset.bytes || initial.nlink() != 1 {
            return Err(failure());
        }
        let mut read = file.by_ref().take(asset.bytes + 1);
        let mut hash = Sha256::new();
        loop {
            checkpoint()?;
            let count = read.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            hash.update(&buffer[..count]);
        }
        if read.limit() != 1 || format!("{:x}", hash.finalize()) != asset.sha256 {
            return Err(failure());
        }
        let current = folder
            .open_with(name, &options)
            .map_err(|_| failure())?
            .metadata()?;
        if !current.is_file()
            || current.len() != initial.len()
            || current.nlink() != 1
            || (current.dev(), current.ino()) != (initial.dev(), initial.ino())
            || current.modified()? != initial.modified()?
        {
            return Err(failure());
        }
    }
    Ok(())
}

fn directory_identity(dir: &Dir) -> Result<(u64, u64)> {
    let meta = dir.dir_metadata()?;
    Ok((meta.dev(), meta.ino()))
}

fn check_directory_identity(parent: &Dir, name: &str, expected: (u64, u64)) -> Result<()> {
    let child = parent.open_dir_nofollow(name)?;
    if directory_identity(&child)? != expected {
        return Err(rejected(
            "The publication folder changed during verification",
        ));
    }
    Ok(())
}

fn remove_staging(parent: &Dir, temporary: &str, identity: (u64, u64), names: &[String]) {
    if let Ok(staged) = parent.open_dir_nofollow(temporary)
        && directory_identity(&staged).is_ok_and(|actual| actual == identity)
    {
        for name in names {
            let _ = staged.remove_file(name);
        }
        drop(staged);
        let _ = parent.remove_dir(temporary);
    }
}
