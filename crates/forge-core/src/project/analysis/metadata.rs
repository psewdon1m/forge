use std::{
    collections::HashMap,
    io::{self, Cursor, Read},
};

use exif::{Exif, In, Reader, Tag, Value};
use image::ImageDecoder;

use super::*;
use crate::assets::{MAX_EDIT_TEXT_BYTES, MAX_FILE_BYTES, MAX_SPACE_IMPORT_BYTES, image_reader};
use crate::project::privacy::{
    budget::BatchBudget, capability_registry::CleanerAdapter, source_snapshot::SourceSnapshot,
};

mod deep;
mod details;
mod font;
mod forensic;
mod intelligence;
mod preview;
mod protected;
mod public_projection;
mod readers;
mod reports;
mod semantic;
mod stats;
mod table;
mod tools;
mod video_color;
#[cfg(windows)]
mod windows;
use details::{Inspection, Origin};
pub use preview::MetadataPreview;
use stats::CollectionStats;
use tools::Tools;

const ALGORITHM: &str = "forge.metadata.file-inspector.v11";
const HEADER_LIMIT: usize = 64 * 1024;
const MAX_EXIF_BYTES: usize = 256 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MetadataRequest {
    pub operation_id: Uuid,
    pub base_revision: i64,
    pub target_id: Uuid,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataSummary {
    #[serde(flatten)]
    provenance: Provenance,
    item_count: usize,
    #[serde(default, skip_serializing_if = "super::super::sources::is_zero")]
    unavailable_count: usize,
    #[serde(default)]
    tool_stamp: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    collection: Option<CollectionStats>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct MetadataFile {
    asset: SourceFile,
    image: Option<ImageMetadata>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    inspection: Option<Inspection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    issue: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImageMetadata {
    width: u32,
    height: u32,
    exif: ExifStatus,
    fields: Vec<MetadataField>,
    location_available: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum ExifStatus {
    Absent,
    Available,
    Unreadable,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct MetadataField {
    label: String,
    value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    protection: Option<protected::Protection>,
}

enum ImageExif {
    Absent,
    Available(Exif),
    Unreadable,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataPage {
    total: usize,
    next_offset: Option<usize>,
    files: Vec<MetadataFile>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExifLocation {
    latitude: f64,
    longitude: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    altitude: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    direction: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    direction_reference: Option<String>,
}

impl Project {
    fn current_metadata_file(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
    ) -> Result<MetadataFile> {
        let (space, _, _) = self.read_data_head()?;
        let kind = AnalysisKind::Metadata;
        let input = AnalysisInput::resolve(self, &space, target, kind)?;
        let records = AnalysisRecords::new(&self.connection, kind, target);
        if !records.latest::<MetadataSummary>()?.is_some_and(|summary| {
            summary.provenance.id == result
                && summary.provenance.source == input.source
                && summary.provenance.algorithm == ALGORITHM
        }) {
            return Err(Error::Link(
                "SOURCE_CHANGED",
                "Open the current Metadata result for this source",
            ));
        }
        let asset = input
            .collection
            .version(&self.connection, version)?
            .ok_or(Error::Link(
                "SOURCE_NOT_FOUND",
                "This version is outside the connected files",
            ))?;
        records
            .result::<Vec<MetadataFile>>(result)?
            .into_iter()
            .find(|file| file.asset.same_version(&asset))
            .ok_or(Error::AssetUnavailable)
    }

    pub fn metadata_import_asset(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
    ) -> Result<Option<AssetRef>> {
        match self.current_metadata_file(target, result, version)?.asset {
            SourceFile::Managed(asset)
                if !self.editor_outputs.contains_key(&asset.asset_id)
                    && !self.is_privacy_asset(&asset) =>
            {
                Ok(Some(asset))
            }
            _ => Ok(None),
        }
    }

    pub fn run_metadata(
        &self,
        request: &MetadataRequest,
        mut observe: impl FnMut(AnalysisPhase) -> Result<()>,
    ) -> Result<MetadataSummary> {
        if request.operation_id.is_nil() {
            return Err(Error::Invalid("Provide a valid analysis operation ID"));
        }
        let kind = AnalysisKind::Metadata;
        let records = AnalysisRecords::new(&self.connection, kind, request.target_id);
        let fingerprint = digest(&encode(request)?);
        if let Some(summary) = records.replay(request.operation_id, &fingerprint)? {
            return Ok(summary);
        }
        observe(AnalysisPhase::Working)?;
        let (space, revision, _) = self.read_data_head()?;
        if revision != request.base_revision {
            return Err(Error::StaleRevision { current: revision });
        }
        let input = AnalysisInput::resolve(self, &space, request.target_id, kind)?;
        let assets = input
            .collection
            .files(&self.connection, 0..input.collection.len())?;
        let tools = Tools::detect();
        let tool_stamp = digest(tools.stamp().as_bytes());
        let previous = records
            .latest::<MetadataSummary>()?
            .filter(|summary| summary.provenance.algorithm == ALGORITHM)
            .map(|summary| records.result::<Vec<MetadataFile>>(summary.provenance.id))
            .transpose()?
            .unwrap_or_default()
            .into_iter()
            .map(|file| (file.asset.version_id(), file))
            .collect::<HashMap<_, _>>();
        let mut files = Vec::with_capacity(assets.len());
        let mut budget = BatchBudget::new(MAX_FILE_BYTES, MAX_BATCH_BYTES);
        let mut checkpoint = || observe(AnalysisPhase::Working);
        for asset in assets {
            checkpoint()?;
            let cached = previous.get(&asset.version_id());
            files.push(read_metadata(
                self,
                asset,
                cached,
                (&tools, &tool_stamp),
                &mut budget,
                &mut checkpoint,
            )?);
        }
        let unavailable_count = input.collection.unavailable_count();
        input.collection.verify_revision(self)?;
        let encoded = encode(&files)?;
        let summary = MetadataSummary {
            provenance: Provenance::new(
                &self.connection,
                request.operation_id,
                input.source,
                revision,
                ALGORITHM,
                &encoded,
            )?,
            item_count: files.len(),
            unavailable_count,
            tool_stamp,
            collection: (files.len() > 1).then(|| CollectionStats::from_files(&files)),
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

    pub fn metadata_status(&self, target: Uuid) -> Result<AnalysisStatus<MetadataSummary>> {
        let (space, _, _) = self.read_data_head()?;
        self.metadata_status_at(&space, target)
    }

    fn metadata_status_at(
        &self,
        space: &Space,
        target: Uuid,
    ) -> Result<AnalysisStatus<MetadataSummary>> {
        let kind = AnalysisKind::Metadata;
        kind.check_target(space, target)?;
        let latest =
            AnalysisRecords::new(&self.connection, kind, target).latest::<MetadataSummary>()?;
        let input = AnalysisInput::resolve(self, space, target, kind)
            .and_then(|input| input.check_available(self));
        let tool_stamp = digest(Tools::detect().stamp().as_bytes());
        analysis_status(
            &self.connection,
            input,
            latest,
            |source, record| {
                &record.provenance.source == source
                    && record.provenance.algorithm == ALGORITHM
                    && record.tool_stamp == tool_stamp
            },
            "Connect a file, Gallery or Directory in Space.",
        )
    }

    pub fn metadata_history(
        &self,
        target: Uuid,
        before: Option<i64>,
    ) -> Result<Vec<AnalysisHistoryItem<MetadataSummary>>> {
        let (space, _, _) = self.read_data_head()?;
        let kind = AnalysisKind::Metadata;
        kind.check_target(&space, target)?;
        AnalysisRecords::new(&self.connection, kind, target).history(before)
    }

    pub fn metadata_files(
        &self,
        target: Uuid,
        result: Uuid,
        offset: usize,
        limit: usize,
    ) -> Result<MetadataPage> {
        let (space, _, _) = self.read_data_head()?;
        let kind = AnalysisKind::Metadata;
        kind.check_target(&space, target)?;
        let files: Vec<MetadataFile> =
            AnalysisRecords::new(&self.connection, kind, target).result(result)?;
        let total = files.len();
        let end = page_bounds(offset, limit, total)?;
        let files = files
            .into_iter()
            .skip(offset)
            .take(end - offset)
            .map(|mut file| {
                if let Some(inspection) = &mut file.inspection {
                    for field in &mut inspection.fields {
                        field.protection =
                            protected::hide_text(&mut field.value).or(field.protection);
                    }
                }
                if let Some(image) = &mut file.image {
                    for field in &mut image.fields {
                        field.protection =
                            protected::hide_text(&mut field.value).or(field.protection);
                    }
                }
                file
            })
            .collect();
        Ok(MetadataPage {
            total,
            next_offset: (end < total).then_some(end),
            files,
        })
    }

    pub fn metadata_location(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
    ) -> Result<Option<ExifLocation>> {
        let file = self.current_metadata_file(target, result, version)?;
        if !file
            .image
            .as_ref()
            .is_some_and(|image| image.location_available)
            && !file
                .inspection
                .as_ref()
                .is_some_and(|details| details.location)
        {
            return Ok(None);
        }
        let mut saved = file.asset;
        let mut bytes = Vec::new();
        saved.verify(self, &mut bytes, MAX_FILE_BYTES, || Ok(()))?;
        if let Some(format) = saved.format().filter(|format| is_image(*format))
            && let Ok((_, _, ImageExif::Available(data))) = image_header(&bytes, format, None)
            && let Some(location) = location(&data)
        {
            return Ok(Some(location));
        }
        Tools::detect().location(saved.name(), &bytes)
    }

    pub fn viewer_excerpt(&self, node: Uuid, version: Uuid) -> Result<Option<MetadataPreview>> {
        preview::render_source(self, self.viewer_selection(node, version)?)
    }

    pub fn viewer_table(
        &self,
        node: Uuid,
        version: Uuid,
        sheet: usize,
        row: usize,
        column: usize,
    ) -> Result<crate::dataset::TablePage> {
        use crate::dataset::viewer;
        let mut source = self.viewer_selection(node, version)?;
        let format = source
            .format()
            .filter(|format| format.is_table())
            .ok_or(Error::Invalid("Open a CSV, TSV or Excel workbook"))?;
        let mut bytes = Vec::new();
        source.verify(self, &mut bytes, viewer::MAX_FILE_BYTES, || Ok(()))?;
        if format == AssetFormat::Xlsx {
            return viewer::workbook(&bytes, sheet, row, column);
        }
        let (text, _) = details::text_data(&bytes, true)
            .ok_or(Error::Invalid("Could not decode this CSV or TSV file"))?;
        let separator = if format == AssetFormat::Tsv {
            '\t'
        } else {
            details::infer_delimiter(&text)
        };
        viewer::delimited(&text, separator, row, column)
    }

    pub fn live_editor_excerpt(
        &self,
        node: Uuid,
        version: Uuid,
    ) -> Result<Option<MetadataPreview>> {
        let (space, _, _) = self.read_data_head()?;
        if crate::project::live_editor::input(&space, node)
            .is_none_or(|(_, asset)| asset.version_id != version)
        {
            return Err(Error::Link("SOURCE_CHANGED", "The Editor input changed"));
        }
        let asset = self
            .live_editor_asset(&space, node)
            .ok_or(Error::AssetUnavailable)?;
        preview::render_asset(self, asset)
    }

    pub fn documentary_preview(
        &self,
        target: Uuid,
        source_revision: &str,
        version_id: Uuid,
    ) -> Result<Option<MetadataPreview>> {
        let document = self.documentary_document(target)?;
        let collection = ManagedCollection::from_items(document.output);
        check_source_revision(&collection.revision(), Some(source_revision))?;
        let file = collection
            .version(&self.connection, version_id)?
            .ok_or(Error::AssetUnavailable)?;
        preview::render_asset(self, file)
    }

    pub fn metadata_preview(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
        embedded: bool,
    ) -> Result<Option<MetadataPreview>> {
        let file = self.current_metadata_file(target, result, version)?;
        if embedded {
            return preview::embedded(self, file);
        }
        preview::render(self, file)
    }
}

fn read_metadata(
    project: &Project,
    mut asset: SourceFile,
    cached: Option<&MetadataFile>,
    (tools, tool_stamp): (&Tools, &str),
    budget: &mut BatchBudget,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<MetadataFile> {
    let (path, file) = asset.open_for_inspection(project)?;
    let filesystem = file.metadata()?;
    #[cfg(windows)]
    let rights = windows::access(&file, filesystem.permissions().readonly());
    #[cfg(not(windows))]
    let rights: Option<&str> = None;
    let mut prefix = Vec::new();
    file.take(HEADER_LIMIT as u64).read_to_end(&mut prefix)?;
    let fingerprint = digest(
        format!(
            "metadata-v6:{tool_stamp}:{rights:?}:{}:{}",
            details::file_stamp(&filesystem),
            digest(&prefix)
        )
        .as_bytes(),
    );
    if let Some(cached) = cached.filter(|item| {
        item.issue.is_none()
            && item.asset.same_version(&asset)
            && item
                .inspection
                .as_ref()
                .is_some_and(|data| data.fingerprint == fingerprint)
    }) {
        return Ok(cached.clone());
    }
    let format = details::detect(&prefix, asset.name());
    let mut inspection = Inspection::new(format, fingerprint);
    inspection
        .coverage
        .observe_source_bytes(asset.bytes(), prefix.len() as u64);
    let adapter = asset.format().and_then(CleanerAdapter::for_format);
    let cleaner_route = match asset.format() {
        Some(AssetFormat::Tiff) => "Supported visible TIFF pages as verified PNG or image-only PDF",
        _ => adapter.map_or("No registered adapter", CleanerAdapter::description),
    };
    inspection.field(
        "Capabilities",
        Origin::Derived,
        "Cleaner route for the input type",
        cleaner_route,
    );
    details::filesystem(&mut inspection, path.as_deref(), &filesystem);
    if path.is_none() {
        let source = if matches!(&asset, SourceFile::Managed(file) if project.is_privacy_asset(file))
        {
            "Metadata Cleaner output"
        } else {
            "Live Editor output"
        };
        inspection.field("General", Origin::Derived, "Source", source);
    }
    if let Some(rights) = rights {
        inspection.field(
            "General",
            Origin::Filesystem,
            "File access (current user)",
            rights,
        );
    }
    if inspection.mime.starts_with("video/") && asset.bytes() <= MAX_SPACE_IMPORT_BYTES {
        details::builtin(
            &mut inspection,
            &prefix,
            asset.bytes() == prefix.len() as u64,
        );
        return read_video_metadata(project, asset, inspection, tools, budget, checkpoint);
    }
    let directory = matches!(asset, SourceFile::Directory(_));
    let issue = if asset.bytes() > MAX_FILE_BYTES {
        Some("File exceeds the full reading limit. Showing header and filesystem fields.")
    } else if directory && !budget.allows(asset.bytes()) {
        Some("Collection reached its full reading budget. Showing header and filesystem fields.")
    } else {
        None
    };
    if let Some(mut issue) = issue {
        details::builtin(
            &mut inspection,
            &prefix,
            asset.bytes() == prefix.len() as u64,
        );
        if format.media
            && let SourceFile::Directory(file) = &asset
            && tools.inspect_open_media(
                &mut inspection,
                crate::directory::inspection_file(&project.root, file)?,
                checkpoint,
            )?
        {
            issue = "Streams read from a read-only handle. Full-file SHA-256 exceeds the reading budget.";
        }
        add_dimensions(&mut inspection);
        return Ok(MetadataFile {
            asset,
            image: None,
            inspection: Some(inspection),
            issue: Some(issue.into()),
        });
    }
    if directory {
        budget.charge(asset.bytes())?;
    }
    let mut bytes = Vec::new();
    asset.verify(project, &mut bytes, MAX_FILE_BYTES, &mut *checkpoint)?;
    checkpoint()?;
    inspection.coverage.verify_source_bytes(asset.bytes());
    details::builtin(&mut inspection, &bytes, true);
    let image = if let Some(format) = asset.format().filter(|format| is_image(*format)) {
        match image_header(&bytes, format, Some(&mut inspection)) {
            Ok((width, height, exif)) => {
                let (status, mut fields, location_available) = match exif {
                    ImageExif::Absent => (ExifStatus::Absent, vec![], false),
                    ImageExif::Unreadable => (ExifStatus::Unreadable, vec![], false),
                    ImageExif::Available(data) => (
                        ExifStatus::Available,
                        exif_fields(&data),
                        location(&data).is_some(),
                    ),
                };
                inspection.dimensions = Some([width, height]);
                inspection.location |= location_available;
                for field in &mut fields {
                    inspection.field("Camera", Origin::Embedded, &field.label, &field.value);
                    field.protection = protected::hide_text(&mut field.value);
                }
                Some(ImageMetadata {
                    width,
                    height,
                    exif: status,
                    fields,
                    location_available,
                })
            }
            Err(_) => None,
        }
    } else {
        None
    };
    let mut issue = tools.enrich(&mut inspection, format, asset.name(), &bytes, checkpoint)?;
    if matches!(asset.format(), Some(AssetFormat::Txt | AssetFormat::Md))
        && bytes.len() <= MAX_EDIT_TEXT_BYTES
        && details::text_data(&bytes, true).is_none_or(|(text, _)| text.contains('\0'))
    {
        issue =
            Some("File text could not be decoded without guessing an unsupported encoding.".into());
    }
    if inspection.dimensions.is_none() && asset.format().is_some_and(is_image) {
        issue = Some("Image header is unavailable for this file.".into());
    }
    inspection.creation_application();
    add_dimensions(&mut inspection);
    Ok(MetadataFile {
        asset,
        image,
        inspection: Some(inspection),
        issue,
    })
}

fn read_video_metadata(
    project: &Project,
    mut asset: SourceFile,
    mut inspection: Inspection,
    tools: &Tools,
    budget: &mut BatchBudget,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<MetadataFile> {
    let keep_exif = asset.bytes() <= MAX_FILE_BYTES
        && (matches!(asset, SourceFile::Managed(_)) || budget.allows(asset.bytes()));
    let input = match &mut asset {
        SourceFile::Managed(file) => {
            match project.open_verified_generated_asset(file, checkpoint)? {
                Some(input) => input,
                None => AssetStore::open(&project.root, &project.connection, false)?
                    .open_verified_blob(file, &mut *checkpoint)?,
            }
        }
        SourceFile::Directory(file) => {
            let input = crate::directory::inspection_file(&project.root, file)?;
            if keep_exif {
                file.sha256 = Some(crate::directory::read_file(
                    &project.root,
                    file,
                    MAX_FILE_BYTES,
                    &mut io::sink(),
                    &mut *checkpoint,
                )?);
                budget.charge(file.bytes)?;
            }
            input
        }
    };
    if matches!(asset, SourceFile::Managed(_)) || keep_exif {
        inspection.coverage.verify_source_bytes(asset.bytes());
    }
    let issue = tools.inspect_video(&mut inspection, asset.name(), input, keep_exif, checkpoint)?
        .or_else(|| (matches!(asset, SourceFile::Directory(_)) && !keep_exif)
            .then(|| "Streams read from a read-only handle. Full-file SHA-256 exceeds the reading budget.".into()));
    inspection.creation_application();
    add_dimensions(&mut inspection);
    Ok(MetadataFile {
        asset,
        image: None,
        inspection: Some(inspection),
        issue,
    })
}

fn add_dimensions(inspection: &mut Inspection) {
    if let Some([width, height]) = inspection.dimensions.filter(|[w, h]| *w > 0 && *h > 0) {
        inspection.field(
            "General",
            Origin::Embedded,
            "Dimensions",
            format!("{width} × {height} px"),
        );
        let divisor = gcd(width, height);
        inspection.field(
            "General",
            Origin::Derived,
            "Aspect ratio",
            format!("{}:{}", width / divisor, height / divisor),
        );
    }
}

fn gcd(mut width: u32, mut height: u32) -> u32 {
    while height != 0 {
        (width, height) = (height, width % height);
    }
    width
}

fn image_header(
    bytes: &[u8],
    format: AssetFormat,
    inspection: Option<&mut Inspection>,
) -> Result<(u32, u32, ImageExif)> {
    if format.uses_alternate_decoder() {
        let (width, height, exif) =
            crate::assets::rendered_image_metadata(bytes, format, MAX_EXIF_BYTES)?;
        let exif = match exif {
            Some(bytes) => Reader::new()
                .read_raw(bytes)
                .map_or(ImageExif::Unreadable, ImageExif::Available),
            None => ImageExif::Absent,
        };
        return Ok((width, height, exif));
    }
    let mut decoder = image_reader(Cursor::new(bytes), format)?
        .into_decoder()
        .map_err(|_| Error::AssetIntegrity)?;
    let (width, height) = decoder.dimensions();
    if let Some(inspection) = inspection {
        let color = decoder.color_type();
        inspection.field(
            "Color",
            Origin::Derived,
            "Decoded channels",
            color.channel_count(),
        );
        inspection.field(
            "Color",
            Origin::Derived,
            "Decoded bits per pixel",
            color.bits_per_pixel(),
        );
        inspection.field(
            "Color",
            Origin::Derived,
            "Decoded alpha",
            if color.has_alpha() { "Present" } else { "None" },
        );
        if let Ok(Some(profile)) = decoder.icc_profile() {
            if let Some(name) = details::icc_description(&profile) {
                inspection.field("Color", Origin::Embedded, "ICC profile", name);
            }
            inspection.field(
                "Color",
                Origin::Embedded,
                "ICC profile bytes",
                profile.len(),
            );
        }
    }
    let exif = match decoder.exif_metadata() {
        Ok(None) => ImageExif::Absent,
        Ok(Some(bytes)) if bytes.len() <= MAX_EXIF_BYTES => Reader::new()
            .read_raw(bytes)
            .map_or(ImageExif::Unreadable, ImageExif::Available),
        Ok(Some(_)) | Err(_) => ImageExif::Unreadable,
    };
    Ok((width, height, exif))
}

fn exif_fields(exif: &Exif) -> Vec<MetadataField> {
    [
        (Tag::Make, "Camera make"),
        (Tag::Model, "Camera model"),
        (Tag::LensModel, "Lens model"),
        (Tag::DateTimeOriginal, "Capture date"),
        (Tag::Software, "Software"),
        (Tag::Artist, "Artist"),
        (Tag::Copyright, "Copyright"),
        (Tag::Orientation, "EXIF orientation"),
        (Tag::ExposureTime, "Exposure"),
        (Tag::FNumber, "Aperture"),
        (Tag::PhotographicSensitivity, "ISO"),
        (Tag::FocalLength, "Focal length"),
    ]
    .into_iter()
    .filter_map(|(tag, label)| {
        let value = &exif.get_field(tag, In::PRIMARY)?.value;
        let value = match tag {
            Tag::Make
            | Tag::Model
            | Tag::LensModel
            | Tag::DateTimeOriginal
            | Tag::Software
            | Tag::Artist
            | Tag::Copyright => camera_text(value)?,
            Tag::Orientation => value
                .get_uint(0)
                .filter(|value| (1..=8).contains(value))?
                .to_string(),
            Tag::PhotographicSensitivity => value.get_uint(0)?.to_string(),
            Tag::ExposureTime | Tag::FNumber | Tag::FocalLength => {
                let Value::Rational(values) = value else {
                    return None;
                };
                let [rational] = values.as_slice() else {
                    return None;
                };
                if rational.denom == 0 {
                    return None;
                }
                match tag {
                    Tag::ExposureTime if rational.denom > rational.num => {
                        format!("{}/{} s", rational.num, rational.denom)
                    }
                    Tag::ExposureTime => format!("{:.2} s", rational.to_f64()),
                    Tag::FNumber => format!("f/{:.2}", rational.to_f64()),
                    _ => format!("{:.2} mm", rational.to_f64()),
                }
            }
            _ => return None,
        };
        Some(MetadataField {
            label: label.into(),
            value,
            protection: None,
        })
    })
    .collect()
}

fn camera_text(value: &Value) -> Option<String> {
    let Value::Ascii(text) = value else {
        return None;
    };
    let raw = text.first()?;
    let bounded: String = raw
        .iter()
        .copied()
        .filter(|byte| (32..=126).contains(byte))
        .take(96)
        .map(char::from)
        .collect();
    let text = bounded.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

fn location(exif: &Exif) -> Option<ExifLocation> {
    let number = |tag| {
        let Value::Rational(values) = &exif.get_field(tag, In::PRIMARY)?.value else {
            return None;
        };
        values
            .first()
            .filter(|value| value.denom != 0)
            .map(|value| value.to_f64())
    };
    let altitude = number(Tag::GPSAltitude).map(|value| {
        let reference = exif
            .get_field(Tag::GPSAltitudeRef, In::PRIMARY)
            .and_then(|field| field.value.get_uint(0));
        if reference == Some(1) { -value } else { value }
    });
    let direction = number(Tag::GPSImgDirection).filter(|value| (0.0..360.0).contains(value));
    Some(ExifLocation {
        latitude: coordinate(
            exif,
            Tag::GPSLatitude,
            Tag::GPSLatitudeRef,
            b"N",
            b"S",
            90.0,
        )?,
        longitude: coordinate(
            exif,
            Tag::GPSLongitude,
            Tag::GPSLongitudeRef,
            b"E",
            b"W",
            180.0,
        )?,
        altitude,
        direction,
        direction_reference: direction.and_then(|_| {
            camera_text(&exif.get_field(Tag::GPSImgDirectionRef, In::PRIMARY)?.value)
        }),
    })
}

fn coordinate(
    exif: &Exif,
    tag: Tag,
    direction: Tag,
    positive: &[u8],
    negative: &[u8],
    max: f64,
) -> Option<f64> {
    let Value::Rational(parts) = &exif.get_field(tag, In::PRIMARY)?.value else {
        return None;
    };
    let [degrees, minutes, seconds] = parts.as_slice() else {
        return None;
    };
    if parts.iter().any(|part| part.denom == 0) {
        return None;
    }
    let (degrees, minutes, seconds) = (degrees.to_f64(), minutes.to_f64(), seconds.to_f64());
    let absolute = degrees + minutes / 60.0 + seconds / 3600.0;
    if absolute > max || minutes >= 60.0 || seconds >= 60.0 {
        return None;
    }
    let Value::Ascii(direction) = &exif.get_field(direction, In::PRIMARY)?.value else {
        return None;
    };
    match direction.first()?.as_slice() {
        value if value == positive => Some(absolute),
        value if value == negative => Some(-absolute),
        _ => None,
    }
}
