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
    super::{
        LinkedCollection, Project, SourceFile, Space, linked_source,
        metadata_cleaner::CleanerOptions,
    },
    receipts::{
        self, MAX_RASTER_BYTES, MAX_RELEASE_BYTES, POLICY_DIGEST, POLICY_ID, Receipt, rejected,
    },
    source_snapshot::SourceSnapshot,
};
use crate::{AssetFormat, AssetRef, Content, Error, Result, workflow};

const PUBLICATION: &str = "publication";
const MAX_RELEASE_FILES: usize = 256;
const MIXED_POLICY_ID: &str = "privacy.verified-artifacts.v1";
// SHA-256 of the publication policy ID followed by its two producer policy IDs, one per line.
const MIXED_POLICY_DIGEST: &str =
    "2a263b442f5d77f0541e755c6308774a54d764c650ec5b3dad8a65a479f841a9";
const MEDIA_POLICY_ID: &str = "privacy.verified-media.v1";
const MEDIA_POLICY_DIGEST: &str =
    "fe7c009b5cf59fcf24d10f8393f4e770c3b20351f25ed3e468204d471c78025c";
const ARCHIVE_POLICY_ID: &str = "privacy.verified-archives.v1";
const ARCHIVE_POLICY_DIGEST: &str =
    "a228dd16adbe58bf1a258c0df2f7b2baab485056b0c228fc3277ca0ecde8d8fd";
const ANIMATION_POLICY_ID: &str = "privacy.verified-animations.v1";
const ANIMATION_POLICY_DIGEST: &str =
    "7af0c1d687488798f2d4cbb118dec207ae2b9fbc94da12b6a656cefe18070a40";

#[derive(Default)]
struct ApprovalWalk {
    checked_bytes: u64,
    visiting: HashSet<(Uuid, Uuid)>,
    verified: HashSet<(Uuid, Uuid)>,
}

#[derive(Clone, Copy)]
enum Producer {
    Cleaner(CleanerOptions),
    Redaction,
    Semantic,
}

impl Project {
    pub(in crate::project) fn current_verified_pdf_proof(
        &self,
        file: &SourceFile,
    ) -> Result<Option<receipts::VerifiedArtifact>> {
        let SourceFile::Managed(asset) = file else {
            return Ok(None);
        };
        if asset.format != AssetFormat::Pdf || !self.is_verified_privacy_version(asset.version_id) {
            return Ok(None);
        }
        let receipt = receipts::for_asset(&self.connection, asset)?;
        let (_, outputs) = self.approved_outputs((receipt.target_id, receipt.batch_id))?;
        if !outputs.iter().any(|output| output == asset) {
            return Err(approval_changed());
        }
        Ok(receipt.pdf_proof())
    }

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
        let policy = (config["policyId"].as_str(), config["policyDigest"].as_str());
        let allow_animation = policy == (Some(ANIMATION_POLICY_ID), Some(ANIMATION_POLICY_DIGEST));
        let allow_archive =
            allow_animation || policy == (Some(ARCHIVE_POLICY_ID), Some(ARCHIVE_POLICY_DIGEST));
        let allow_media =
            allow_archive || policy == (Some(MEDIA_POLICY_ID), Some(MEDIA_POLICY_DIGEST));
        let allow_scene =
            allow_media || policy == (Some(MIXED_POLICY_ID), Some(MIXED_POLICY_DIGEST));
        if config["requireVerification"].as_bool() != Some(true)
            || !allow_scene && policy != (Some(POLICY_ID), Some(POLICY_DIGEST))
        {
            return Err(rejected("Choose the current verified publication policy"));
        }

        let assets = self.release_assets(&space, target)?;
        if !allow_archive && assets.iter().any(|asset| asset.format == AssetFormat::Zip) {
            return Err(rejected(
                "Choose the verified publication policy that allows ZIP archives",
            ));
        }
        if !allow_media
            && assets
                .iter()
                .any(|asset| matches!(asset.format, AssetFormat::Wav | AssetFormat::Mkv))
        {
            return Err(rejected(
                "Choose the verified publication policy that allows audio and video",
            ));
        }
        if !allow_scene && assets.iter().any(|asset| asset.format == AssetFormat::Glb) {
            return Err(rejected(
                "Choose the verified publication policy that allows 3D scenes",
            ));
        }
        let mut batches: BTreeMap<(Uuid, Uuid), Vec<Receipt>> = BTreeMap::new();
        let mut names = Vec::with_capacity(assets.len());
        for (index, asset) in assets.iter().enumerate() {
            let receipt = receipts::for_asset(&self.connection, asset)?;
            if receipt.animated_png() && !allow_animation {
                return Err(rejected(
                    "Choose the verified publication policy that allows animated PNG",
                ));
            }
            let suffix = if receipt.animated_png() {
                "apng"
            } else {
                asset.format.suffix()
            };
            names.push(format!("file-{:04}.{suffix}", index + 1));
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
        let mut walk = ApprovalWalk::default();
        for (&key, receipts) in batches {
            self.check_approved_batch(space, key, receipts, &mut walk, checkpoint)?;
        }
        Ok(())
    }

