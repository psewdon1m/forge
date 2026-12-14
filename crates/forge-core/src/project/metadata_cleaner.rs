mod archive;
mod camera;
pub(super) mod composite;
mod containers;
mod documents;
pub(super) mod heif;
mod images;
pub(super) mod media;
mod models;
mod photo_crop;
mod preview;
pub(super) mod raster;

use std::{
    collections::{BTreeMap, HashSet},
    fs::{File as NativeFile, OpenOptions},
    io::{Read, Seek},
    path::{Path, PathBuf},
};

use super::content_redaction::{JpegRendering, sequence};
use super::privacy::{
    animation, archive as verified_archive, av,
    budget::BatchBudget,
    capability_registry::{
        CleanerAdapter, verified_animation_profile, verified_av_profile, verified_document_profile,
        verified_photo_profile, verified_raster_sequence_profile, verified_static_scene_profile,
    },
    coverage::CoverageStatus,
    pdf_source,
    receipts::{self, PagePixels, Receipt},
    scene,
    source_snapshot::SourceSnapshot,
    svg,
};
use super::*;
use crate::{
    assets::{MAX_BATCH_BYTES, MAX_FILE_BYTES, MAX_SPACE_IMPORT_BYTES},
    data_links::DataType,
    local_tool::Scratch,
    workflow::{self, CleanerMode, METADATA_CLEANER},
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanerSummary {
    pub id: Uuid,
    mode: CleanerMode,
    pub total: usize,
    pub cleaned: usize,
    pub failed: usize,
    #[serde(skip_serializing_if = "zero")]
    partial: usize,
}

fn zero(value: &usize) -> bool {
    *value == 0
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanerStatus {
    pub total: usize,
    pub last: Option<CleanerSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    plan: Option<preview::Plan>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    needs_open_usd: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreparedCleanerRaster {
    sha256: String,
    staged_sha256: Option<String>,
    destination: PathBuf,
    plan: Option<PathBuf>,
}

pub type FlattenedCleanerPdf = PreparedCleanerRaster;
pub use archive::PreparedCleanerArchive;

struct CleanedFile {
    asset: AssetRef,
    handle: NativeFile,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct CleanerOptions {
    mode: CleanerMode,
    zip_enabled: bool,
    animation_enabled: bool,
}

#[derive(Clone, Copy)]
enum RasterImpact {
    ToneMapped(&'static str),
    Jpeg(JpegRendering),
}

enum ArtifactPlan {
    Png {
        width: u32,
        height: u32,
        pixel_sha256: String,
        impact: Option<RasterImpact>,
    },
    Pdf(Vec<u8>),
    RasterSequence(Vec<PagePixels>),
    Apng {
        plan: Vec<u8>,
        states: usize,
    },
    Glb(Vec<u8>),
    Media(Vec<u8>),
    Zip(Vec<u8>),
}

struct Entry {
    name: String,
    format: String,
    state: CleanerEntryState,
    reason_code: Option<&'static str>,
    detail: String,
    removed: BTreeMap<String, u32>,
    policy: &'static str,
    expected: Option<preview::Impact>,
    verified_output: Option<AssetFormat>,
    verified_animation: bool,
    verified_states: Option<usize>,
    jpeg: Option<JpegRendering>,
    private_output: bool,
    skipped: BTreeMap<String, u32>,
}

#[derive(Clone, Copy)]
enum CleanerEntryState {
    Cleaned,
    Partial,
    NoRemovableMetadata,
    Unchanged,
    Limit,
    Unsupported,
    Failed,
    Unavailable,
}

impl CleanerEntryState {
    fn label(self) -> &'static str {
        match self {
            Self::Cleaned => "Cleaned",
            Self::Partial => "Partial",
            Self::NoRemovableMetadata | Self::Unchanged => "No removable metadata",
            Self::Limit => "Limit",
            Self::Unsupported => "Unsupported",
            Self::Failed => "Failed",
            Self::Unavailable => "Unavailable",
        }
    }

    fn execution(self) -> &'static str {
        match self {
            Self::Cleaned | Self::NoRemovableMetadata | Self::Unchanged => "Completed",
            Self::Partial => "Partial",
            _ => "Failed",
        }
    }

    fn coverage(self) -> CoverageStatus {
        match self {
            Self::Cleaned | Self::Partial | Self::NoRemovableMetadata | Self::Limit => {
                CoverageStatus::Partial
            }
            _ => CoverageStatus::Unknown,
        }
    }
}

fn leaf_limit(format: AssetFormat) -> Option<u64> {
    if svg::supported(format) {
        Some(svg::MAX_BYTES)
    } else if format == AssetFormat::Raw {
        Some(sequence::MAX_RAW_SOURCE_BYTES)
    } else if verified_photo_profile(format) {
        Some(sequence::MAX_SOURCE_BYTES)
    } else if verified_static_scene_profile(format) {
        Some(scene::MAX_SOURCE)
    } else if verified_document_profile(format) {
        Some(documents::source_limit(format))
    } else if verified_av_profile(format) {
        Some(av::MAX_BYTES)
    } else if matches!(format, AssetFormat::Png | AssetFormat::Pdf) {
        Some(receipts::MAX_RASTER_BYTES)
    } else {
        None
    }
}

fn rebuild_leaf(
    format: AssetFormat,
    source: &[u8],
    sha256: &str,
    prepared: Option<&PreparedCleanerRaster>,
    options: CleanerOptions,
    observe: &mut impl FnMut() -> Result<()>,
) -> Result<(AssetFormat, Vec<u8>, ArtifactPlan)> {
    if source.len() as u64 > leaf_limit(format).ok_or_else(unsupported)? {
        return Err(Error::Limit);
    }
    if verified_av_profile(format) {
        let (format, bytes, plan) = av::rebuild(
            format,
            source,
            options.mode == CleanerMode::Uncompromising,
            observe,
        )?;
        Ok((format, bytes, ArtifactPlan::Media(plan)))
    } else if verified_static_scene_profile(format) {
        let (bytes, plan) = scene::rebuild(format, source, observe)?;
        Ok((AssetFormat::Glb, bytes, ArtifactPlan::Glb(plan)))
    } else if format == AssetFormat::Pdf || verified_document_profile(format) {
        let doc = verified_document_profile(format)
            .then(|| documents::prepare(format, source))
            .transpose()?;
        let (pdf, plan_file) = prepared
            .and_then(|pdf| pdf.plan.as_deref().map(|plan| (pdf, plan)))
            .ok_or_else(documents::render_failed)?;
        let staged_sha256 = doc.as_ref().map(|doc| doc.staged_digest(source));
        if pdf.sha256 != sha256 || pdf.staged_sha256 != staged_sha256 {
            return Err(Error::AssetIntegrity);
        }
        let plan = read_bounded(plan_file, receipts::MAX_PDF_PLAN_BYTES)?;
        if let Some(doc) = doc {
            doc.check_page_plan(&plan)?;
        }
        if format == AssetFormat::Pdf {
            let source_pages = pdf_source::check(source, observe)?;
            let output_pages: Vec<PagePixels> =
                serde_json::from_slice(&plan).map_err(|_| documents::render_failed())?;
            if output_pages.len() != source_pages as usize {
                return Err(documents::render_failed());
            }
        }
        let bytes = read_bounded(&pdf.destination, receipts::MAX_RASTER_BYTES)?;
        Ok((AssetFormat::Pdf, bytes, ArtifactPlan::Pdf(plan)))
    } else if svg::supported(format) {
        let svg = svg::prepare(format, source)?;
        let (bytes, plan) = verified_svg_render(prepared, sha256, svg.viewport)?;
        Ok((AssetFormat::Png, bytes, plan))
    } else if verified_photo_profile(format)
        || format == AssetFormat::Png && sequence::png_has_animation_chunks(source)
    {
        verified_photo_render(
            format,
            source,
            sha256,
            prepared,
            options.animation_enabled,
            observe,
        )
    } else {
        let raster::PngRebuild {
            bytes,
            width,
            height,
            pixel_sha256,
        } = raster::png(source)?;
        Ok((
            AssetFormat::Png,
            bytes,
            ArtifactPlan::Png {
                width,
                height,
                pixel_sha256,
                impact: None,
            },
        ))
    }
}

fn verify_artifact(
    asset: &AssetRef,
    bytes: &[u8],
    plan: ArtifactPlan,
    observe: &mut impl FnMut() -> Result<()>,
) -> Result<(NativeFile, receipts::VerifiedArtifact)> {
    if bytes.len() as u64 > receipts::MAX_RASTER_BYTES {
        return Err(Error::Limit);
    }
    let mut handle = ephemeral()?;
    handle.write_all(bytes)?;
    let proof = match plan {
        ArtifactPlan::Png {
            width,
            height,
            pixel_sha256,
            ..
        } => receipts::verify_png(&mut handle, asset, width, height, &pixel_sha256, observe)?,
        ArtifactPlan::Pdf(plan) => receipts::verify_pdf(bytes, &plan, asset, observe)?,
        ArtifactPlan::RasterSequence(pages) => {
            receipts::verify_pdf(bytes, &serde_json::to_vec(&pages)?, asset, observe)?
        }
        ArtifactPlan::Apng { plan, .. } => receipts::verify_apng(bytes, &plan, asset, observe)?,
        ArtifactPlan::Glb(plan) => receipts::verify_glb(bytes, &plan, asset, observe)?,
        ArtifactPlan::Media(plan) => receipts::verify_av(bytes, &plan, asset, observe)?,
        ArtifactPlan::Zip(plan) => receipts::verify_zip(bytes, &plan, asset, observe)?,
    };
    handle.rewind()?;
    Ok((handle, proof))
}

fn output_asset(index: usize, format: AssetFormat, bytes: &[u8]) -> AssetRef {
    AssetRef {
        asset_id: Uuid::new_v4(),
        version_id: Uuid::new_v4(),
        name: format!("file-{:04}.{}", index + 1, format.suffix()),
        format,
        bytes: bytes.len() as u64,
        sha256: digest(bytes),
    }
}

pub(super) struct Batch {
    options: CleanerOptions,
    files: Vec<CleanedFile>,
    report: Vec<Entry>,
    summary: CleanerSummary,
}

type Removed = BTreeMap<String, u32>;
type Cleaned = (Vec<u8>, Removed);

fn note(removed: &mut Removed, item: impl Into<String>) {
    let item = item.into();
    if removed.len() < 32 || removed.contains_key(&item) {
        *removed.entry(item).or_default() += 1;
    } else {
        *removed.entry("Other metadata entries".into()).or_default() += 1;
    }
}

fn malformed() -> Error {
    Error::Invalid("The file structure could not be cleaned safely")
}
fn unsupported() -> Error {
    Error::Link(
        "CLEAN_FORMAT_UNAVAILABLE",
        "No verified cleaning adapter is available for this format",
    )
}

fn raster_sequence_pdf(format: AssetFormat, rendered: &sequence::RenderedSequence<'_>) -> bool {
    format == AssetFormat::Gif || rendered.animated || rendered.pages.len() > 1
}

fn stage_sequence(format: AssetFormat, source: &[u8]) -> Result<Option<Vec<u8>>> {
    if format == AssetFormat::Png && !sequence::png_has_animation_chunks(source) {
        return Ok(None);
    }
    if source.len() as u64 > sequence::MAX_SOURCE_BYTES {
        return Err(Error::Limit);
    }
    let packet = sequence::prepare_observed(source, format, &mut || Ok(()))?;
    let rendered = sequence::read_packet(&packet)?;
    Ok(raster_sequence_pdf(format, &rendered).then_some(packet))
}

fn verified_photo_render(
    format: AssetFormat,
    source: &[u8],
    source_sha256: &str,
    prepared: Option<&PreparedCleanerRaster>,
    animation_enabled: bool,
    observe: &mut impl FnMut() -> Result<()>,
) -> Result<(AssetFormat, Vec<u8>, ArtifactPlan)> {
    if matches!(format, AssetFormat::Heic | AssetFormat::Avif) {
        let (rgb, profile) = heif::render(source, format, observe)?;
        let raster::PngRebuild {
            bytes,
            width,
            height,
            pixel_sha256,
        } = raster::encode_rgb(rgb.width(), rgb.height(), rgb.as_raw())?;
        return Ok((
            AssetFormat::Png,
            bytes,
            ArtifactPlan::Png {
                width,
                height,
                pixel_sha256,
                impact: profile.hdr_transfer().map(RasterImpact::ToneMapped),
            },
        ));
    }
    let packet =
        sequence::prepare_observed(source, format, observe).map_err(|error| match error {
            Error::Link(_, _) if format == AssetFormat::Exr => Error::Link(
                "CLEAN_FORMAT_UNAVAILABLE",
                "The EXR input is outside the single-image linear Rec.709 RGB profile",
            ),
            Error::Link(_, _) => Error::Link(
                "CLEAN_FORMAT_UNAVAILABLE",
                "The complete visible image or page set is outside the supported photo profile",
            ),
            _ => error,
        })?;
    let rendered = sequence::read_packet(&packet)?;
    if animation_enabled
        && verified_animation_profile(format)
        && (rendered.animated || format == AssetFormat::Gif)
    {
        let states = rendered.pages.len();
        let playback = sequence::playback(format, source)?;
        let (bytes, plan) = animation::encode(rendered, playback, observe)?;
        return Ok((AssetFormat::Png, bytes, ArtifactPlan::Apng { plan, states }));
    }
    if !raster_sequence_pdf(format, &rendered) {
        let page = &rendered.pages[0];
        let raster::PngRebuild {
            bytes,
            width,
            height,
            pixel_sha256,
        } = raster::encode_rgb(page.width, page.height, page.rgb)?;
        return Ok((
            AssetFormat::Png,
            bytes,
            ArtifactPlan::Png {
                width,
                height,
                pixel_sha256,
                impact: (format == AssetFormat::Jpeg).then_some(RasterImpact::Jpeg(rendered.jpeg)),
            },
        ));
    }
    let pdf = prepared.ok_or_else(|| {
        if format == AssetFormat::Tiff {
            Error::Link(
                "CLEAN_TIFF_RENDER_FAILED",
                "No complete image-only PDF was built for the TIFF page set",
            )
        } else {
            Error::Link(
                "CLEAN_SEQUENCE_RENDER_FAILED",
                "No complete image-only PDF was built for the ordered raster states",
            )
        }
    })?;
    if pdf.sha256 != source_sha256
        || pdf
            .staged_sha256
            .as_ref()
            .is_some_and(|sha256| sha256 != &digest(&packet))
    {
        return Err(Error::AssetIntegrity);
    }
    let plan = rendered
        .pages
        .iter()
        .map(|page| PagePixels {
            width: page.width,
            height: page.height,
            width_mpt: page.width * 750,
            height_mpt: page.height * 750,
            pixel_sha256: digest(page.rgb),
        })
        .collect::<Vec<_>>();
    let bytes = read_bounded(&pdf.destination, receipts::MAX_RASTER_BYTES)?;
    Ok((AssetFormat::Pdf, bytes, ArtifactPlan::RasterSequence(plan)))
}

fn verified_svg_render(
    prepared: Option<&PreparedCleanerRaster>,
    source_sha256: &str,
    viewport: svg::Viewport,
) -> Result<(Vec<u8>, ArtifactPlan)> {
    let incomplete = || {
        Error::Link(
            "CLEAN_SVG_RENDER_FAILED",
            "The complete verified SVG raster was unavailable",
        )
    };
    let prepared = prepared.ok_or_else(incomplete)?;
    if prepared.sha256 != source_sha256 {
        return Err(Error::AssetIntegrity);
    }
    let plan = read_bounded(
        prepared.plan.as_deref().ok_or_else(incomplete)?,
        receipts::MAX_PDF_PLAN_BYTES,
    )?;
    let [page]: [PagePixels; 1] = serde_json::from_slice(&plan).map_err(|_| incomplete())?;
    if (page.width, page.height) != (viewport.width, viewport.height)
        || (page.width_mpt, page.height_mpt) != (viewport.width * 750, viewport.height * 750)
    {
        return Err(incomplete());
    }
    let bytes = read_bounded(&prepared.destination, receipts::MAX_RASTER_BYTES)?;
    Ok((
        bytes,
        ArtifactPlan::Png {
            width: page.width,
            height: page.height,
            pixel_sha256: page.pixel_sha256,
            impact: None,
        },
    ))
}

impl Project {
    pub(super) fn cleaner_input(
        &self,
        space: &Space,
        target: Uuid,
    ) -> Result<(Vec<SourceFile>, usize, CleanerOptions)> {
        let node = space.nodes.iter().find(|node| node.id == target &&
            matches!(&node.content, Content::Portal { type_id, schema_version: 1, .. } if type_id == METADATA_CLEANER))
            .ok_or(Error::Invalid("Choose a Metadata Cleaner object"))?;
        let document = workflow::Document::from_content(&node.content)?;
        let mode = document.cleaner_mode()?;
        let options = CleanerOptions {
            mode,
            zip_enabled: mode.versioned()
                && document.config["rebuildZipMembers"].as_bool() == Some(true),
            animation_enabled: mode.versioned()
                && document.config["preserveAnimation"].as_bool() == Some(true),
        };
        let (files, unavailable) = self.privacy_linked_inputs(space, target)?;
        Ok((files, unavailable, options))
    }

    pub(super) fn privacy_linked_inputs(
        &self,
        space: &Space,
        target: Uuid,
    ) -> Result<(Vec<SourceFile>, usize)> {
        let mut known = HashSet::new();
        let mut result = Vec::new();
        let mut unavailable = 0;
        for input in space.links.iter().filter(|link| {
            link.target.node_id == target
                && link.target.port_id == "files"
                && matches!(
                    link.data_type,
                    DataType::FileCollection | DataType::ImageCollection
                )
        }) {
            let (source, link) = linked_source(space, target, input.id)?;
            let collection = LinkedCollection::from_link(self, space, source, link)?;
            unavailable += collection.unavailable_count();
            for file in collection.files(&self.connection, 0..collection.len())? {
                if known.insert(file.version_id()) {
                    if result.len() == 5000 {
                        return Err(Error::Limit);
                    }
                    result.push(file);
                }
            }
        }
        Ok((result, unavailable))
    }

    pub fn metadata_cleaner_status(&self, target: Uuid) -> Result<CleanerStatus> {
        let (space, _, _) = self.read_data_head()?;
        let (files, unavailable, options) = self.cleaner_input(&space, target)?;
        let last = self.cleaner_outputs.get(&target);
        let open_usd =
            crate::local_tool::executable("FORGE_METADATA_USD_PYTHON", "usd-python").is_some();
        let legacy_usdcat = !options.mode.versioned()
            && crate::local_tool::executable("FORGE_METADATA_USDCAT", "usdcat").is_some();
        let needs_open_usd = !open_usd
            && !legacy_usdcat
            && (files.iter().any(|file| {
                file.format() == Some(AssetFormat::Usd)
                    && (options.mode.versioned()
                        || !file.name().to_ascii_lowercase().ends_with(".usda"))
            }) || last.is_some_and(|batch| {
                batch
                    .report
                    .iter()
                    .any(|entry| entry.reason_code == Some("OPENUSD_COMPONENT_REQUIRED"))
            }));
        Ok(CleanerStatus {
            total: files.len() + unavailable,
            last: last.map(|batch| batch.summary.clone()),
            needs_open_usd,
            plan: options
                .mode
                .versioned()
                .then(|| preview::plan(&files, unavailable, options)),
        })
    }

    pub fn stage_cleaner_svg(
        &self,
        target: Uuid,
        version: Uuid,
        destination: &Path,
    ) -> Result<serde_json::Value> {
        let (space, _, _) = self.read_data_head()?;
        let (files, _, options) = self.cleaner_input(&space, target)?;
        if !options.mode.versioned() {
            return Err(unsupported());
        }
        let mut source = files
            .into_iter()
            .find(|file| file.version_id() == version)
            .ok_or(Error::Link(
                "SOURCE_CHANGED",
                "The connected SVG source changed",
            ))?;
        let format = source
            .format()
            .filter(|&format| svg::supported(format))
            .ok_or_else(unsupported)?;
        Ok(serde_json::to_value(svg::stage(
            self,
            &mut source,
            format,
            destination,
        )?)?)
    }

    pub fn stage_cleaner_tiff(
        &self,
        target: Uuid,
        version: Uuid,
        destination: &Path,
    ) -> Result<serde_json::Value> {
        let (space, _, _) = self.read_data_head()?;
        let (files, _, options) = self.cleaner_input(&space, target)?;
        if !options.mode.versioned() {
            return Err(unsupported());
        }
        let mut source = files
            .into_iter()
            .find(|file| file.version_id() == version && file.format() == Some(AssetFormat::Tiff))
            .ok_or(Error::Link(
                "SOURCE_CHANGED",
                "The connected TIFF source changed",
            ))?;
        Ok(serde_json::to_value(self.stage_privacy_document(
            &mut source,
            AssetFormat::Tiff,
            true,
            destination,
        )?)?)
    }

    pub fn stage_cleaner_raster_sequence(
        &self,
        target: Uuid,
        version: Uuid,
        destination: &Path,
    ) -> Result<serde_json::Value> {
        let (space, _, _) = self.read_data_head()?;
        let (files, _, options) = self.cleaner_input(&space, target)?;
        if !options.mode.versioned() {
            return Err(unsupported());
        }
        let mut source = files
            .into_iter()
            .find(|file| file.version_id() == version)
            .ok_or(Error::Link(
                "SOURCE_CHANGED",
                "The connected raster source changed",
            ))?;
        let format = source
            .format()
            .filter(|format| {
                *format == AssetFormat::Png || verified_raster_sequence_profile(*format)
            })
            .ok_or_else(unsupported)?;
        if options.animation_enabled && verified_animation_profile(format)
            || !sequence::source_supported(self, &source, format)
        {
            return Ok(serde_json::Value::Null);
        }
        let (bytes, identity) =
            SourceSnapshot::read(self, &mut source, sequence::MAX_SOURCE_BYTES, || Ok(()))?
                .into_parts();
        let Some(packet) = stage_sequence(format, &bytes)? else {
            return Ok(serde_json::Value::Null);
        };
        crate::assets::publish_export(destination, |output| Ok(output.write_all(&packet)?))?;
        Ok(
            serde_json::json!({ "format": format, "sha256": identity.sha256, "stagedSha256": digest(&packet), "rasterSequence": true }),
        )
    }

    pub fn stage_cleaner_document(
        &self,
        target: Uuid,
        version: Uuid,
        destination: &Path,
    ) -> Result<serde_json::Value> {
        let (space, _, _) = self.read_data_head()?;
        let (files, _, options) = self.cleaner_input(&space, target)?;
        if !options.mode.versioned() {
            return Err(unsupported());
        }
        let mut source = files
            .into_iter()
            .find(|file| file.version_id() == version)
            .ok_or(Error::Link(
                "SOURCE_CHANGED",
                "The connected document changed",
            ))?;
        match source.format() {
            Some(AssetFormat::Pdf) if self.current_verified_pdf_proof(&source)?.is_some() => {
                Ok(serde_json::json!({ "alreadyVerified": true }))
            }
            Some(AssetFormat::Pdf) => documents::stage_pdf(self, &mut source, destination),
            Some(format) if verified_document_profile(format) => {
                documents::stage(self, &mut source, format, destination)
            }
            _ => Err(unsupported()),
        }
    }

    pub fn stage_cleaner_archive(
        &self,
        target: Uuid,
        version: Uuid,
        destination: &Path,
    ) -> Result<serde_json::Value> {
        let (space, _, _) = self.read_data_head()?;
        let (files, _, options) = self.cleaner_input(&space, target)?;
        if !options.zip_enabled {
            return Err(archive::opt_in());
        }
        let mut source = files
            .into_iter()
            .find(|file| file.version_id() == version && file.format() == Some(AssetFormat::Zip))
            .ok_or(Error::Link("SOURCE_CHANGED", "The connected ZIP changed"))?;
        let (source, identity) =
            SourceSnapshot::read(self, &mut source, verified_archive::MAX_SOURCE, || Ok(()))?
                .into_parts();
        archive::stage(&source, &identity.sha256, destination)
    }

    pub fn run_metadata_cleaner(
        &mut self,
        target: Uuid,
        run: Uuid,
        prepared_rasters: Option<&BTreeMap<Uuid, PreparedCleanerRaster>>,
        observe: impl FnMut(u64, u64) -> Result<()>,
    ) -> Result<CleanerSummary> {
        self.run_metadata_cleaner_with_archives(target, run, prepared_rasters, None, observe)
    }

    pub fn run_metadata_cleaner_with_archives(
        &mut self,
        target: Uuid,
        run: Uuid,
        prepared_rasters: Option<&BTreeMap<Uuid, PreparedCleanerRaster>>,
        prepared_archives: Option<&BTreeMap<Uuid, PreparedCleanerArchive>>,
        mut observe: impl FnMut(u64, u64) -> Result<()>,
    ) -> Result<CleanerSummary> {
        let (space, _, _) = self.read_data_head()?;
        let (inputs, unavailable, options) = self.cleaner_input(&space, target)?;
        let mode = options.mode;
        let total = inputs.len() + unavailable;
        if total == 0 {
            self.cleaner_outputs.remove(&target);
            return Err(Error::Link(
                "WORKFLOW_INPUT_MISSING",
                "Connect a file or file collection first",
            ));
        }
        let mut batch = Batch {
            options,
            files: Vec::new(),
            report: Vec::new(),
            summary: CleanerSummary {
                id: run,
                mode,
                total,
                cleaned: 0,
                failed: 0,
                partial: 0,
            },
        };
        let total_units = total as u64 * 100;
        let mut budget = BatchBudget::new(MAX_FILE_BYTES, MAX_BATCH_BYTES);
        let mut media_budget = BatchBudget::new(MAX_SPACE_IMPORT_BYTES, MAX_SPACE_IMPORT_BYTES);
        let mut raster_budget =
            BatchBudget::new(receipts::MAX_RASTER_BYTES, receipts::MAX_RELEASE_BYTES);
        let mut verified = Vec::new();
        observe(0, total_units)?;
        for (index, source) in inputs.iter().enumerate() {
            let mut input = source.clone();
            let start = index as u64 * 100;
            let filename = match &input {
                SourceFile::Directory(file) => file
                    .relative_path
                    .last()
                    .map_or(input.name(), String::as_str),
                SourceFile::Managed(_) => input.name(),
            }
            .to_owned();
            let mut entry = Entry {
                name: if mode.versioned() {
                    format!("Source {}", index + 1)
                } else {
                    filename.clone()
                },
                format: input
                    .format()
                    .map(|format| format.suffix().into())
                    .unwrap_or_default(),
                state: CleanerEntryState::Failed,
                reason_code: None,
                detail: String::new(),
                removed: BTreeMap::new(),
                policy: if mode.versioned() {
                    receipts::POLICY_ID
                } else {
                    "Legacy format adapter"
                },
                expected: mode
                    .versioned()
                    .then(|| preview::planned_impact(input.format(), options))
                    .flatten(),
                verified_output: None,
                verified_animation: false,
                verified_states: None,
                jpeg: None,
                private_output: false,
                skipped: BTreeMap::new(),
            };
            let result = (|| -> Result<Option<CleanedFile>> {
                let format = input.format().ok_or_else(unsupported)?;
                if !mode.versioned() && self.is_verified_privacy_version(input.version_id()) {
                    return Err(receipts::rejected(
                        "A legacy cleaning adapter cannot republish a verified privacy output",
                    ));
                }
                if mode.versioned() {
                    let zip_input = format == AssetFormat::Zip;
                    if zip_input {
                        entry.policy = receipts::producer_policy(AssetFormat::Zip).0;
                        if !options.zip_enabled {
                            return Err(archive::opt_in());
                        }
                    } else if verified_av_profile(format) {
                        entry.policy = receipts::producer_policy(AssetFormat::Wav).0;
                    } else if verified_static_scene_profile(format) {
                        entry.policy = receipts::producer_policy(AssetFormat::Glb).0;
                    }
                    let limit = raster_budget.next_limit().min(if zip_input {
                        verified_archive::MAX_SOURCE
                    } else {
                        leaf_limit(format).ok_or_else(unsupported)?
                    });
                    let verified_pdf = self.current_verified_pdf_proof(&input)?;
                    let (source, identity) = SourceSnapshot::read(self, &mut input, limit, || {
                        observe(start, total_units)
                    })?
                    .into_parts();
                    raster_budget.charge(source.len() as u64)?;
                    observe(start + 25, total_units)?;
                    if let Some(proof) = verified_pdf {
                        let asset = output_asset(index, AssetFormat::Pdf, &source);
                        let mut handle = ephemeral()?;
                        handle.write_all(&source)?;
                        handle.rewind()?;
                        verified.push(Receipt::verified(target, run, identity, &asset, proof));
                        entry.state = CleanerEntryState::Cleaned;
                        entry.verified_output = Some(AssetFormat::Pdf);
                        entry.detail = "Preserved the independently verified image-only PDF and its exact pixels.".into();
                        return Ok(Some(CleanedFile { asset, handle }));
                    }
                    if zip_input {
                        let prepared =
                            prepared_archives.and_then(|files| files.get(&identity.version_id));
                        let archive::ArchiveResult {
                            child,
                            skipped,
                            folded_obj_resources,
                        } = archive::rebuild(&source, &identity.sha256, mode, prepared, || {
                            observe(start + 25, total_units)
                        })?;
                        entry.skipped = skipped;
                        let partial = !entry.skipped.is_empty();
                        entry.state = if partial {
                            CleanerEntryState::Partial
                        } else {
                            CleanerEntryState::Cleaned
                        };
                        entry.detail = if partial {
                            "The supported members were rebuilt. Skipped members block publication of this input batch."
                        } else {
                            "Rebuilt every supported member and verified the new ZIP. It uses neutral names and excludes the original archive properties."
                        }.into();
                        if folded_obj_resources > 0 {
                            entry.detail.push_str(" Verified OBJ materials and diffuse textures were incorporated into GLB.");
                        }
                        let Some(child) = child else {
                            return Ok(None);
                        };
                        let plan = child.members.ok_or_else(malformed)?.plan()?;
                        let asset = output_asset(index, AssetFormat::Zip, &child.bytes);
                        let (handle, proof) = verify_artifact(
                            &asset,
                            &child.bytes,
                            ArtifactPlan::Zip(plan),
                            &mut || observe(start + 80, total_units),
                        )?;
                        if partial {
                            entry.private_output = true;
                        } else {
                            entry.verified_output = Some(AssetFormat::Zip);
                            verified.push(Receipt::verified(target, run, identity, &asset, proof));
                        }
                        return Ok(Some(CleanedFile { asset, handle }));
                    }
                    let prepared =
                        prepared_rasters.and_then(|files| files.get(&identity.version_id));
                    let (output_format, bytes, plan) = rebuild_leaf(
                        format,
                        &source,
                        &identity.sha256,
                        prepared,
                        options,
                        &mut || observe(start + 25, total_units),
                    )?;
                    let states = match &plan {
                        ArtifactPlan::RasterSequence(pages) => Some(pages.len()),
                        ArtifactPlan::Apng { states, .. } => Some(*states),
                        _ => None,
                    };
                    let animation = matches!(&plan, ArtifactPlan::Apng { .. });
                    let impact = match &plan {
                        ArtifactPlan::Png { impact, .. } => *impact,
                        _ => None,
                    };
                    let mut asset = output_asset(index, output_format, &bytes);
                    if animation {
                        asset.name = format!("file-{:04}.apng", index + 1);
                    }
                    let (handle, proof) = verify_artifact(&asset, &bytes, plan, &mut || {
                        observe(start + 80, total_units)
                    })?;
                    verified.push(Receipt::verified(target, run, identity, &asset, proof));
                    entry.state = CleanerEntryState::Cleaned;
                    entry.verified_output = Some(output_format);
                    entry.verified_states = states;
                    entry.verified_animation = animation;
                    if let Some(RasterImpact::Jpeg(jpeg)) = impact {
                        entry.jpeg = Some(jpeg);
                    }
                    if animation {
                        entry.policy = receipts::ANIMATION_POLICY_ID;
                    }
                    if matches!(
                        format,
                        AssetFormat::Gif | AssetFormat::Png | AssetFormat::Webp
                    ) {
                        entry.expected = Some(if animation {
                            preview::VERIFIED_ANIMATION
                        } else if states.is_some() {
                            preview::ANIMATION_PDF
                        } else {
                            preview::STILL_RASTER
                        });
                    }
                    entry.detail = match impact {
                        Some(RasterImpact::ToneMapped(transfer)) =>
                        format!(
                            "Tone-mapped 10-bit {transfer} HDR to 8-bit sRGB PNG. Highlights and wide-gamut colors can change. Container metadata was excluded."
                        ),
                        Some(RasterImpact::Jpeg(jpeg)) if jpeg.gain_map =>
                            "Rebuilt the SDR base as sRGB PNG. The HDR gain map and alternate HDR rendition were excluded.".into(),
                        _ => match format {
                        AssetFormat::Fbx => "Rebuilt the supported static FBX scene as GLB. Local transforms, geometry and supported vertex attributes were verified.",
                        AssetFormat::Usd => "Rebuilt the supported single-layer USD scene as GLB. Local transforms, geometry and supported vertex attributes were verified. The source layer and package were excluded.",
                        AssetFormat::Obj => "Rebuilt the supported OBJ polygons as self-contained GLB. Source comments, labels and unreferenced geometry data were excluded.",
                        AssetFormat::Gltf | AssetFormat::Glb => "Rebuilt the static mesh, scene graph and opaque textures as a self-contained GLB. Names, extras and unused binary bytes were excluded.",
                        AssetFormat::Pdf => "Rebuilt the visible pages as image-only PDF. The text layer, editable objects and attachments were excluded.",
                        AssetFormat::Docx | AssetFormat::Xlsx | AssetFormat::Pptx | AssetFormat::Odt => "Rebuilt the supported visible Office pages as image-only PDF. Editable content, review data and package members were excluded.",
                        AssetFormat::Txt | AssetFormat::Md | AssetFormat::Csv | AssetFormat::Tsv | AssetFormat::Json => "Rendered the decoded text literally as image-only PDF. The output has no selectable text or active content.",
                        AssetFormat::Tiff if output_format == AssetFormat::Pdf => "Rebuilt all supported TIFF pages as an image-only PDF.",
                        AssetFormat::Gif | AssetFormat::Png | AssetFormat::Webp if animation => "Rebuilt each visible state as an opaque APNG. Timing, full play count and any separate poster were verified.",
                        AssetFormat::Gif | AssetFormat::Png | AssetFormat::Webp if states.is_some() => "Rebuilt every displayed state in order as an image-only PDF. Playback timing and looping were discarded.",
                        AssetFormat::Psd | AssetFormat::Psb => "Rebuilt the saved composite as opaque PNG on white. Editable layers, resources, masks and smart objects were excluded.",
                        AssetFormat::Exr => "Rebuilt one supported linear Rec.709 RGB image as SDR PNG. Values outside the SDR range were clipped. Source attributes and embedded previews were excluded.",
                        AssetFormat::Raw => "Developed the primary sensor image to SDR PNG. Large images may be reduced. Sensor values, previews and camera tags were excluded.",
                        AssetFormat::Heic | AssetFormat::Avif => "Rebuilt the supported opaque SDR picture as PNG. Container metadata and original coded data were excluded.",
                        _ if output_format == AssetFormat::Wav => "Rebuilt the complete mono or stereo audio as PCM WAVE. Container metadata and attached covers were excluded. The audible content is preserved.",
                        _ if output_format == AssetFormat::Mkv => "Rebuilt the supported SDR picture and sound as FFV1 and PCM Matroska. Every frame and audio sample was verified. Container metadata, chapters and approved auxiliary tracks were excluded.",
                        _ => "Rebuilt the visible image from opaque RGB pixels.",
                    }.into(),
                    };
                    return Ok(Some(CleanedFile { asset, handle }));
                }
                let adapter = CleanerAdapter::for_format(format).ok_or_else(unsupported)?;
                let mut handle = ephemeral()?;
                let (bytes, sha256, removed) = if adapter == CleanerAdapter::MediaRemux {
                    let length = input.bytes();
                    if !media_budget.allows(length) {
                        return Err(Error::Link(
                            "CLEAN_SIZE_LIMIT",
                            "Media inputs exceed the Metadata Cleaner batch limit of 10 GiB",
                        ));
                    }
                    let scratch = Scratch::empty(&filename)?;
                    let mut file = NativeFile::create(&scratch.file)?;
                    SourceSnapshot::copy(
                        self,
                        &mut input,
                        &mut file,
                        media_budget.next_limit(),
                        || observe(start, total_units),
                    )?;
                    drop(file);
                    media_budget.charge(length)?;
                    observe(start + 25, total_units)?;
                    media::remux(format, &scratch, mode, &mut handle, &mut || {
                        observe(start + 25, total_units)
                    })?
                } else {
                    if !budget.allows(input.bytes()) {
                        return Err(Error::Limit);
                    }
                    let (bytes, identity) =
                        SourceSnapshot::read(self, &mut input, budget.next_limit(), || {
                            observe(start, total_units)
                        })?
                        .into_parts();
                    budget.charge(bytes.len() as u64)?;
                    observe(start + 25, total_units)?;
                    let (cleaned, removed) = if adapter == CleanerAdapter::PdfRender {
                        let pdf = prepared_rasters
                            .and_then(|pdfs| pdfs.get(&identity.version_id))
                            .ok_or(Error::Link(
                                "CLEAN_PDF_RENDER_FAILED",
                                "No complete visible-page render was available for this PDF.",
                            ))?;
                        if pdf.sha256 != identity.sha256 {
                            return Err(Error::AssetIntegrity);
                        }
                        let mut raster = Vec::new();
                        NativeFile::open(&pdf.destination)?
                            .take(MAX_FILE_BYTES + 1)
                            .read_to_end(&mut raster)?;
                        if raster.len() as u64 > MAX_FILE_BYTES {
                            return Err(Error::Limit);
                        }
                        let (output, mut removed) = containers::pdf(&raster, mode)?;
                        note(
                            &mut removed,
                            "PDF hidden content, layers, attachments and original rendering resources",
                        );
                        (output, removed)
                    } else {
                        clean(format, &filename, bytes, mode)?
                    };
                    if cleaned.len() as u64 > MAX_FILE_BYTES {
                        return Err(Error::Limit);
                    }
                    handle.write_all(&cleaned)?;
                    (cleaned.len() as u64, digest(&cleaned), removed)
                };
                observe(start + 85, total_units)?;
                let asset = AssetRef {
                    asset_id: Uuid::new_v4(),
                    version_id: Uuid::new_v4(),
                    name: filename.clone(),
                    format,
                    bytes,
                    sha256,
                };
                handle.rewind()?;
                entry.state = if adapter == CleanerAdapter::Unchanged {
                    CleanerEntryState::Unchanged
                } else if removed.is_empty() {
                    CleanerEntryState::NoRemovableMetadata
                } else {
                    CleanerEntryState::Cleaned
                };
                entry.removed = removed;
                entry.detail = if mode.full() {
                    match format {
                        AssetFormat::Raw | AssetFormat::Tiff | AssetFormat::Heic => "ExifTool removes writable groups. Structural and read-only tags may remain.",
                        AssetFormat::Abc => "Ogawa archive properties were scrubbed. Object metadata required by Alembic readers remains.",
                        AssetFormat::Gltf | AssetFormat::Glb => "Optional names and application metadata were scrubbed. Resource references and unrecognized extensions are retained.",
                        AssetFormat::Psd => "The visible merged image is retained. Layers and embedded smart objects are removed.",
                        _ => "",
                    }
                } else { match format {
                    AssetFormat::Raw => "Sensor calibration, camera identity, and proprietary MakerNotes are retained.",
                    AssetFormat::Tiff | AssetFormat::Heic => "Image layout, orientation and color information are retained.",
                    AssetFormat::Psd => "The visible merged image is retained. Layers and embedded smart objects are removed.",
                    AssetFormat::Gltf | AssetFormat::Glb => "Scene data and resource references are retained. Embedded binary resources are kept intact.",
                    AssetFormat::Fbx => "Scene connections, objects and animation are retained.",
                    AssetFormat::Usd => "Scene composition and resource references are retained.",
                    AssetFormat::Abc => "Archive-level metadata was checked. Schema, object metadata and samples are retained.",
                    _ => "",
                }}.into();
                Ok(Some(CleanedFile { asset, handle }))
            })();
            match result {
                Ok(file) => {
                    batch.files.extend(file);
                    if matches!(entry.state, CleanerEntryState::Partial) {
                        batch.summary.partial += 1;
                        batch.summary.failed += 1;
                    } else {
                        batch.summary.cleaned += 1;
                    }
                }
                Err(error) => {
                    if matches!(error, Error::AnalysisCanceled | Error::ImportCanceled) {
                        return Err(error);
                    }
                    entry.state = match error {
                        Error::Limit | Error::Link("CLEAN_SIZE_LIMIT", _) => {
                            CleanerEntryState::Limit
                        }
                        Error::Link(
                            "CLEAN_FORMAT_UNAVAILABLE"
                            | "OPENUSD_COMPONENT_REQUIRED"
                            | "CLEAN_SCENE_UNSUPPORTED"
                            | "CLEAN_OBJ_UNSUPPORTED"
                            | "CLEAN_OBJ_MATERIAL_UNSUPPORTED"
                            | "CLEAN_FBX_UNSUPPORTED"
                            | "CLEAN_AV_UNSUPPORTED"
                            | "CLEAN_ZIP_UNSUPPORTED_MEMBER"
                            | "REDACTION_OFFICE_UNSUPPORTED"
                            | "SVG_RENDER_UNSUPPORTED",
                            _,
                        ) => CleanerEntryState::Unsupported,
                        _ => CleanerEntryState::Failed,
                    };
                    entry.reason_code = Some(error.code());
                    entry.detail = match &error {
                        Error::Io(_) | Error::Db(_) | Error::Json(_) | Error::DirectoryIo(_, _) => {
                            "The file or its temporary output could not be processed.".into()
                        }
                        _ => error.to_string(),
                    };
                    batch.summary.failed += 1;
                }
            }
            batch.report.push(entry);
            observe(start + 100, total_units)?;
        }
        if unavailable > 0 {
            batch.report.push(Entry {
                name: String::new(),
                format: String::new(),
                state: CleanerEntryState::Unavailable,
                reason_code: Some("ASSET_UNAVAILABLE"),
                detail: format!("{unavailable} source files could not be read"),
                removed: BTreeMap::new(),
                policy: if mode.versioned() {
                    receipts::POLICY_ID
                } else {
                    "Legacy format adapter"
                },
                expected: None,
                verified_output: None,
                verified_animation: false,
                verified_states: None,
                jpeg: None,
                private_output: false,
                skipped: BTreeMap::new(),
            });
            batch.summary.failed += unavailable;
        }
        let (current, _, _) = self.read_data_head()?;
        let (files, absent, current_options) = self.cleaner_input(&current, target)?;
        if current_options != options
            || absent != unavailable
            || files.len() != inputs.len()
            || files.iter().zip(&inputs).any(|(a, b)| !a.same_version(b))
        {
            return Err(Error::Link(
                "SOURCE_CHANGED",
                "The connected files changed during cleaning",
            ));
        }
        observe(total_units, total_units)?;
        let summary = batch.summary.clone();
        receipts::replace_batch(&self.connection, target, &verified)?;
        self.cleaner_outputs.retain(|id, _| {
            current.nodes.iter().any(|node| node.id == *id &&
            matches!(&node.content, Content::Portal { type_id, .. } if type_id == METADATA_CLEANER))
        });
        self.cleaner_outputs.insert(target, batch);
        Ok(summary)
    }

    pub(super) fn cleaner_assets(&self, target: Uuid) -> Vec<AssetRef> {
        self.cleaner_outputs
            .get(&target)
            .map_or_else(Vec::new, |batch| {
                batch.files.iter().map(|file| file.asset.clone()).collect()
            })
    }

    pub(super) fn is_privacy_asset(&self, asset: &AssetRef) -> bool {
        self.redaction_has_version(asset.version_id)
            || self.semantic_has_version(asset.version_id)
            || self
                .cleaner_outputs
                .values()
                .any(|batch| batch.files.iter().any(|file| &file.asset == asset))
    }

    pub(super) fn is_verified_privacy_version(&self, version: Uuid) -> bool {
        self.redaction_has_version(version)
            || self.semantic_has_version(version)
            || self.cleaner_outputs.values().any(|batch| {
                batch.summary.mode.versioned()
                    && batch
                        .files
                        .iter()
                        .any(|file| file.asset.version_id == version)
            })
    }

    pub(super) fn complete_cleaner_batch(
        &self,
        target: Uuid,
        id: Uuid,
    ) -> Option<(CleanerOptions, Vec<AssetRef>)> {
        let batch = self.cleaner_outputs.get(&target)?;
        (batch.summary.id == id
            && batch.summary.failed == 0
            && batch.summary.mode.versioned()
            && batch.summary.total == batch.files.len())
        .then(|| {
            (
                batch.options,
                batch.files.iter().map(|file| file.asset.clone()).collect(),
            )
        })
    }

    pub(super) fn open_cleaner_asset(&self, asset: &AssetRef) -> Result<Option<NativeFile>> {
        let Some(record) = self
            .cleaner_outputs
            .values()
            .flat_map(|batch| &batch.files)
            .find(|file| &file.asset == asset)
        else {
            return Ok(None);
        };
        let mut handle = record.handle.try_clone()?;
        handle.rewind()?;
        Ok(Some(handle))
    }

    pub(super) fn cleaner_table(&self, target: Uuid, versioned: bool) -> (Vec<[String; 5]>, bool) {
        let mut rows = Vec::new();
        let mut public = versioned;
        if let Some(batch) = self.cleaner_outputs.get(&target) {
            public |= batch.summary.mode.versioned();
            if public && !batch.summary.mode.versioned() {
                return (rows, public);
            }
            for (index, item) in batch.report.iter().enumerate() {
                let number = (index + 1).to_string();
                let mut add = |group: &str, field: &str, value: &str| {
                    rows.push([
                        number.clone(),
                        group.into(),
                        field.into(),
                        value.into(),
                        if public {
                            "Derived"
                        } else {
                            "Metadata Cleaner"
                        }
                        .into(),
                    ]);
                };
                add("File", "Name", &item.name);
                add("File", "Format", &item.format);
                add("File", "Mode", batch.summary.mode.label());
                add("File", "Status", item.state.label());
                add(
                    "Result",
                    "Policy",
                    if public {
                        receipts::public_policy_label(item.policy)
                    } else {
                        item.policy
                    },
                );
                add("Result", "Execution", item.state.execution());
                add(
                    "Result",
                    "Coverage",
                    match item.verified_output {
                        Some(_) if item.verified_animation => {
                            "Complete for the verified animation profile"
                        }
                        Some(AssetFormat::Glb) => "Complete for the verified scene profile",
                        Some(AssetFormat::Wav | AssetFormat::Mkv) => {
                            "Complete for the verified media profile"
                        }
                        Some(AssetFormat::Zip) => "Complete for the verified ZIP profile",
                        Some(_) => "Complete for the verified raster profile",
                        None => item.state.coverage().label(),
                    },
                );
                add(
                    "Result",
                    "Independent verification",
                    match (item.verified_output, item.private_output) {
                        (Some(_), _) => "Passed",
                        (_, true) => "Sanitized subset only",
                        _ => "Not run",
                    },
                );
                if let Some(output) = item.verified_output {
                    add(
                        "Result",
                        "Output format",
                        if item.verified_animation {
                            "apng"
                        } else {
                            output.suffix()
                        },
                    );
                }
                if let Some(states) = item.verified_states {
                    add("Result", "Verified pages or states", &states.to_string());
                }
                if let Some(jpeg) = item.jpeg {
                    add(
                        "Render",
                        "EXIF orientation",
                        if jpeg.orientation_applied {
                            "Applied to the output pixels"
                        } else {
                            "Decoded pixel layout preserved"
                        },
                    );
                    add(
                        "Render",
                        "ICC color profile",
                        if jpeg.icc_converted {
                            "Embedded RGB profile converted to sRGB pixels. The source ICC profile was discarded."
                        } else {
                            "No embedded ICC profile was used"
                        },
                    );
                }
                if item.private_output {
                    add("Result", "Private partial output", "zip");
                }
                if let Some(impact) = item.expected {
                    add(
                        "Comparison",
                        "Original → Planned output",
                        &format!("{} → {}", item.format, impact.output),
                    );
                    if item.verified_output.is_some() || item.private_output {
                        add("Output excludes", "Rebuilt representation", impact.excluded);
                        add("Preserved", "Rebuilt representation", impact.preserved);
                        add(
                            "Warnings",
                            "Original signatures",
                            preview::SIGNATURE_WARNING,
                        );
                    }
                    add("Not assessed", "Content privacy", preview::CONTENT_SCOPE);
                }
                for (reason, count) in &item.skipped {
                    add("Skipped ZIP members", reason, &count.to_string());
                }
                if let Some(reason_code) = item.reason_code {
                    add("Result", "Reason code", reason_code);
                }
                if !item.detail.is_empty() {
                    add("File", "Detail", &item.detail);
                }
                for (field, occurrences) in &item.removed {
                    add("Removed", field, &occurrences.to_string());
                }
            }
        }
        (rows, public)
    }
}

pub(super) fn read_bounded(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    let file = crate::assets::open_source(path)?;
    if file.metadata()?.len() > limit {
        return Err(Error::Limit);
    }
    file.take(limit + 1).read_to_end(&mut data)?;
    if data.len() as u64 > limit {
        return Err(Error::Limit);
    }
    Ok(data)
}

pub(super) fn ephemeral() -> Result<NativeFile> {
    let directory = crate::local_tool::private_work_root()?.unwrap_or_else(std::env::temp_dir);
    let path = directory.join(format!("result-{}", Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.read(true).write(true).create_new(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_TEMPORARY, FILE_FLAG_DELETE_ON_CLOSE,
        };
        options
            .attributes(FILE_ATTRIBUTE_TEMPORARY)
            .custom_flags(FILE_FLAG_DELETE_ON_CLOSE);
    }
    let file = options.open(&path)?;
    #[cfg(not(windows))]
    std::fs::remove_file(&path)?;
    Ok(file)
}

fn clean(format: AssetFormat, name: &str, bytes: Vec<u8>, mode: CleanerMode) -> Result<Cleaned> {
    use CleanerAdapter::*;

    let adapter = CleanerAdapter::for_format(format).ok_or_else(unsupported)?;
    if matches!(adapter, Jpeg | Png | Webp)
        && let Some(cropped) = photo_crop::apply(format, name, &bytes, mode)?
    {
        return Ok(cropped);
    }
    match adapter {
        Jpeg => images::jpeg(&bytes, mode),
        Png => images::png(&bytes, mode),
        Webp => images::webp(&bytes, mode),
        Gif => images::gif(&bytes, mode),
        ExifToolImage => camera::clean(format, name, bytes, mode),
        PhotoshopComposite => camera::psd(&bytes, mode),
        Wave => media::wav(&bytes, mode),
        Flac => media::flac(&bytes, mode),
        ZipPackage => containers::zip(format, &bytes, mode),
        Svg => containers::svg(format, &bytes, mode),
        Scene => models::clean(format, name, bytes, mode),
        Markdown => markdown(bytes, mode),
        Unchanged => {
            if bytes.contains(&0)
                && !(bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]))
            {
                return Err(malformed());
            }
            Ok((bytes, Removed::new()))
        }
        PdfRender | MediaRemux => Err(unsupported()),
    }
}

fn markdown(bytes: Vec<u8>, mode: CleanerMode) -> Result<Cleaned> {
    let (mut bytes, mut removed) = markdown_front_matter(bytes)?;
    if mode.full() {
        // Inline HTML comments outside fenced or indented code are not part of rendered Markdown.
        let text = std::str::from_utf8(&bytes).map_err(|_| unsupported())?;
        let mut out = String::with_capacity(text.len());
        let mut comment = false;
        let mut fence: Option<(u8, usize)> = None;
        for line in text.split_inclusive('\n') {
            let trimmed = line.trim_start_matches(' ');
            let indent = line.len() - trimmed.len();
            let marker = trimmed.as_bytes().first().copied();
            let run = trimmed.bytes().take_while(|ch| Some(*ch) == marker).count();
            if !comment && indent < 4 && run >= 3 && matches!(marker, Some(b'`' | b'~')) {
                if fence.is_none() {
                    fence = marker.map(|marker| (marker, run));
                    out.push_str(line);
                    continue;
                }
                if fence.is_some_and(|(start, len)| Some(start) == marker && run >= len)
                    && trimmed[run..].trim().is_empty()
                {
                    fence = None;
                    out.push_str(line);
                    continue;
                }
            }
            if !comment
                && (fence.is_some() || indent >= 4 || line.starts_with('\t') || line.contains('`'))
            {
                out.push_str(line);
                continue;
            }
            let mut part = line;
            loop {
                if comment {
                    let Some(end) = part.find("-->") else { break };
                    part = &part[end + 3..];
                    comment = false;
                } else if let Some(start) = part.find("<!--") {
                    out.push_str(&part[..start]);
                    part = &part[start + 4..];
                    note(&mut removed, "Markdown HTML comment");
                    comment = true;
                } else {
                    out.push_str(part);
                    break;
                }
            }
        }
        bytes = out.into_bytes();
    }
    Ok((bytes, removed))
}

fn markdown_front_matter(mut bytes: Vec<u8>) -> Result<Cleaned> {
    if bytes.contains(&0) {
        return Err(unsupported());
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| unsupported())?;
    let start = if text.starts_with('\u{feff}') {
        '\u{feff}'.len_utf8()
    } else {
        0
    };
    let mut lines = text[start..].split_inclusive('\n');
    let first = lines.next().unwrap_or_default();
    let marker = first.trim_end_matches(['\r', '\n']);
    let mut removed = Removed::new();
    if !matches!(marker, "---" | "+++") {
        return Ok((bytes, removed));
    }
    let mut end = start + first.len();
    let mut properties = false;
    for line in lines {
        end += line.len();
        let line = line.trim_end_matches(['\r', '\n']);
        if line == marker || marker == "---" && line == "..." {
            if properties {
                bytes.drain(start..end);
                note(&mut removed, "Markdown front matter");
            }
            break;
        }
        if !line.is_empty() && !line.starts_with(char::is_whitespace) {
            properties |= line
                .split_once(if marker == "---" { ':' } else { '=' })
                .is_some_and(|(key, _)| {
                    !key.trim().is_empty()
                        && key
                            .chars()
                            .all(|ch| ch.is_alphanumeric() || matches!(ch, '-' | '_' | ' '))
                });
        }
    }
    Ok((bytes, removed))
}
