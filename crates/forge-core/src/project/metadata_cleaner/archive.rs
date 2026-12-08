use std::{
    collections::{BTreeMap, BTreeSet},
    io::Write,
    path::Path,
};

use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ArtifactPlan, CleanerMode, CleanerOptions, PreparedCleanerRaster, documents, leaf_limit,
    output_asset, rebuild_leaf, scene, stage_sequence, verified_raster_sequence_profile,
    verify_artifact,
};
use crate::{
    AssetFormat, Error, Result,
    assets::publish_export,
    project::{
        digest,
        privacy::{archive as zip, capability_registry::verified_document_profile, svg},
    },
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreparedCleanerArchive {
    sha256: String,
    members: BTreeMap<String, PreparedCleanerRaster>,
}

pub(super) fn opt_in() -> Error {
    Error::Link(
        "CLEAN_ZIP_CONSENT_REQUIRED",
        "Enable rebuilding ZIP contents to rename and convert the archive members",
    )
}

fn stage_member(
    format: AssetFormat,
    bytes: &[u8],
    destination: &Path,
    remaining: &mut u64,
) -> Result<Option<Value>> {
    if bytes.len() as u64 > leaf_limit(format).unwrap_or_default() {
        return Ok(None);
    }
    let sha256 = digest(bytes);
    let (staged, mut snapshot) = match format {
        AssetFormat::Pdf => (None, json!({ "format": format, "sha256": sha256 })),
        AssetFormat::Svg | AssetFormat::Svgz => {
            let svg = svg::prepare(format, bytes)?;
            (
                Some(svg.bytes),
                json!({ "format": format, "sha256": sha256, "svgViewport": svg.viewport }),
            )
        }
        _ if format == AssetFormat::Png || verified_raster_sequence_profile(format) => {
            let Some(packet) = stage_sequence(format, bytes)? else {
                return Ok(None);
            };
            (
                Some(packet),
                json!({ "format": format, "sha256": sha256, "rasterSequence": true }),
            )
        }
        _ if verified_document_profile(format) => {
            let document = documents::prepare(format, bytes)?;
            let staged = document.staged_bytes(bytes);
            *remaining = remaining
                .checked_sub(staged.len() as u64)
                .ok_or(Error::Limit)?;
            return Ok(Some(document.stage(format, bytes, &sha256, destination)?));
        }
        _ => return Ok(None),
    };
    let input = staged.as_deref().unwrap_or(bytes);
    *remaining = remaining
        .checked_sub(input.len() as u64)
        .ok_or(Error::Limit)?;
    publish_export(destination, |output| Ok(output.write_all(input)?))?;
    if staged.is_some() {
        snapshot["stagedSha256"] = digest(input).into();
    }
    Ok(Some(snapshot))
}

pub(super) fn stage(source: &[u8], sha256: &str, destination: &Path) -> Result<Value> {
    if !destination.is_absolute() || !destination.is_dir() {
        return Err(Error::Invalid(
            "Choose an existing archive staging directory",
        ));
    }
    let source = zip::read_source(source, &mut || Ok(()))?;
    let mut files = Vec::new();
    let mut remaining = zip::MAX_OUTPUT;
    fn visit(
        tree: &zip::SourceArchive,
        destination: &Path,
        files: &mut Vec<Value>,
        remaining: &mut u64,
    ) -> Result<()> {
        for member in &tree.members {
            match member {
                zip::Member::File {
                    id, format, bytes, ..
                } => {
                    let source = destination.join(format!("{id}.snapshot"));
                    match stage_member(*format, bytes, &source, remaining) {
                        Ok(Some(mut staged)) => {
                            staged["id"] = (*id).into();
                            files.push(staged);
                        }
                        Ok(None) | Err(Error::Invalid(_) | Error::Limit | Error::Link(_, _)) => {}
                        Err(error) => return Err(error),
                    }
                }
                zip::Member::Archive(nested) => visit(nested, destination, files, remaining)?,
                zip::Member::Blocked(_) | zip::Member::MaterialLibrary { .. } => {}
            }
        }
        Ok(())
    }
    visit(&source, destination, &mut files, &mut remaining)?;
    Ok(json!({ "sha256": sha256, "files": files }))
}

pub(super) struct ArchiveResult {
    pub child: Option<zip::VerifiedChild>,
    pub skipped: BTreeMap<String, u32>,
    pub folded_obj_resources: usize,
}

struct Rebuild<'a, F> {
    mode: CleanerMode,
    prepared: Option<&'a PreparedCleanerArchive>,
    remaining: u64,
    texture_budget: u64,
    folded_obj_resources: usize,
    skipped: BTreeMap<String, u32>,
    observe: F,
}