    fn approved_outputs(
        &self,
        (producer, batch): (Uuid, Uuid),
    ) -> Result<(Producer, Vec<AssetRef>)> {
        let (mode, outputs) = self
            .redaction_batch(producer, batch)
            .map(|outputs| (Producer::Redaction, outputs))
            .or_else(|| {
                self.semantic_batch(producer, batch)
                    .map(|outputs| (Producer::Semantic, outputs))
            })
            .or_else(|| {
                self.complete_cleaner_batch(producer, batch)
                    .map(|(mode, outputs)| (Producer::Cleaner(mode), outputs))
            })
            .ok_or_else(approval_changed)?;
        if outputs.len() > MAX_RELEASE_FILES {
            return Err(Error::Limit);
        }
        Ok((mode, outputs))
    }

    fn check_approved_batch(
        &self,
        space: &Space,
        key: (Uuid, Uuid),
        receipts: &[Receipt],
        walk: &mut ApprovalWalk,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<()> {
        let (producer, _) = key;
        let (kind, outputs) = self.approved_outputs(key)?;
        if outputs.len() != receipts.len() {
            return Err(rejected(
                "A verified publication must contain the complete approved batch",
            ));
        }
        let versions: HashSet<_> = outputs.iter().map(|asset| asset.version_id).collect();
        if receipts.iter().any(|receipt| {
            (receipt.target_id, receipt.batch_id) != key
                || !versions.contains(&receipt.version_id())
        }) {
            return Err(approval_changed());
        }
        if walk.verified.contains(&key) {
            return Ok(());
        }
        if walk.visiting.len() >= 32 || !walk.visiting.insert(key) {
            return Err(rejected(
                "The verification lineage is cyclic or exceeds its depth limit",
            ));
        }
        let sources = self.bound_release_sources(space, producer, kind, receipts)?;
        for (mut source, expected_digest) in sources {
            walk.checked_bytes = walk
                .checked_bytes
                .checked_add(source.bytes())
                .ok_or(Error::Limit)?;
            if walk.checked_bytes > MAX_RELEASE_BYTES {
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
            if actual.sha256 != expected_digest {
                return Err(approval_changed());
            }
            if let SourceFile::Managed(asset) = source
                && self.is_verified_privacy_version(asset.version_id)
            {
                let receipt = receipts::for_asset(&self.connection, &asset)?;
                let parent = (receipt.target_id, receipt.batch_id);
                if !walk.verified.contains(&parent) {
                    let upstream = self
                        .approved_outputs(parent)?
                        .1
                        .iter()
                        .map(|asset| receipts::for_asset(&self.connection, asset))
                        .collect::<Result<Vec<_>>>()?;
                    self.check_approved_batch(space, parent, &upstream, walk, checkpoint)?;
                }
            }
        }
        walk.visiting.remove(&key);
        walk.verified.insert(key);
        Ok(())
    }

    fn bound_release_sources<'a>(
        &self,
        space: &Space,
        producer: Uuid,
        kind: Producer,
        receipts: &'a [Receipt],
    ) -> Result<Vec<(SourceFile, &'a str)>> {
        let (inputs, unavailable) = match kind {
            Producer::Semantic => {
                let [receipt] = receipts else {
                    return Err(approval_changed());
                };
                if receipt.semantic_sources.first().is_none_or(|source| {
                    source.version_id != receipt.source_version_id
                        || source.sha256 != receipt.source_digest
                }) {
                    return Err(approval_changed());
                }
                let sources = self
                    .semantic_release_inputs(
                        space,
                        producer,
                        receipt.plan_digest.as_deref(),
                        &receipt.semantic_sources,
                    )
                    .map_err(|_| approval_changed())?;
                return Ok(sources
                    .into_iter()
                    .zip(&receipt.semantic_sources)
                    .map(|(file, source)| (file, source.sha256.as_str()))
                    .collect());
            }
            Producer::Cleaner(approved_options) => {
                let (inputs, unavailable, current_options) = self
                    .cleaner_input(space, producer)
                    .map_err(|_| approval_changed())?;
                if approved_options != current_options {
                    return Err(approval_changed());
                }
                (inputs, unavailable)
            }
            Producer::Redaction => self
                .redaction_input(space, producer)
                .map_err(|_| approval_changed())?,
        };
        let bindings: BTreeMap<_, _> = receipts
            .iter()
            .map(|receipt| (receipt.source_version_id, receipt))
            .collect();
        if unavailable != 0 || inputs.len() != receipts.len() || bindings.len() != inputs.len() {
            return Err(approval_changed());
        }
        inputs
            .into_iter()
            .map(|source| {
                let expected = bindings
                    .get(&source.version_id())
                    .ok_or_else(approval_changed)?;
                let active_plan = if matches!(kind, Producer::Redaction) {
                    let draft = self
                        .redaction_draft_digest(space, producer, source.version_id())
                        .map_err(|_| approval_changed())?;
                    if expected.plan_digest.as_ref() == Some(&draft) {
                        Some(draft)
                    } else {
                        Some(
                            self.redaction_approval_digest(space, producer, &source)
                                .map_err(|_| approval_changed())?
                                .ok_or_else(approval_changed)?,
                        )
                    }
                } else {
                    None
                };
                if active_plan != expected.plan_digest || !expected.semantic_sources.is_empty() {
                    return Err(approval_changed());
                }
                Ok((source, expected.source_digest.as_str()))
            })
            .collect()
    }
}

fn approval_changed() -> Error {
    rejected(
        "An approved source, plan or output batch changed. Review the inputs and run the privacy workflow again",
    )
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
