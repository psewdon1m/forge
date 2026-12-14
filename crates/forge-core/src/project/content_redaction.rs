pub(super) mod drafts;
pub(super) mod office;
pub(super) mod pdf;
mod qr;
pub(super) mod raster;
pub(super) mod sequence;
pub(super) mod word;

use std::{
    collections::BTreeMap,
    fs::File,
    io::{self, Seek, Write},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{OptionalExtension, params};

use super::{
    AssetFormat, AssetRef, Content, Error, Project, Result, SourceFile, Space, Uuid, digest,
};
use super::{
    metadata_cleaner::{
        ephemeral,
        raster::{PngRebuild, encode_rgb},
    },
    privacy::{
        budget::MAX_CANONICAL_PREVIEW_BYTES,
        receipts::{self, Receipt},
        source_snapshot::{SourceIdentity, SourceSnapshot},
    },
};
use crate::workflow::CONTENT_REDACTION;
use serde::{Deserialize, Serialize};

pub use drafts::{RedactionDraftAction, RedactionMaskCopy};
pub use pdf::{DraftRasterSet, PdfRedactionRender, PreparedRedactionPdf};
pub(in crate::project) use raster::JpegRendering;
pub use raster::RedactionRegion;
pub use sequence::run_raster_redaction_worker;

const RENDER_PROFILE: &str = "forge.redaction.static-rgb8-white.v1";
const RENDERER_VERSION: &str = "forge-raster-v1/image-0.25.10/png-0.18.1";
const JPEG_GAIN_MAP_PROFILE: &str = "forge.redaction.jpeg-gain-map-sdr-base.v1";
const JPEG_GAIN_MAP_RENDERER: &str = "forge-jpeg-gain-map-base-v1/image-0.25.10/moxcms-0.8.1";
const JPEG_ICC_PROFILE: &str = "forge.redaction.jpeg-icc-srgb.v1";
const JPEG_ICC_RENDERER: &str = "forge-jpeg-icc-moxcms-0.8.1/image-0.25.10";
const PHOTOSHOP_PROFILE: &str = "forge.redaction.photoshop-rgb8-composite.v1";
const PHOTOSHOP_RENDERER: &str = "forge-photoshop-rgb8-v1/png-0.18.1";
const EXR_PROFILE: &str = "forge.redaction.exr-rec709-sdr.v1";
const EXR_RENDERER: &str = "forge-exr-sdr-v1/exr-1.74.3/png-0.18.1";
const HEIF_PROFILE: &str = "forge.redaction.heif-sdr-primary.v1";
const HEIF_RENDERER: &str = "forge-heif-sdr-v1/png-0.18.1";
const AVIF_GRID_PROFILE: &str = "forge.redaction.avif-sdr-grid.v1";
const AVIF_GRID_RENDERER: &str = "forge-avif-grid-sdr-v1/png-0.18.1";
const HEIC_GRID_PROFILE: &str = "forge.redaction.heic-sdr-grid.v1";
const HEIC_GRID_RENDERER: &str = "forge-heic-grid-sdr-v1/png-0.18.1";
const HEIF_PQ_PROFILE: &str = "forge.redaction.heif-pq-to-sdr.v1";
const HEIF_PQ_RENDERER: &str = "forge-heif-pq-sdr-v1/png-0.18.1";
const HEIF_HLG_PROFILE: &str = "forge.redaction.heif-hlg-to-sdr.v1";
const HEIF_HLG_RENDERER: &str = "forge-heif-hlg-sdr-v1/png-0.18.1";
const RAW_PROFILE: &str = "forge.redaction.camera-raw-sensor-sdr.v1";
const RAW_RENDERER: &str = "forge-camera-raw-sdr-v1/flashraw-0.5.0/png-0.18.1";
const MAX_FILES: usize = 256;
const JPEG_CONTEXT_REVIEW_VERSION: u8 = 1;

fn static_render_identity(format: AssetFormat) -> Option<(&'static str, &'static str)> {
    match format {
        AssetFormat::Jpeg | AssetFormat::Png => Some((RENDERER_VERSION, RENDER_PROFILE)),
        AssetFormat::Psd | AssetFormat::Psb => Some((PHOTOSHOP_RENDERER, PHOTOSHOP_PROFILE)),
        AssetFormat::Exr => Some((EXR_RENDERER, EXR_PROFILE)),
        AssetFormat::Heic | AssetFormat::Avif => Some((HEIF_RENDERER, HEIF_PROFILE)),
        AssetFormat::Raw => Some((RAW_RENDERER, RAW_PROFILE)),
        _ => None,
    }
}

fn grid_render_identity(format: AssetFormat) -> Option<(&'static str, &'static str)> {
    match format {
        AssetFormat::Heic => Some((HEIC_GRID_RENDERER, HEIC_GRID_PROFILE)),
        AssetFormat::Avif => Some((AVIF_GRID_RENDERER, AVIF_GRID_PROFILE)),
        _ => None,
    }
}

fn pq_render_identity(format: AssetFormat) -> Option<(&'static str, &'static str)> {
    matches!(format, AssetFormat::Avif | AssetFormat::Heic)
        .then_some((HEIF_PQ_RENDERER, HEIF_PQ_PROFILE))
}

fn hlg_render_identity(format: AssetFormat) -> Option<(&'static str, &'static str)> {
    matches!(format, AssetFormat::Avif | AssetFormat::Heic)
        .then_some((HEIF_HLG_RENDERER, HEIF_HLG_PROFILE))
}

fn jpeg_gain_map_identity(format: AssetFormat) -> Option<(&'static str, &'static str)> {
    (format == AssetFormat::Jpeg).then_some((JPEG_GAIN_MAP_RENDERER, JPEG_GAIN_MAP_PROFILE))
}

fn jpeg_icc_identity(format: AssetFormat) -> Option<(&'static str, &'static str)> {
    (format == AssetFormat::Jpeg).then_some((JPEG_ICC_RENDERER, JPEG_ICC_PROFILE))
}

fn unsupported() -> Error {
    Error::Link(
        "REDACTION_RENDER_UNSUPPORTED",
        "This source has no complete renderer in the current Content Redaction profiles",
    )
}

fn review_required() -> Error {
    Error::Link(
        "REDACTION_REVIEW_REQUIRED",
        "Review and approve the final preview for every connected file",
    )
}

fn outdated() -> Error {
    Error::Link(
        "REDACTION_PLAN_OUTDATED",
        "The source or final preview changed. Review and approve it again",
    )
}

fn redaction_content(space: &Space, target: Uuid) -> Result<&Content> {
    space.nodes.iter().find(|node| node.id == target &&
        matches!(&node.content, Content::Portal { type_id, schema_version: 1, .. } if type_id == CONTENT_REDACTION))
        .map(|node| &node.content)
        .ok_or(Error::Invalid("Choose a Content Redaction object"))
}

fn preserve_animation(space: &Space, target: Uuid) -> Result<bool> {
    let document = crate::workflow::Document::from_content(redaction_content(space, target)?)?;
    Ok(document.config["preserveAnimation"].as_bool() == Some(true))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Plan {
    schema_version: u8,
    renderer_version: String,
    render_profile: String,
    source_version: Uuid,
    source_sha256: String,
    width: u32,
    height: u32,
    preview_sha256: String,
    preview_pixel_sha256: String,
    regions: Vec<RedactionRegion>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    jpeg_context_review_version: Option<u8>,
}

impl Plan {
    fn current_renderer(&self, format: AssetFormat) -> bool {
        self.schema_version == 2
            && self.jpeg_context_review_version
                == (format == AssetFormat::Jpeg).then_some(JPEG_CONTEXT_REVIEW_VERSION)
            && static_render_identity(format)
                .into_iter()
                .chain(grid_render_identity(format))
                .chain(pq_render_identity(format))
                .chain(hlg_render_identity(format))
                .chain(jpeg_gain_map_identity(format))
                .chain(jpeg_icc_identity(format))
                .any(|(renderer, profile)| {
                    self.renderer_version == renderer && self.render_profile == profile
                })
    }

    fn requires_context_review(&self) -> bool {
        if self.jpeg_context_review_version.is_none() || self.regions.is_empty() {
            return false;
        }
        let canvas = RedactionRegion {
            x0: 0,
            y0: 0,
            x1: self.width,
            y1: self.height,
        };
        let mut regions = self.regions.clone();
        regions.sort_unstable_by_key(|region| region.x0);
        !canvas.covered_by(&regions)
    }

    fn draft_binding(&self) -> Result<String> {
        Ok(digest(&serde_json::to_vec(&(
            &self.renderer_version,
            &self.render_profile,
            self.source_version,
            &self.source_sha256,
            self.width,
            self.height,
        ))?))
    }
}

struct Output {
    asset: AssetRef,
    handle: File,
}

struct Prepared {
    identity: SourceIdentity,
    bytes: Vec<u8>,
    format: AssetFormat,
    approval_digest: String,
    verification: Verification,
}

enum Verification {
    Png {
        width: u32,
        height: u32,
        pixel_sha256: String,
    },
    Pdf(Vec<u8>),
    Apng(Vec<u8>),
}

pub(super) struct Batch {
    id: Uuid,
    outputs: Vec<Output>,
}

struct DraftRender {
    target: Uuid,
    digests: BTreeMap<Uuid, String>,
    pages: BTreeMap<Uuid, BTreeMap<u32, pdf::PagePlan>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedactionInputs {
    files: Vec<ReviewInput>,
    unavailable: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewInput {
    source_version: Uuid,
    name: String,
    format: Option<AssetFormat>,
    supported: bool,
    paginated: bool,
    regions: Option<Vec<RedactionRegion>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    page_count: Option<u32>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    reviewed_pages: Vec<u32>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    outdated_pages: Vec<u32>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    edited_pages: Vec<u32>,
    edited: bool,
    animation_release: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedactionPreview {
    png: String,
    width: u32,
    height: u32,
    approval_token: String,
    approval_outdated: bool,
    context_review_required: bool,
    approved_regions: Option<Vec<RedactionRegion>>,
    draft: drafts::DraftView,
    qr_review: qr::QrReview,
}

impl Project {
    pub(super) fn redaction_input(
        &self,
        space: &Space,
        target: Uuid,
    ) -> Result<(Vec<SourceFile>, usize)> {
        redaction_content(space, target)?;
        let (files, unavailable) = self.privacy_linked_inputs(space, target)?;
        if files.len() + unavailable > MAX_FILES {
            return Err(Error::Limit);
        }
        Ok((files, unavailable))
    }

    pub fn redaction_inputs(&self, target: Uuid) -> Result<RedactionInputs> {
        let (space, _, _) = self.read_data_head()?;
        let (files, unavailable) = self.redaction_input(&space, target)?;
        let preserve_animation = preserve_animation(&space, target)?;
        let files = files
            .iter()
            .map(|file| {
                let source_version = file.version_id();
                let format = file.format();
                let regions = self
                    .redaction_plan(target, source_version)?
                    .and_then(|bytes| serde_json::from_slice::<Plan>(&bytes).ok())
                    .filter(|plan| {
                        format.is_some_and(|value| plan.current_renderer(value))
                            && plan.source_version == source_version
                    })
                    .map(|plan| plan.regions);
                let renderer = self.redaction_page_renderer(file);
                let (page_count, reviewed_pages, animation_release) =
                    if let Some(renderer) = renderer {
                        self.pdf_page_status(target, file, renderer, preserve_animation)?
                    } else {
                        (None, Vec::new(), false)
                    };
                let mut edits = self.edited_redaction_pages(target, source_version)?;
                if renderer.is_some() {
                    for (page, has_masks) in self.legacy_pdf_mask_pages(target, source_version)? {
                        edits.entry(page).or_insert(has_masks);
                    }
                }
                let edited = if renderer.is_some() {
                    edits.values().any(|&edited| edited)
                } else {
                    edits
                        .get(&0)
                        .copied()
                        .unwrap_or_else(|| regions.as_ref().is_some_and(|masks| !masks.is_empty()))
                };
                Ok(ReviewInput {
                    source_version,
                    name: file.name().into(),
                    format,
                    supported: renderer.is_some()
                        || format.and_then(static_render_identity).is_some(),
                    paginated: renderer.is_some(),
                    regions,
                    page_count,
                    reviewed_pages,
                    outdated_pages: if renderer.is_some() {
                        self.outdated_redaction_pages(target, source_version)?
                    } else {
                        Vec::new()
                    },
                    animation_release,
                    edited_pages: edits
                        .into_iter()
                        .filter_map(|(page, edited)| (edited && page != 0).then_some(page))
                        .collect(),
                    edited,
                })
            })
            .collect::<Result<_>>()?;
        Ok(RedactionInputs { files, unavailable })
    }

    fn redaction_source(&self, target: Uuid, source: Uuid) -> Result<SourceFile> {
        let (space, _, _) = self.read_data_head()?;
        let (files, _) = self.redaction_input(&space, target)?;
        files
            .into_iter()
            .find(|file| file.version_id() == source)
            .ok_or_else(outdated)
    }

    pub fn redaction_preview(
        &mut self,
        target: Uuid,
        source: Uuid,
        regions: Vec<RedactionRegion>,
    ) -> Result<RedactionPreview> {
        let mut file = self.redaction_source(target, source)?;
        let (_, output, plan, qr_review) = render(self, &mut file, regions, || Ok(()))?;
        if output.bytes.len() > MAX_CANONICAL_PREVIEW_BYTES {
            return Err(Error::Limit);
        }
        let saved = self.redaction_plan(target, source)?;
        let draft = saved
            .as_deref()
            .and_then(|bytes| serde_json::from_slice::<Plan>(bytes).ok())
            .filter(|approved| {
                approved.source_version == plan.source_version
                    && approved.source_sha256 == plan.source_sha256
                    && approved.renderer_version == plan.renderer_version
                    && approved.render_profile == plan.render_profile
                    && (approved.width, approved.height) == (plan.width, plan.height)
            });
        let approval_outdated = saved.is_some()
            && !draft.as_ref().is_some_and(|plan| {
                file.format()
                    .is_some_and(|format| plan.current_renderer(format))
            });
        let approved_regions = draft.map(|plan| plan.regions);
        let draft = self.register_redaction_draft(
            (target, source, 0),
            drafts::DraftScope {
                binding: plan.draft_binding()?,
                width: plan.width,
                height: plan.height,
                baseline: approved_regions.clone().unwrap_or_default(),
                approved: saved.is_some() && !approval_outdated,
            },
        )?;
        Ok(RedactionPreview {
            png: STANDARD.encode(output.bytes),
            width: output.width,
            height: output.height,
            approval_token: digest(&serde_json::to_vec(&plan)?),
            approval_outdated,
            context_review_required: plan.requires_context_review(),
            approved_regions,
            draft,
            qr_review,
        })
    }

    pub fn approve_redaction(
        &mut self,
        target: Uuid,
        source: Uuid,
        regions: Vec<RedactionRegion>,
        approval_token: &str,
        context_reviewed: bool,
    ) -> Result<()> {
        let mut file = self.redaction_source(target, source)?;
        let (_, output, plan, qr_review) = render(self, &mut file, regions, || Ok(()))?;
        let bytes = serde_json::to_vec(&plan)?;
        if digest(&bytes) != approval_token || output.bytes.len() > MAX_CANONICAL_PREVIEW_BYTES {
            return Err(outdated());
        }
        qr_review.require_complete()?;
        if plan.requires_context_review() && !context_reviewed {
            return Err(Error::Link(
                "REDACTION_CONTEXT_REVIEW_REQUIRED",
                "Review the image outside the masks before approving this JPEG",
            ));
        }
        recheck_source(self, &mut file, &plan.source_sha256, || Ok(()))?;
        let key = (target, source, 0);
        self.require_current_draft_regions(key, &plan.draft_binding()?, &plan.regions)?;
        if self.redaction_plan(target, source)?.as_deref() != Some(&bytes) {
            self.connection.execute(
                "INSERT INTO privacy_redaction_plans (target_id, source_version_id, plan) VALUES (?1, ?2, ?3)
                 ON CONFLICT(target_id, source_version_id) DO UPDATE SET plan = excluded.plan",
                params![target.to_string(), source.to_string(), bytes],
            )?;
            self.redaction_outputs.remove(&target);
        }
        self.redaction_drafts.set_approved(key, true);
        Ok(())
    }

    pub fn revoke_redaction(&mut self, target: Uuid, source: Uuid) -> Result<Option<&'static str>> {
        self.redaction_source(target, source)?;
        let removed = self.connection.execute(
            "DELETE FROM privacy_redaction_plans WHERE target_id = ?1 AND source_version_id = ?2",
            params![target.to_string(), source.to_string()],
        )?;
        if removed != 0 {
            self.redaction_outputs.remove(&target);
        }
        Ok(self.retain_reopened_masks((target, source, 0)))
    }

    fn redaction_plan(&self, target: Uuid, source: Uuid) -> Result<Option<Vec<u8>>> {
        Ok(self.connection.query_row(
            "SELECT plan FROM privacy_redaction_plans WHERE target_id = ?1 AND source_version_id = ?2",
            params![target.to_string(), source.to_string()], |row| row.get(0),
        ).optional()?)
    }

    pub(super) fn redaction_approval_digest(
        &self,
        space: &Space,
        target: Uuid,
        source: &SourceFile,
    ) -> Result<Option<String>> {
        if let Some(renderer) = self.redaction_page_renderer(source) {
            return self
                .pdf_redaction_digest(target, source, renderer, preserve_animation(space, target)?)
                .map(Some);
        }
        let saved = self.redaction_plan(target, source.version_id())?;
        Ok(saved
            .as_deref()
            .filter(|bytes| {
                source.format().is_some_and(|format| {
                    serde_json::from_slice::<Plan>(bytes)
                        .is_ok_and(|plan| plan.current_renderer(format))
                })
            })
            .map(digest))
    }

    pub(super) fn redaction_draft_digest(
        &self,
        space: &Space,
        target: Uuid,
        source: Uuid,
    ) -> Result<String> {
        self.draft_render_digest(target, source, preserve_animation(space, target)?)
    }

    fn draft_render_digest(&self, target: Uuid, source: Uuid, preserve: bool) -> Result<String> {
        Ok(digest(&serde_json::to_vec(&(
            "content-redaction-draft-render-v1",
            source,
            preserve,
            self.redaction_draft_rows(target, source)?,
            self.redaction_plan(target, source)?,
            self.pdf_plans(target, source)?,
        ))?))
    }

    pub fn begin_draft_redaction(&mut self, target: Uuid, id: Uuid) -> Result<RedactionInputs> {
        let (space, _, _) = self.read_data_head()?;
        let preserve = preserve_animation(&space, target)?;
        let inputs = self.redaction_inputs(target)?;
        if inputs.files.is_empty() || inputs.unavailable != 0 {
            return Err(Error::Link(
                "REDACTION_INPUT_MISSING",
                "Connect available files before rendering",
            ));
        }
        let digests = inputs
            .files
            .iter()
            .map(|file| {
                if !file.supported {
                    return Err(unsupported());
                }
                Ok((
                    file.source_version,
                    self.draft_render_digest(target, file.source_version, preserve)?,
                ))
            })
            .collect::<Result<_>>()?;
        if self.redaction_drafts.renders.len() >= 4
            || self.redaction_drafts.renders.contains_key(&id)
        {
            return Err(Error::Limit);
        }
        self.redaction_outputs.remove(&target);
        self.redaction_drafts.renders.insert(
            id,
            DraftRender {
                target,
                digests,
                pages: BTreeMap::new(),
            },
        );
        Ok(inputs)
    }

    pub fn discard_draft_redaction(&mut self, target: Uuid, id: Uuid) {
        if self
            .redaction_drafts
            .renders
            .get(&id)
            .is_some_and(|draft| draft.target == target)
        {
            self.redaction_drafts.renders.remove(&id);
        }
    }

    fn prepare_redacted_image(
        &self,
        target: Uuid,
        source: &mut SourceFile,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Prepared> {
        let saved = self
            .redaction_plan(target, source.version_id())?
            .ok_or_else(review_required)?;
        let saved_plan: Plan = serde_json::from_slice(&saved).map_err(|_| outdated())?;
        let (identity, image, plan, qr_review) =
            render(self, source, saved_plan.regions, checkpoint)?;
        if serde_json::to_vec(&plan)? != saved {
            return Err(outdated());
        }
        qr_review.require_complete()?;
        Ok(Prepared {
            identity,
            bytes: image.bytes,
            format: AssetFormat::Png,
            approval_digest: digest(&saved),
            verification: Verification::Png {
                width: plan.width,
                height: plan.height,
                pixel_sha256: plan.preview_pixel_sha256,
            },
        })
    }

    fn prepare_redacted_image_draft(
        &self,
        target: Uuid,
        source: &mut SourceFile,
        plan_digest: String,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Prepared> {
        let source_version = source.version_id();
        let current = self.draft_mask((target, source_version, 0))?;
        let (binding, regions) = match current {
            Some((binding, regions)) => (Some(binding), regions),
            None => match self.redaction_plan(target, source_version)? {
                Some(bytes) => {
                    let saved: Plan = serde_json::from_slice(&bytes).map_err(|_| outdated())?;
                    (Some(saved.draft_binding()?), saved.regions)
                }
                None => (None, Vec::new()),
            },
        };
        let (identity, image, plan, qr_review) = render(self, source, regions, checkpoint)?;
        if !plan.regions.is_empty() && binding.as_deref() != Some(plan.draft_binding()?.as_str()) {
            return Err(outdated());
        }
        qr_review.require_complete()?;
        Ok(Prepared {
            identity,
            bytes: image.bytes,
            format: AssetFormat::Png,
            approval_digest: plan_digest,
            verification: Verification::Png {
                width: plan.width,
                height: plan.height,
                pixel_sha256: plan.preview_pixel_sha256,
            },
        })
    }

    pub fn run_redaction(
        &mut self,
        target: Uuid,
        batch_id: Uuid,
        pdfs: Option<&BTreeMap<Uuid, PreparedRedactionPdf>>,
        use_drafts: bool,
        mut observe: impl FnMut(u64, u64) -> Result<()>,
    ) -> Result<usize> {
        let (space, _, _) = self.read_data_head()?;
        let (mut sources, unavailable) = self.redaction_input(&space, target)?;
        let preserve_animation = preserve_animation(&space, target)?;
        if sources.is_empty() || unavailable != 0 {
            return Err(review_required());
        }
        let draft = if use_drafts {
            Some(
                self.redaction_drafts
                    .renders
                    .remove(&batch_id)
                    .filter(|draft| draft.target == target)
                    .ok_or_else(outdated)?,
            )
        } else {
            None
        };
        if draft
            .as_ref()
            .is_some_and(|draft| draft.digests.len() != sources.len())
        {
            return Err(outdated());
        }
        let mut outputs = Vec::new();
        let mut receipts_out = Vec::new();
        let total = sources.len() as u64;
        let mut input_bytes = 0_u64;
        let mut output_bytes = 0_u64;
        for (index, source) in sources.iter_mut().enumerate() {
            let mut checkpoint = || observe(index as u64, total);
            checkpoint()?;
            input_bytes = input_bytes
                .checked_add(source.bytes())
                .ok_or(Error::Limit)?;
            if input_bytes > receipts::MAX_RELEASE_BYTES {
                return Err(Error::Limit);
            }
            let current_digest = if let Some(draft) = &draft {
                let version = source.version_id();
                let current = self.draft_render_digest(target, version, preserve_animation)?;
                if draft.digests.get(&version) != Some(&current) {
                    return Err(outdated());
                }
                Some(current)
            } else {
                None
            };
            let mut prepared = if let Some(renderer) = self.redaction_page_renderer(source) {
                let document = pdfs.and_then(|inputs| inputs.get(&source.version_id()));
                let checked = if let Some(draft) = &draft {
                    Some(draft.pages.get(&source.version_id()).ok_or_else(outdated)?)
                } else {
                    None
                };
                self.prepare_redacted_pages(
                    target,
                    source,
                    document,
                    renderer,
                    preserve_animation,
                    checked,
                    &mut checkpoint,
                )?
            } else if let Some(current_digest) = &current_digest {
                self.prepare_redacted_image_draft(
                    target,
                    source,
                    current_digest.clone(),
                    &mut checkpoint,
                )?
            } else {
                self.prepare_redacted_image(target, source, &mut checkpoint)?
            };
            if let Some(current_digest) = current_digest {
                prepared.approval_digest = current_digest;
            }
            output_bytes = output_bytes
                .checked_add(prepared.bytes.len() as u64)
                .ok_or(Error::Limit)?;
            if output_bytes > receipts::MAX_RELEASE_BYTES {
                return Err(Error::Limit);
            }
            let suffix = if matches!(&prepared.verification, Verification::Apng(_)) {
                "apng"
            } else {
                prepared.format.suffix()
            };
            let asset = AssetRef {
                asset_id: Uuid::new_v4(),
                version_id: Uuid::new_v4(),
                name: format!("file-{:04}.{suffix}", index + 1),
                format: prepared.format,
                bytes: prepared.bytes.len() as u64,
                sha256: digest(&prepared.bytes),
            };
            let mut handle = ephemeral()?;
            handle.write_all(&prepared.bytes)?;
            let proof = match prepared.verification {
                Verification::Png {
                    width,
                    height,
                    pixel_sha256,
                } => receipts::verify_png(
                    &mut handle,
                    &asset,
                    width,
                    height,
                    &pixel_sha256,
                    &mut checkpoint,
                )?,
                Verification::Pdf(expected) => {
                    receipts::verify_pdf(&prepared.bytes, &expected, &asset, &mut checkpoint)?
                }
                Verification::Apng(expected) => {
                    receipts::verify_apng(&prepared.bytes, &expected, &asset, &mut checkpoint)?
                }
            };
            receipts_out.push(
                Receipt::verified(target, batch_id, prepared.identity, &asset, proof)
                    .bind_redaction_plan(prepared.approval_digest),
            );
            outputs.push(Output { asset, handle });
        }
        let (space, _, _) = self.read_data_head()?;
        let (mut current, unavailable) = self.redaction_input(&space, target)?;
        if unavailable != 0
            || current.len() != sources.len()
            || current
                .iter()
                .zip(&sources)
                .any(|(a, b)| !a.same_version(b))
        {
            return Err(outdated());
        }
        for (source, receipt) in current.iter_mut().zip(&receipts_out) {
            recheck_source(self, source, receipt.source_digest(), || {
                observe(total - 1, total)
            })?;
            if let Some(draft) = &draft {
                let version = source.version_id();
                if draft.digests.get(&version)
                    != Some(&self.redaction_draft_digest(&space, target, version)?)
                {
                    return Err(outdated());
                }
            }
        }
        observe(total, total)?;
        receipts::replace_batch(&self.connection, target, &receipts_out)?;
        self.redaction_outputs.insert(
            target,
            Batch {
                id: batch_id,
                outputs,
            },
        );
        Ok(total as usize)
    }

    fn redaction_page_renderer(&self, file: &SourceFile) -> Option<&'static str> {
        let format = file.format()?;
        if sequence::source_supported(self, file, format) {
            return sequence::renderer(format);
        }
        pdf::document_renderer(format)
    }

    pub(super) fn redaction_assets(&self, target: Uuid) -> Vec<AssetRef> {
        self.redaction_outputs
            .get(&target)
            .map_or_else(Vec::new, |batch| {
                batch
                    .outputs
                    .iter()
                    .map(|file| file.asset.clone())
                    .collect()
            })
    }

    pub(super) fn redaction_batch(&self, target: Uuid, id: Uuid) -> Option<Vec<AssetRef>> {
        (self.redaction_outputs.get(&target)?.id == id).then(|| self.redaction_assets(target))
    }

    pub(super) fn redaction_has_version(&self, version: Uuid) -> bool {
        self.redaction_outputs
            .values()
            .flat_map(|batch| &batch.outputs)
            .any(|output| output.asset.version_id == version)
    }

    pub(super) fn open_redaction_asset(&self, asset: &AssetRef) -> Result<Option<File>> {
        self.redaction_outputs
            .values()
            .flat_map(|batch| &batch.outputs)
            .find(|output| &output.asset == asset)
            .map(|output| {
                let mut handle = output.handle.try_clone()?;
                handle.rewind()?;
                Ok(handle)
            })
            .transpose()
    }

    pub(super) fn redaction_table(&self, target: Uuid) -> Vec<[String; 5]> {
        self.redaction_assets(target)
            .iter()
            .enumerate()
            .flat_map(|(index, asset)| {
                let animated = asset.format == AssetFormat::Png && asset.name.ends_with(".apng");
                [
                    (
                        "File",
                        "Format",
                        if animated {
                            "apng"
                        } else {
                            asset.format.suffix()
                        },
                    ),
                    (
                        "Result",
                        "Policy",
                        receipts::public_policy_label(if animated {
                            receipts::ANIMATION_POLICY_ID
                        } else {
                            receipts::POLICY_ID
                        }),
                    ),
                    ("Result", "Execution", "Completed"),
                    (
                        "Result",
                        "Coverage",
                        if animated {
                            "All animation states and playback timing"
                        } else {
                            "Complete for the rendered raster pages"
                        },
                    ),
                    ("Result", "Independent verification", "Passed"),
                ]
                .map(|(group, field, value)| {
                    [
                        (index + 1).to_string(),
                        group.into(),
                        field.into(),
                        value.into(),
                        "Derived".into(),
                    ]
                })
            })
            .collect()
    }
}

fn render(
    project: &Project,
    source: &mut SourceFile,
    regions: Vec<RedactionRegion>,
    mut checkpoint: impl FnMut() -> Result<()>,
) -> Result<(SourceIdentity, PngRebuild, Plan, qr::QrReview)> {
    let format = source.format().ok_or_else(unsupported)?;
    let (mut renderer_version, mut render_profile) =
        static_render_identity(format).ok_or_else(unsupported)?;
    let standard = matches!(format, AssetFormat::Jpeg | AssetFormat::Png);
    let limit = match format {
        AssetFormat::Raw => sequence::MAX_RAW_SOURCE_BYTES,
        _ if standard => receipts::MAX_RASTER_BYTES,
        _ => sequence::MAX_SOURCE_BYTES,
    };
    let (bytes, identity) =
        SourceSnapshot::read(project, source, limit, &mut checkpoint)?.into_parts();
    let (width, height, mut rgb) = if standard {
        let image = raster::render(&bytes, format)?;
        if image.jpeg.gain_map {
            (renderer_version, render_profile) =
                jpeg_gain_map_identity(format).ok_or_else(unsupported)?;
        } else if image.jpeg.icc_converted {
            (renderer_version, render_profile) =
                jpeg_icc_identity(format).ok_or_else(unsupported)?;
        }
        (image.width, image.height, image.rgb)
    } else {
        let image = if matches!(format, AssetFormat::Heic | AssetFormat::Avif) {
            use super::metadata_cleaner::heif::RenderProfile;

            let (image, profile) =
                super::metadata_cleaner::heif::render(&bytes, format, &mut checkpoint).map_err(
                    |error| match error {
                        Error::Link("CLEAN_FORMAT_UNAVAILABLE", _) => unsupported(),
                        error => error,
                    },
                )?;
            (renderer_version, render_profile) = match profile {
                RenderProfile::Legacy => static_render_identity(format),
                RenderProfile::Grid => grid_render_identity(format),
                RenderProfile::PqToSdr => pq_render_identity(format),
                RenderProfile::HlgToSdr => hlg_render_identity(format),
            }
            .ok_or_else(unsupported)?;
            image
        } else {
            sequence::single_rgb(&bytes, format, &mut checkpoint)?
        };
        (image.width(), image.height(), image.into_raw())
    };
    checkpoint()?;
    raster::validate_masks(width, height, &regions)?;
    let qr_review = qr::inspect(&rgb, width, height, &regions);
    raster::mask(&mut rgb, width, height, &regions)?;
    let output = encode_rgb(width, height, &rgb)?;
    checkpoint()?;
    let plan = Plan {
        schema_version: 2,
        renderer_version: renderer_version.into(),
        render_profile: render_profile.into(),
        source_version: identity.version_id,
        source_sha256: identity.sha256.clone(),
        width,
        height,
        preview_sha256: digest(&output.bytes),
        preview_pixel_sha256: output.pixel_sha256.clone(),
        regions,
        jpeg_context_review_version: (format == AssetFormat::Jpeg)
            .then_some(JPEG_CONTEXT_REVIEW_VERSION),
    };
    Ok((identity, output, plan, qr_review))
}

fn recheck_source(
    project: &Project,
    source: &mut SourceFile,
    expected: &str,
    checkpoint: impl FnMut() -> Result<()>,
) -> Result<()> {
    let identity = SourceSnapshot::copy(
        project,
        source,
        &mut io::sink(),
        receipts::MAX_RASTER_BYTES,
        checkpoint,
    )?;
    if identity.sha256 != expected {
        return Err(outdated());
    }
    Ok(())
}