impl<F: FnMut() -> Result<()>> Rebuild<'_, F> {
    fn skip(&mut self, reason: &'static str, error: Error) -> Result<()> {
        if self.mode == CleanerMode::Uncompromising
            || matches!(
                error,
                Error::AnalysisCanceled | Error::ImportCanceled | Error::AssetIntegrity
            )
        {
            return Err(error);
        }
        *self.skipped.entry(reason.into()).or_default() += 1;
        Ok(())
    }

    fn leaf(&mut self, id: u32, format: AssetFormat, bytes: Vec<u8>) -> Result<zip::VerifiedChild> {
        let prepared = self
            .prepared
            .and_then(|prepared| prepared.members.get(&id.to_string()));
        let (format, bytes, plan) = rebuild_leaf(
            format,
            &bytes,
            &digest(&bytes),
            prepared,
            CleanerOptions {
                mode: self.mode,
                zip_enabled: false,
                animation_enabled: false,
            },
            &mut self.observe,
        )?;
        self.checked_child(format, bytes, plan)
    }

    fn checked_child(
        &mut self,
        format: AssetFormat,
        bytes: Vec<u8>,
        plan: ArtifactPlan,
    ) -> Result<zip::VerifiedChild> {
        self.remaining = self
            .remaining
            .checked_sub(bytes.len() as u64)
            .ok_or(Error::Limit)?;
        let asset = output_asset(0, format, &bytes);
        verify_artifact(&asset, &bytes, plan, &mut self.observe)?;
        Ok(zip::VerifiedChild {
            format,
            bytes,
            members: None,
        })
    }

    fn tree(&mut self, source: zip::SourceArchive) -> Result<Option<zip::VerifiedChild>> {
        let resources = source
            .members
            .iter()
            .filter_map(|item| match item {
                zip::Member::File {
                    id, path, bytes, ..
                }
                | zip::Member::MaterialLibrary { id, path, bytes } => {
                    Some((path.as_str(), (*id, bytes.as_slice())))
                }
                _ => None,
            })
            .collect::<BTreeMap<_, _>>();
        let lookup = |path: &str| resources.get(path).copied();
        let mut consumed = BTreeSet::new();
        let mut models = BTreeMap::new();
        for member in &source.members {
            let zip::Member::File {
                id,
                format: AssetFormat::Obj,
                path,
                bytes,
            } = member
            else {
                continue;
            };
            (self.observe)()?;
            let rebuilt = scene::rebuild_packaged_obj(
                bytes,
                path,
                &lookup,
                &mut self.texture_budget,
                &mut self.observe,
            )
            .and_then(|(bytes, plan, used)| {
                let child = self.checked_child(AssetFormat::Glb, bytes, ArtifactPlan::Glb(plan))?;
                consumed.extend(used);
                Ok(child)
            });
            if matches!(
                rebuilt,
                Err(Error::AnalysisCanceled | Error::ImportCanceled | Error::AssetIntegrity)
            ) {
                return rebuilt.map(Some);
            }
            models.insert(*id, rebuilt);
        }
        self.folded_obj_resources += consumed.len();
        let mut children = Vec::new();
        for member in source.members {
            (self.observe)()?;
            match member {
                zip::Member::Blocked(issue) => self.skip(issue.reason(), issue.error())?,
                zip::Member::File { id, .. } | zip::Member::MaterialLibrary { id, .. }
                    if consumed.contains(&id) => {}
                zip::Member::MaterialLibrary { .. } => {
                    self.skip(
                        "Unbound OBJ material library",
                        Error::Link(
                            "CLEAN_OBJ_MATERIAL_UNSUPPORTED",
                            "A ZIP material library was not bound to a verified OBJ",
                        ),
                    )?;
                }
                zip::Member::Archive(archive) if archive.members.is_empty() => {
                    self.skip(
                        "Empty nested ZIP",
                        Error::Link(
                            "CLEAN_ZIP_EMPTY",
                            "A nested ZIP has no regular files to rebuild",
                        ),
                    )?;
                }
                zip::Member::Archive(archive) => {
                    if let Some(child) = self.tree(archive)? {
                        children.push(child);
                    }
                }
                zip::Member::File {
                    id, format, bytes, ..
                } => match models
                    .remove(&id)
                    .unwrap_or_else(|| self.leaf(id, format, bytes))
                {
                    Ok(child) => children.push(child),
                    Err(error) => self.skip(error.code(), error)?,
                },
            }
        }
        if children.is_empty() {
            return Ok(None);
        }
        let (bytes, manifest) = zip::assemble(children)?;
        Ok(Some(zip::VerifiedChild {
            format: AssetFormat::Zip,
            bytes,
            members: Some(manifest),
        }))
    }
}

pub(super) fn rebuild(
    source: &[u8],
    identity: &str,
    mode: CleanerMode,
    prepared: Option<&PreparedCleanerArchive>,
    mut observe: impl FnMut() -> Result<()>,
) -> Result<ArchiveResult> {
    if prepared.is_some_and(|prepared| prepared.sha256 != identity) {
        return Err(Error::AssetIntegrity);
    }
    let tree = zip::read_source(source, &mut observe)?;
    let mut result = Rebuild {
        prepared,
        mode,
        observe,
        remaining: zip::MAX_OUTPUT,
        texture_budget: 64_000_000,
        folded_obj_resources: 0,
        skipped: BTreeMap::new(),
    };
    let child = result.tree(tree)?;
    if child.is_none() && result.skipped.is_empty() {
        return Err(Error::Link(
            "CLEAN_ZIP_EMPTY",
            "The ZIP has no regular files to rebuild",
        ));
    }
    Ok(ArchiveResult {
        child,
        skipped: result.skipped,
        folded_obj_resources: result.folded_obj_resources,
    })
}
