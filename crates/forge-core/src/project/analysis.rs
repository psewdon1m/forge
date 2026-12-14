use base64::{Engine, engine::general_purpose::STANDARD};
use image::{DynamicImage, RgbaImage};
use serde::{Deserialize, Serialize};

use super::*;
use crate::{
    assets::MAX_FILE_BYTES,
    data_links::PALETTE,
    palette::{self, Histogram, Swatch},
};

mod comparison;
pub(super) mod document_text;
mod metadata;
mod records;
mod text_diff;

pub use self::comparison::{ComparisonMediaSelection, ComparisonRequest, ComparisonSide};
pub use self::metadata::{MetadataComparisonSide, MetadataRequest, MetadataSummary};
use self::records::{AnalysisKind, AnalysisRecords};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PaletteRequest {
    pub operation_id: Uuid,
    pub base_revision: i64,
    pub target_id: Uuid,
    pub colors: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<PaletteFrame>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PaletteFrame {
    pub version_id: Uuid,
    pub time_us: u64,
    pub width: u32,
    pub height: u32,
    pub rgba: String,
}

impl PaletteFrame {
    fn image(&self, asset: &AssetRef) -> Result<DynamicImage> {
        if self.version_id != asset.version_id {
            return Err(Error::Link("SOURCE_CHANGED", "The connected video changed"));
        }
        let invalid = || Error::Invalid("Invalid video frame pixels");
        if !(1..=256).contains(&self.width) || !(1..=256).contains(&self.height) {
            return Err(invalid());
        }
        let expected = (self.width * self.height * 4) as usize;
        if self.rgba.len() != expected.div_ceil(3) * 4 {
            return Err(invalid());
        }
        let bytes = STANDARD.decode(&self.rgba).map_err(|_| invalid())?;
        if bytes.len() != expected {
            return Err(invalid());
        }
        RgbaImage::from_raw(self.width, self.height, bytes)
            .map(DynamicImage::ImageRgba8)
            .ok_or_else(invalid)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AnalysisPhase {
    Working,
    Committing,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct AnalysisSource {
    link_id: Uuid,
    node_id: Uuid,
    port_id: String,
    contract_version: u32,
    revision: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Provenance {
    id: Uuid,
    source: AnalysisSource,
    project_revision: i64,
    calculated_at: String,
    algorithm: String,
    result_digest: String,
}

impl Provenance {
    fn new(
        db: &Connection,
        id: Uuid,
        source: AnalysisSource,
        project_revision: i64,
        algorithm: &str,
        result: &[u8],
    ) -> Result<Self> {
        Ok(Self {
            id,
            source,
            project_revision,
            calculated_at: database_time(db)?,
            algorithm: algorithm.into(),
            result_digest: digest(result),
        })
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteSummary {
    #[serde(flatten)]
    provenance: Provenance,
    colors: u8,
    pub(super) aggregate: Vec<Swatch>,
    item_count: usize,
    transparent_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    frame_time_us: Option<u64>,
    #[serde(default, skip_serializing_if = "super::sources::is_zero")]
    skipped_videos: usize,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PaletteFile {
    asset: SourceFile,
    swatches: Vec<Swatch>,
}

#[derive(Serialize, Deserialize)]
struct PaletteResult {
    aggregate: Vec<Swatch>,
    files: Vec<PaletteFile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    frame_time_us: Option<u64>,
    #[serde(default, skip_serializing_if = "super::sources::is_zero")]
    skipped_videos: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PalettePage {
    pub total: usize,
    pub next_offset: Option<usize>,
    files: Vec<PaletteFile>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisHistoryItem<T> {
    cursor: i64,
    summary: T,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisStatus<T> {
    pub state: &'static str,
    pub message: Option<String>,
    pub checked_at: String,
    pub latest: Option<T>,
}

pub type PaletteStatus = AnalysisStatus<PaletteSummary>;

impl PaletteSummary {
    pub(super) fn model_material(&self) -> Result<(Uuid, String, String, String)> {
        let body = serde_json::to_string(
            &serde_json::json!({ "swatches": self.aggregate, "itemCount": self.item_count }),
        )?;
        Ok((
            self.provenance.id,
            self.provenance.result_digest.clone(),
            self.provenance.algorithm.clone(),
            body,
        ))
    }
}

fn analysis_status<T, S>(
    db: &Connection,
    input: Result<S>,
    latest: Option<T>,
    is_current: impl FnOnce(&S, &T) -> bool,
    connect_message: &str,
) -> Result<AnalysisStatus<T>> {
    let (state, message) = match (input, &latest) {
        (Ok(source), Some(record)) => {
            if is_current(&source, record) {
                ("current", None)
            } else {
                ("stale", None)
            }
        }
        (Err(Error::Link("SOURCE_NOT_FOUND", _)), None) => {
            ("notCalculated", Some(connect_message.into()))
        }
        (Err(error), _) => ("sourceUnavailable", Some(error.to_string())),
        (Ok(_), None) => ("notCalculated", None),
    };
    Ok(AnalysisStatus {
        state,
        message,
        checked_at: database_time(db)?,
        latest,
    })
}

impl Project {
    pub fn run_palette(
        &self,
        request: &PaletteRequest,
        mut observe: impl FnMut(AnalysisPhase) -> Result<()>,
    ) -> Result<PaletteSummary> {
        if request.operation_id.is_nil() || !palette::valid_color_count(request.colors) {
            return Err(Error::Invalid(
                "Choose an even number of colors from 2 to 20 and a valid operation ID",
            ));
        }
        let records =
            AnalysisRecords::new(&self.connection, AnalysisKind::Palette, request.target_id);
        let fingerprint = digest(&encode(request)?);
        if let Some(summary) = records.replay(request.operation_id, &fingerprint)? {
            return Ok(summary);
        }
        observe(AnalysisPhase::Working)?;
        let (space, revision, _) = self.read_data_head()?;
        if revision != request.base_revision {
            return Err(Error::StaleRevision { current: revision });
        }
        let input = AnalysisInput::resolve(self, &space, request.target_id, AnalysisKind::Palette)?;
        if palette_colors(&space, request.target_id).is_some_and(|colors| colors != request.colors)
        {
            return Err(Error::Invalid("The Palette color count changed"));
        }
        let collection = input.palette_files(&self.connection)?;
        let mut frame_pixels = match (input.video_asset(), &request.frame) {
            (Some(asset), Some(frame)) => Some(frame.image(asset)?),
            (Some(_), None) => return Err(Error::Invalid("Choose a frame in the connected video")),
            (None, Some(_)) => {
                return Err(Error::Invalid("Connect one video file for frame analysis"));
            }
            (None, None) => None,
        };
        let frame_time_us = request.frame.as_ref().map(|frame| frame.time_us);
        let mut skipped_videos = match &input.collection {
            LinkedCollection::Managed(collection) => collection.skipped_videos(),
            LinkedCollection::Editor(_)
            | LinkedCollection::Directory(..)
            | LinkedCollection::Generated(_)
            | LinkedCollection::Live { .. } => 0,
        };
        let mut combined = Histogram::default();
        let mut files = Vec::with_capacity(collection.len());
        let mut transparent_count = 0;
        if !collection.is_empty() {
            let store = AssetStore::open(&self.root, &self.connection, false)
                .map_err(|_| Error::AssetIntegrity)?;
            let mut checkpoint = || observe(AnalysisPhase::Working);
            for mut asset in collection {
                checkpoint()?;
                let (image, profile) = if let Some(image) = frame_pixels.take() {
                    if let SourceFile::Managed(asset) = &asset {
                        store.check_blob(asset)?;
                    }
                    (image, palette::ColorSource::Png(palette::PngColor::Srgb))
                } else if let Some(format) = asset.format().filter(|format| is_video(*format)) {
                    let Some(image) =
                        pooled_palette_frame(self, &mut asset, format, &mut checkpoint)?
                    else {
                        skipped_videos += 1;
                        continue;
                    };
                    (image, palette::ColorSource::Png(palette::PngColor::Srgb))
                } else if let SourceFile::Managed(asset) = &asset {
                    store.analysis_image(asset, &mut checkpoint)?
                } else {
                    let format = asset.format().ok_or(Error::AssetUnavailable)?;
                    let mut bytes = Vec::new();
                    asset.verify(self, &mut bytes, MAX_FILE_BYTES, &mut checkpoint)?;
                    AssetStore::analysis_image_bytes(bytes, format, &mut checkpoint)?
                };
                let swatches = palette::image_palette(
                    image,
                    &profile,
                    request.colors,
                    &mut combined,
                    &mut checkpoint,
                )?;
                if swatches.is_empty() {
                    transparent_count += 1;
                }
                files.push(PaletteFile { asset, swatches });
            }
        }
        let result = PaletteResult {
            aggregate: combined.colors(request.colors),
            files,
            frame_time_us,
            skipped_videos,
        };
        let encoded = encode(&result)?;
        let summary = PaletteSummary {
            provenance: Provenance::new(
                &self.connection,
                request.operation_id,
                input.source,
                revision,
                palette::ALGORITHM,
                &encoded,
            )?,
            colors: request.colors,
            item_count: result.files.len(),
            aggregate: result.aggregate,
            transparent_count,
            frame_time_us,
            skipped_videos,
        };
        records.commit(
            &summary.provenance,
            &fingerprint,
            &summary,
            encoded,
            &mut observe,
        )?;
        Ok(summary)
    }

    pub fn palette_status(&self, target_id: Uuid) -> Result<PaletteStatus> {
        let (space, _, _) = self.read_data_head()?;
        self.palette_status_at(&space, target_id)
    }

    pub(super) fn palette_status_at(
        &self,
        space: &Space,
        target_id: Uuid,
    ) -> Result<PaletteStatus> {
        let kind = AnalysisKind::Palette;
        kind.check_target(space, target_id)?;
        let latest =
            AnalysisRecords::new(&self.connection, kind, target_id).latest::<PaletteSummary>()?;
        let input = AnalysisInput::resolve(self, space, target_id, kind).and_then(|input| {
            let video = input.video_asset().is_some();
            Ok((input.check_available(self)?, video))
        });
        let colors = palette_colors(space, target_id);
        analysis_status(
            &self.connection,
            input,
            latest,
            |(source, video), record| {
                &record.provenance.source == source
                    && *video == record.frame_time_us.is_some()
                    && record.provenance.algorithm == palette::ALGORITHM
                    && colors.is_none_or(|colors| colors == record.colors)
            },
            "Connect an image, video, or Gallery in Space.",
        )
    }

    pub fn palette_history(
        &self,
        target_id: Uuid,
        before: Option<i64>,
    ) -> Result<Vec<AnalysisHistoryItem<PaletteSummary>>> {
        let (space, _, _) = self.read_data_head()?;
        let kind = AnalysisKind::Palette;
        kind.check_target(&space, target_id)?;
        AnalysisRecords::new(&self.connection, kind, target_id).history(before)
    }

    pub fn palette_files(
        &self,
        target_id: Uuid,
        result_id: Uuid,
        offset: usize,
        limit: usize,
    ) -> Result<PalettePage> {
        let (space, _, _) = self.read_data_head()?;
        let kind = AnalysisKind::Palette;
        kind.check_target(&space, target_id)?;
        let result: PaletteResult =
            AnalysisRecords::new(&self.connection, kind, target_id).result(result_id)?;
        let total = result.files.len();
        let end = page_bounds(offset, limit, total)?;
        let files = result
            .files
            .into_iter()
            .skip(offset)
            .take(end - offset)
            .collect();
        Ok(PalettePage {
            total,
            next_offset: (end < total).then_some(end),
            files,
        })
    }
}

fn database_time(db: &Connection) -> Result<String> {
    Ok(
        db.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
            row.get(0)
        })?,
    )
}

fn palette_colors(space: &Space, target_id: Uuid) -> Option<u8> {
    space
        .nodes
        .iter()
        .find(|node| node.id == target_id)
        .and_then(|node| palette::configured_colors(&node.content))
}

fn pooled_palette_frame(
    project: &Project,
    source: &mut SourceFile,
    format: AssetFormat,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<Option<DynamicImage>> {
    use std::{fs::File, process::Stdio, time::Duration};

    use crate::local_tool::{Scratch, executable, run_raw};

    let Some(ffmpeg) = executable("FORGE_MEDIA_FFMPEG", "ffmpeg") else {
        return Ok(None);
    };
    let scratch = Scratch::new(source.name(), &[])?;
    source.verify(
        project,
        &mut File::create(&scratch.file)?,
        MAX_SPACE_IMPORT_BYTES,
        &mut *checkpoint,
    )?;
    let demuxer = if matches!(format, AssetFormat::Webm | AssetFormat::Mkv) {
        "matroska"
    } else {
        "mov"
    };
    let args = [
        "-hide_banner",
        "-v",
        "error",
        "-nostdin",
        "-max_alloc",
        "134217728",
        "-filter_threads",
        "1",
        "-protocol_whitelist",
        "fd,pipe",
        "-f",
        demuxer,
        "-threads",
        "2",
        "-max_pixels",
        "16777216",
        "-i",
        "fd:",
        "-map",
        "0:V:0",
        "-an",
        "-frames:v",
        "1",
        "-vf",
        "scale=256:256:force_original_aspect_ratio=decrease",
        "-c:v",
        "png",
        "-threads",
        "1",
        "-f",
        "image2pipe",
        "pipe:1",
    ];
    let frame = run_raw(
        &ffmpeg,
        &scratch.directory,
        &args,
        Stdio::from(File::open(&scratch.file)?),
        (Duration::from_secs(12), 1024 * 1024),
        checkpoint,
    )?;
    frame
        .map(|bytes| {
            image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)
                .map_err(|_| Error::AssetIntegrity)
        })
        .transpose()
}

struct AnalysisInput<'a> {
    source: AnalysisSource,
    collection: LinkedCollection<'a>,
}

impl<'a> AnalysisInput<'a> {
    fn resolve(
        project: &Project,
        space: &'a Space,
        target: Uuid,
        kind: AnalysisKind,
    ) -> Result<Self> {
        kind.check_target(space, target)?;
        let link = space
            .links
            .iter()
            .find(|link| link.target.node_id == target)
            .ok_or(Error::Link(
                "SOURCE_NOT_FOUND",
                "The connected file source is unavailable",
            ))?;
        let (node, link) = linked_source(space, target, link.id)?;
        let collection = LinkedCollection::from_link(project, space, node, link)?;
        let mut revision = collection.revision();
        if matches!(kind, AnalysisKind::Palette)
            && matches!(&node.content, Content::Portal { type_id, .. } if type_id == data_links::POOL)
        {
            revision = digest(format!("pool-visuals-v1:{revision}").as_bytes());
        }
        let source = AnalysisSource {
            link_id: link.id,
            node_id: node.id,
            port_id: link.source.port_id.clone(),
            contract_version: link.contract_version,
            revision,
        };
        Ok(Self { source, collection })
    }

    fn palette_files(&self, db: &Connection) -> Result<Vec<SourceFile>> {
        Ok(self
            .collection
            .files(db, 0..self.collection.len())?
            .into_iter()
            .filter(|file| {
                file.format()
                    .is_some_and(|format| is_image(format) || is_video(format))
            })
            .collect())
    }

    fn video_asset(&self) -> Option<&AssetRef> {
        match &self.collection {
            LinkedCollection::Managed(ManagedCollection::File(asset)) if is_video(asset.format) => {
                Some(asset)
            }
            _ => None,
        }
    }

    fn check_available(self, project: &Project) -> Result<AnalysisSource> {
        if let LinkedCollection::Managed(collection) = &self.collection
            && collection.len() != 0
        {
            let store = AssetStore::open(&project.root, &project.connection, false)
                .map_err(|_| Error::AssetIntegrity)?;
            for file in self.palette_files(&project.connection)? {
                if let SourceFile::Managed(asset) = file {
                    store.check_blob(&asset)?;
                }
            }
        }
        Ok(self.source)
    }
}
