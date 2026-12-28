use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    fs,
    io::{self, BufRead, BufReader, Cursor, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::Instant,
};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, File, Metadata, OpenOptions},
};
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{Error, Position, Result, model::validate_label, text_input};

mod formats;
pub(crate) use formats::{FBX_BINARY, is_fbx_header, usd_layer};
mod rendered_images;
mod storage;
pub(crate) use rendered_images::encode_linear_exr;
pub use rendered_images::{ExrCatalog, RawProfile};
pub use storage::AssetCleanup;
pub(crate) use storage::{AssetLocations, skipped_working_component, valid_storage_path};
pub(crate) mod vector;

pub const MAX_FILE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_EXR_FILE_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_BATCH_BYTES: u64 = 512 * 1024 * 1024;
pub(crate) const MAX_SPACE_IMPORT_BYTES: u64 = 10 * 1024 * 1024 * 1024;
pub const MAX_FILES: usize = 50;
const MAX_PIXELS: u64 = 40_000_000;
const MAX_IMAGE_ALLOC: u64 = 384 * 1024 * 1024;
const TEXT_PREVIEW_BYTES: usize = 64 * 1024;
pub const MAX_EDIT_TEXT_BYTES: usize = 256 * 1024;
const IMAGE_PREVIEW_EDGE: u32 = 512;

pub(crate) fn image_file_limit(format: AssetFormat) -> u64 {
    if format == AssetFormat::Exr {
        MAX_EXR_FILE_BYTES
    } else {
        MAX_FILE_BYTES
    }
}

fn validate_image_file_size(format: AssetFormat, bytes: u64) -> Result<()> {
    if bytes > image_file_limit(format) {
        return Err(Error::Invalid(if format == AssetFormat::Exr {
            "OpenEXR decoding supports files up to 512 MiB"
        } else {
            "Image decoding supports files up to 128 MiB"
        }));
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AssetFormat {
    Png,
    Jpeg,
    Webp,
    Gif,
    Exr,
    Raw,
    Tiff,
    Heic,
    Avif,
    Psd,
    Psb,
    Txt,
    Py,
    Md,
    Html,
    Pdf,
    Docx,
    Odt,
    Pptx,
    Csv,
    Tsv,
    Xlsx,
    Wav,
    Mp3,
    Flac,
    Aac,
    M4a,
    Webm,
    Mp4,
    Mov,
    Mkv,
    Zip,
    #[serde(rename = "7z")]
    SevenZip,
    Rar,
    Json,
    Svg,
    Svgz,
    Ai,
    Eps,
    Exe,
    Dll,
    Ttf,
    Otf,
    Ttc,
    Woff,
    Woff2,
    Obj,
    Fbx,
    Gltf,
    Glb,
    Usd,
    Abc,
    Step,
    Opaque,
}

impl AssetFormat {
    pub(crate) fn is_model(self) -> bool {
        matches!(
            self,
            Self::Obj | Self::Fbx | Self::Gltf | Self::Glb | Self::Usd | Self::Abc | Self::Step
        )
    }

    pub(crate) fn is_vector(self) -> bool {
        matches!(
            self,
            Self::Svg | Self::Svgz | Self::Pdf | Self::Ai | Self::Eps
        )
    }
    pub(crate) fn needs_display_image(self) -> bool {
        matches!(
            self,
            Self::Exr | Self::Raw | Self::Tiff | Self::Heic | Self::Avif | Self::Psd | Self::Psb
        )
    }

    pub(crate) fn uses_alternate_decoder(self) -> bool {
        matches!(
            self,
            Self::Exr | Self::Raw | Self::Heic | Self::Avif | Self::Psd | Self::Psb
        )
    }

    pub(crate) fn is_table(self) -> bool {
        matches!(self, Self::Csv | Self::Tsv | Self::Xlsx)
    }

    fn is_text(self) -> bool {
        matches!(self, Self::Txt | Self::Md)
    }

    pub(crate) fn from_path(path: &Path) -> Result<Self> {
        match path
            .extension()
            .and_then(|part| part.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref()
        {
            Some("png" | "apng") => Ok(Self::Png),
            Some("jpg" | "jpeg") => Ok(Self::Jpeg),
            Some("webp") => Ok(Self::Webp),
            Some("gif") => Ok(Self::Gif),
            Some("exr") => Ok(Self::Exr),
            Some("tiff" | "tif") => Ok(Self::Tiff),
            Some("heic" | "heif") => Ok(Self::Heic),
            Some("avif") => Ok(Self::Avif),
            Some("psd") => Ok(Self::Psd),
            Some("psb") => Ok(Self::Psb),
            Some(
                "raw" | "dng" | "cr2" | "cr3" | "crw" | "nef" | "nrw" | "arw" | "srf" | "sr2"
                | "raf" | "rw2" | "rwl" | "orf" | "pef" | "srw" | "mrw" | "iiq" | "mos" | "3fr"
                | "fff" | "kdc" | "dcr" | "dcs" | "erf" | "mef" | "x3f" | "ari",
            ) => Ok(Self::Raw),
            Some("txt") => Ok(Self::Txt),
            Some("py") => Ok(Self::Py),
            Some("md") => Ok(Self::Md),
            Some("html" | "htm") => Ok(Self::Html),
            Some("pdf") => Ok(Self::Pdf),
            Some("docx") => Ok(Self::Docx),
            Some("odt") => Ok(Self::Odt),
            Some("pptx") => Ok(Self::Pptx),
            Some("csv") => Ok(Self::Csv),
            Some("tsv") => Ok(Self::Tsv),
            Some("xlsx") => Ok(Self::Xlsx),
            Some("wav") => Ok(Self::Wav),
            Some("mp3") => Ok(Self::Mp3),
            Some("flac") => Ok(Self::Flac),
            Some("aac") => Ok(Self::Aac),
            Some("m4a") => Ok(Self::M4a),
            Some("webm") => Ok(Self::Webm),
            Some("mp4") => Ok(Self::Mp4),
            Some("mov" | "prores") => Ok(Self::Mov),
            Some("mkv") => Ok(Self::Mkv),
            Some("zip") => Ok(Self::Zip),
            Some("7z") => Ok(Self::SevenZip),
            Some("rar") => Ok(Self::Rar),
            Some("json") => Ok(Self::Json),
            Some("svg") => Ok(Self::Svg),
            Some("svgz") => Ok(Self::Svgz),
            Some("ai") => Ok(Self::Ai),
            Some("eps" | "epsf") => Ok(Self::Eps),
            Some("exe") => Ok(Self::Exe),
            Some("dll") => Ok(Self::Dll),
            Some("ttf") => Ok(Self::Ttf),
            Some("otf") => Ok(Self::Otf),
            Some("ttc" | "otc") => Ok(Self::Ttc),
            Some("woff") => Ok(Self::Woff),
            Some("woff2") => Ok(Self::Woff2),
            Some("obj") => Ok(Self::Obj),
            Some("fbx") => Ok(Self::Fbx),
            Some("gltf") => Ok(Self::Gltf),
            Some("glb") => Ok(Self::Glb),
            Some("usd" | "usda" | "usdc" | "usdz") => Ok(Self::Usd),
            Some("abc") => Ok(Self::Abc),
            Some("step" | "stp") => Ok(Self::Step),
            _ => Err(Error::Invalid("Unsupported file format")),
        }
    }

    pub fn suffix(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpeg",
            Self::Webp => "webp",
            Self::Gif => "gif",
            Self::Exr => "exr",
            Self::Raw => "raw",
            Self::Tiff => "tiff",
            Self::Heic => "heic",
            Self::Avif => "avif",
            Self::Psd => "psd",
            Self::Psb => "psb",
            Self::Txt => "txt",
            Self::Py => "py",
            Self::Md => "md",
            Self::Html => "html",
            Self::Pdf => "pdf",
            Self::Docx => "docx",
            Self::Odt => "odt",
            Self::Pptx => "pptx",
            Self::Csv => "csv",
            Self::Tsv => "tsv",
            Self::Xlsx => "xlsx",
            Self::Wav => "wav",
            Self::Mp3 => "mp3",
            Self::Flac => "flac",
            Self::Aac => "aac",
            Self::M4a => "m4a",
            Self::Webm => "webm",
            Self::Mp4 => "mp4",
            Self::Mov => "mov",
            Self::Mkv => "mkv",
            Self::Zip => "zip",
            Self::SevenZip => "7z",
            Self::Rar => "rar",
            Self::Json => "json",
            Self::Svg => "svg",
            Self::Svgz => "svgz",
            Self::Ai => "ai",
            Self::Eps => "eps",
            Self::Exe => "exe",
            Self::Dll => "dll",
            Self::Ttf => "ttf",
            Self::Otf => "otf",
            Self::Ttc => "ttc",
            Self::Woff => "woff",
            Self::Woff2 => "woff2",
            Self::Obj => "obj",
            Self::Fbx => "fbx",
            Self::Gltf => "gltf",
            Self::Glb => "glb",
            Self::Usd => "usd",
            Self::Abc => "abc",
            Self::Step => "step",
            Self::Opaque => "bin",
        }
    }

    fn is_storage_suffix(suffix: &str) -> bool {
        suffix == Self::Opaque.suffix()
            || Self::from_path(Path::new(&format!("file.{suffix}")))
                .is_ok_and(|format| format.suffix() == suffix)
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssetRef {
    pub asset_id: Uuid,
    pub version_id: Uuid,
    pub name: String,
    pub format: AssetFormat,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AssetPreview {
    Text { text: String, truncated: bool },
    Image { png: Vec<u8> },
    Svg { base64: String },
    Pdf { base64: String },
    Document,
}

impl AssetRef {
    pub(crate) fn validate(&self) -> Result<()> {
        validate_label(&self.name)?;
        if self.asset_id.is_nil()
            || self.version_id.is_nil()
            || self.bytes == 0
            || self.bytes > MAX_SPACE_IMPORT_BYTES
            || !valid_sha(&self.sha256)
            || self.name.contains(['/', '\\', ':'])
        {
            return Err(Error::Invalid("Invalid asset version"));
        }
        Ok(())
    }
}

pub(crate) fn valid_sha(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportRequest {
    pub operation_id: Uuid,
    pub base_revision: i64,
    pub paths: Vec<PathBuf>,
    pub position: Position,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub revision: i64,
    pub items: Vec<ImportItem>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "phase",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ImportProgress {
    Copying {
        file_index: usize,
        total_files: usize,
        bytes: u64,
        file_bytes: u64,
    },
    Committing {
        total_files: usize,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportItem {
    pub name: String,
    pub asset: Option<AssetRef>,
    pub node_id: Option<Uuid>,
    pub error_code: Option<String>,
    pub message: Option<String>,
}

pub(crate) struct AssetStore {
    root: Dir,
    staging: Dir,
    blobs: Dir,
    locations: RefCell<AssetLocations>,
    working_files: RefCell<Option<HashMap<u64, Vec<String>>>>,
    import_reuse_deadline: Cell<Option<Instant>>,
}

pub(crate) struct ImportBatch<'a> {
    pub project_path: &'a Path,
    pub items: &'a [ImportItem],
    pub preserve_names: bool,
}

struct FileIdentity<'a> {
    format: AssetFormat,
    name: String,
    asset_id: Uuid,
    previous_digest: Option<&'a str>,
    import_batch: Option<ImportBatch<'a>>,
}

impl AssetStore {
    pub fn open(root: &Dir, db: &Connection, create: bool) -> Result<Self> {
        let metadata = root.open_dir_nofollow(".forge")?;
        if create {
            ensure_dir(root, "assets")?;
            ensure_dir(&metadata, "staging")?;
        }
        Ok(Self {
            root: root.try_clone()?,
            staging: metadata.open_dir_nofollow("staging")?,
            blobs: root.open_dir_nofollow("assets")?,
            locations: RefCell::new(AssetLocations::load(db)?),
            working_files: RefCell::default(),
            import_reuse_deadline: Cell::default(),
        })
    }

    pub fn preview(&self, asset: &AssetRef) -> Result<AssetPreview> {
        if asset.format.is_vector() {
            return self.visual_thumbnail(asset, IMAGE_PREVIEW_EDGE);
        }
        match asset.format {
            AssetFormat::Txt
            | AssetFormat::Py
            | AssetFormat::Md
            | AssetFormat::Csv
            | AssetFormat::Tsv => {
                let mut prefix = AssetPrefix(Vec::with_capacity(TEXT_PREVIEW_BYTES));
                self.copy_verified(asset, &mut prefix)?;
                let truncated = asset.bytes > TEXT_PREVIEW_BYTES as u64;
                if truncated
                    && let Err(error) = std::str::from_utf8(&prefix.0)
                    && error.error_len().is_none()
                {
                    prefix.0.truncate(error.valid_up_to());
                }
                let (text, _) = text_input::decode(&prefix.0, true)
                    .or_else(|| {
                        if truncated
                            && matches!(prefix.0.as_slice(), [0xff, 0xfe, ..] | [0xfe, 0xff, ..])
                        {
                            text_input::decode(&prefix.0[..prefix.0.len() - 2], false)
                        } else {
                            None
                        }
                    })
                    .ok_or(Error::AssetIntegrity)?;
                let text = text.into_owned();
                Ok(AssetPreview::Text { text, truncated })
            }
            format if crate::data_links::is_image(format) => {
                self.image_thumbnail(asset, IMAGE_PREVIEW_EDGE)
            }
            _ => {
                self.copy_verified(asset, &mut io::sink())?;
                Ok(AssetPreview::Document)
            }
        }
    }

    pub(crate) fn office_pages(bytes: Vec<u8>, format: AssetFormat) -> Result<Vec<String>> {
        use quick_xml::{Reader, events::Event};

        if !matches!(
            format,
            AssetFormat::Pptx | AssetFormat::Docx | AssetFormat::Odt
        ) || bytes.len() as u64 > MAX_FILE_BYTES
        {
            return Err(Error::Invalid(
                "Document preview is unavailable for this file",
            ));
        }
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes))
            .map_err(|_| Error::Invalid("Invalid document package"))?;
        let mut parts = match format {
            AssetFormat::Docx => vec![(0, "word/document.xml".to_owned())],
            AssetFormat::Odt => vec![(0, "content.xml".to_owned())],
            _ => zip
                .file_names()
                .filter_map(|name| {
                    let name = name.ok()?;
                    let slide = name
                        .strip_prefix("ppt/slides/slide")?
                        .strip_suffix(".xml")?;
                    Some((slide.parse::<usize>().ok()?, name.into_owned()))
                })
                .collect::<Vec<_>>(),
        };
        parts.sort_by_key(|(order, _)| *order);
        if parts.len() > 512 {
            return Err(Error::Limit);
        }
        let mut pages = Vec::new();
        let mut total = 0;
        for (_, part) in parts {
            let file = zip
                .by_name(&part)
                .map_err(|_| Error::Invalid("Missing document part"))?;
            if file.size() > 16 * 1024 * 1024 {
                return Err(Error::Limit);
            }
            let mut reader = Reader::from_reader(BufReader::new(file));
            let mut buffer = Vec::new();
            let mut page = String::new();
            let mut in_text = false;
            loop {
                match reader
                    .read_event_into(&mut buffer)
                    .map_err(|_| Error::Invalid("Invalid document XML"))?
                {
                    Event::Start(element) if element.local_name().as_ref() == "t" => in_text = true,
                    Event::End(element) if element.local_name().as_ref() == "t" => in_text = false,
                    Event::End(element) if matches!(element.local_name().as_ref(), "p" | "h") => {
                        page.push('\n')
                    }
                    Event::Empty(element)
                        if element.local_name().as_ref() == "br"
                            && element.attributes().flatten().any(|attribute| {
                                attribute.key.local_name().as_ref() == "type"
                                    && attribute.value.as_ref() == "page"
                            }) =>
                    {
                        pages.push(std::mem::take(&mut page));
                    }
                    Event::Empty(element)
                        if matches!(
                            element.local_name().as_ref(),
                            "soft-page-break" | "lastRenderedPageBreak"
                        ) =>
                    {
                        pages.push(std::mem::take(&mut page));
                    }
                    Event::Text(text) if in_text || format == AssetFormat::Odt => {
                        let value = text.xml10_content();
                        total += value.len();
                        if total > 4 * 1024 * 1024 {
                            return Err(Error::Limit);
                        }
                        page.push_str(&value);
                    }
                    Event::GeneralRef(reference) if in_text || format == AssetFormat::Odt => {
                        if let Some(character) =
                            quick_xml::escape::resolve_predefined_entity(reference.as_ref())
                        {
                            page.push_str(character);
                        }
                    }
                    Event::Eof => break,
                    _ => {}
                }
                buffer.clear();
                if pages.len() >= 512 {
                    return Err(Error::Limit);
                }
            }
            pages.push(page.trim().to_owned());
        }
        Ok(pages)
    }

    pub(crate) fn image_dimensions(&self, asset: &AssetRef) -> Result<[u32; 2]> {
        let mut file = BufReader::new(self.open_asset_blob(asset)?);
        if asset.format == AssetFormat::Exr {
            return rendered_images::exr_dimensions(file);
        }
        if matches!(asset.format, AssetFormat::Psd | AssetFormat::Psb) {
            let mut header = [0; 26];
            file.read_exact(&mut header)?;
            let (width, height) = formats::photoshop_dimensions(&header, asset.format)?;
            return Ok([width, height]);
        }
        let (_, width, height) = image_header(&mut file, asset.format)?;
        Ok([width, height])
    }

    pub(crate) fn editor_dimensions(&self, asset: &AssetRef) -> Result<[u32; 2]> {
        if asset.format == AssetFormat::Raw {
            let profile = self.raw_profile(asset)?;
            return Ok([profile.width, profile.height]);
        }
        if asset.format == AssetFormat::Exr {
            return self.image_dimensions(asset);
        }
        let input = BufReader::new(self.open_asset_blob(asset)?);
        let mut decoder = image_reader(input, asset.format)?
            .into_decoder()
            .map_err(|_| Error::AssetIntegrity)?;
        let (width, height) = decoder.dimensions();
        let orientation = decoder.orientation().map_err(|_| Error::AssetIntegrity)?;
        if (5..=8).contains(&orientation.to_exif()) {
            Ok([height, width])
        } else {
            Ok([width, height])
        }
    }

    pub(crate) fn editor_pixels(&self, asset: &AssetRef) -> Result<image::RgbaImage> {
        if !crate::editor::accepts_format(asset.format) {
            return Err(Error::AssetUnavailable);
        }
        if asset.format.uses_alternate_decoder() {
            let bytes = self.read_image_bytes(asset, || Ok(()))?;
            return decode_display_image(&bytes, asset.format, None).map(DynamicImage::into_rgba8);
        }
        self.copy_verified(asset, &mut io::sink())?;
        let input = BufReader::new(self.open_asset_blob(asset)?);
        let mut decoder = image_reader(input, asset.format)?
            .into_decoder()
            .map_err(|_| Error::AssetIntegrity)?;
        let (width, height) = decoder.dimensions();
        crate::editor::Frame { width, height }.validate()?;
        let orientation = decoder.orientation().map_err(|_| Error::AssetIntegrity)?;
        let mut image = DynamicImage::from_decoder(decoder).map_err(|_| Error::AssetIntegrity)?;
        image.apply_orientation(orientation);
        Ok(image.into_rgba8())
    }

    pub(crate) fn raw_profile(&self, asset: &AssetRef) -> Result<RawProfile> {
        if asset.format != AssetFormat::Raw {
            return Err(Error::AssetUnavailable);
        }
        rendered_images::raw_profile(&self.read_image_bytes(asset, || Ok(()))?)
    }

    pub(crate) fn exr_catalog(&self, asset: &AssetRef) -> Result<ExrCatalog> {
        if asset.format != AssetFormat::Exr {
            return Err(Error::AssetUnavailable);
        }
        rendered_images::exr_catalog(BufReader::new(self.open_asset_blob(asset)?))
    }

    pub(crate) fn develop_raw(
        &self,
        asset: &AssetRef,
        settings: crate::editor::RawDevelop,
    ) -> Result<image::Rgba32FImage> {
        if asset.format != AssetFormat::Raw {
            return Err(Error::AssetUnavailable);
        }
        rendered_images::develop_raw(
            &self.read_image_bytes(asset, || Ok(()))?,
            settings.exposure,
            settings.balance,
        )
    }

    pub(crate) fn exr_pass(
        &self,
        asset: &AssetRef,
        pass: &str,
    ) -> Result<(image::Rgba32FImage, bool)> {
        if asset.format != AssetFormat::Exr {
            return Err(Error::AssetUnavailable);
        }
        rendered_images::exr_pass(&self.read_image_bytes(asset, || Ok(()))?, pass)
    }

    pub(crate) fn image_thumbnail(&self, asset: &AssetRef, edge: u32) -> Result<AssetPreview> {
        if !(16..=IMAGE_PREVIEW_EDGE).contains(&edge) {
            return Err(Error::Invalid("Invalid Gallery thumbnail size"));
        }
        let original = self.read_image_bytes(asset, || Ok(()))?;
        encode_image_thumbnail(
            decode_display_image(&original, asset.format, Some(edge))?,
            edge,
        )
    }

    pub(crate) fn visual_thumbnail(&self, asset: &AssetRef, edge: u32) -> Result<AssetPreview> {
        if !asset.format.is_vector() {
            return self.image_thumbnail(asset, edge);
        }
        if asset.bytes > vector::preview_limit(asset.format) {
            self.copy_verified(asset, &mut io::sink())?;
            return Ok(AssetPreview::Document);
        }
        let mut bytes = Vec::with_capacity(asset.bytes as usize);
        self.copy_verified(asset, &mut bytes)?;
        vector::preview(asset.format, bytes, edge)
    }

    pub(crate) fn export_display_image(&self, asset: &AssetRef, destination: &Path) -> Result<()> {
        if !destination.is_absolute() {
            return Err(Error::Invalid("Choose an absolute image destination"));
        }
        let original = self.read_image_bytes(asset, || Ok(()))?;
        Self::export_display_bytes(original, asset.format, destination)
    }

    pub(crate) fn export_display_bytes(
        original: Vec<u8>,
        format: AssetFormat,
        destination: &Path,
    ) -> Result<()> {
        Self::write_display_bytes(original, format, destination, Some(2560))
    }

    pub(crate) fn write_display_bytes(
        original: Vec<u8>,
        format: AssetFormat,
        destination: &Path,
        edge: Option<u32>,
    ) -> Result<()> {
        let image = match (edge, format) {
            (None, AssetFormat::Raw) => rendered_images::decode_raw(&original, None, true)?,
            (None, AssetFormat::Heic | AssetFormat::Avif | AssetFormat::Psd) => {
                formats::decode(&original, format, u32::MAX)?
            }
            _ => decode_display_image(&original, format, None)?,
        };
        drop(original);
        let image = match edge {
            Some(edge) => resize_for_display(image, edge),
            None => image,
        };
        publish_export(destination, |output| {
            image
                .write_to(output, ImageFormat::Png)
                .map_err(|_| Error::Invalid("Could not encode the display image"))
        })
    }

    pub fn export(&self, asset: &AssetRef, destination: &Path) -> Result<()> {
        self.export_with_checkpoint(asset, destination, || Ok(()))
    }

    pub(crate) fn export_with_checkpoint(
        &self,
        asset: &AssetRef,
        destination: &Path,
        mut checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<()> {
        if !destination.is_absolute() || AssetFormat::from_path(destination)? != asset.format {
            return Err(Error::Invalid("Save the file with its original format"));
        }
        publish_export(destination, |output| {
            self.copy_verified_with_checkpoint(asset, output, &mut checkpoint)?;
            checkpoint()
        })
    }

    pub(crate) fn copy_verified(&self, asset: &AssetRef, output: &mut impl Write) -> Result<()> {
        self.copy_verified_with_checkpoint(asset, output, || Ok(()))
    }

    pub(crate) fn wav_duration(&self, asset: &AssetRef) -> Result<u64> {
        if asset.format != AssetFormat::Wav {
            return Err(Error::AssetUnavailable);
        }
        let mut prefix = AssetPrefix(Vec::with_capacity(TEXT_PREVIEW_BYTES));
        self.copy_verified(asset, &mut prefix)?;
        crate::wav::duration(&prefix.0, asset.bytes)
    }

    pub(crate) fn inspection(&self, asset: &AssetRef) -> Result<(String, File)> {
        let file = self.open_asset_blob(asset)?;
        Ok((self.locations.borrow().path(asset), file))
    }

    fn open_asset_blob(&self, asset: &AssetRef) -> Result<File> {
        let path = self.locations.borrow().path(asset);
        let file = self
            .open_storage(&path)
            .map_err(|_| Error::AssetIntegrity)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() || metadata.len() != asset.bytes {
            return Err(Error::AssetIntegrity);
        }
        Ok(file)
    }

    pub(crate) fn check_blob(&self, asset: &AssetRef) -> Result<()> {
        self.open_asset_blob(asset).map(|_| ())
    }

    pub(crate) fn copy_verified_with_checkpoint(
        &self,
        asset: &AssetRef,
        output: &mut impl Write,
        checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<()> {
        let mut file = self.open_asset_blob(asset)?;
        Self::verify_blob(&mut file, asset, output, checkpoint)
    }

    pub(crate) fn open_verified_blob(
        &self,
        asset: &AssetRef,
        checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<fs::File> {
        let mut file = self.open_asset_blob(asset)?;
        Self::verify_blob(&mut file, asset, &mut io::sink(), checkpoint)?;
        file.rewind()?;
        Ok(file.into_std())
    }

    fn verify_blob(
        file: &mut File,
        asset: &AssetRef,
        output: &mut impl Write,
        mut checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<()> {
        let mut remaining = asset.bytes;
        let (bytes, sha256) =
            copy_and_hash_progress(file, output, &mut remaining, |_| checkpoint()).map_err(
                |error| {
                    if matches!(error, Error::Invalid(_)) {
                        Error::AssetIntegrity
                    } else {
                        error
                    }
                },
            )?;
        if bytes != asset.bytes || sha256 != asset.sha256 {
            return Err(Error::AssetIntegrity);
        }
        Ok(())
    }

    fn read_image_bytes(
        &self,
        asset: &AssetRef,
        checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<Vec<u8>> {
        validate_image_file_size(asset.format, asset.bytes)?;
        let mut bytes = Vec::with_capacity(asset.bytes as usize);
        self.copy_verified_with_checkpoint(asset, &mut bytes, checkpoint)?;
        Ok(bytes)
    }

    pub(crate) fn analysis_image(
        &self,
        asset: &AssetRef,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<(DynamicImage, crate::palette::ColorSource)> {
        let original = self.read_image_bytes(asset, &mut *checkpoint)?;
        Self::analysis_image_bytes(original, asset.format, checkpoint)
    }

    pub(crate) fn analysis_image_bytes(
        original: Vec<u8>,
        format: AssetFormat,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<(DynamicImage, crate::palette::ColorSource)> {
        use crate::palette::{ColorSource, PngColor};

        checkpoint()?;
        if format.uses_alternate_decoder() {
            let image = if format == AssetFormat::Psb {
                crate::project::psb_display(&original, &mut *checkpoint)?
            } else {
                decode_display_image(&original, format, None)?
            };
            checkpoint()?;
            return Ok((image, ColorSource::Decoder));
        }
        let png_color = (format == AssetFormat::Png)
            .then(|| PngColor::read(&original))
            .transpose()?;
        let mut decoder = image_reader(Cursor::new(original), format)?
            .into_decoder()
            .map_err(|_| Error::AssetIntegrity)?;
        let mut limit = Limits::default();
        limit.max_alloc = Some(MAX_IMAGE_ALLOC);
        limit
            .reserve(decoder.total_bytes())
            .map_err(|_| Error::AssetIntegrity)?;
        decoder
            .set_limits(limit)
            .map_err(|_| Error::AssetIntegrity)?;
        let color = match png_color {
            Some(cicp @ PngColor::Cicp { .. }) => ColorSource::Png(cicp),
            lower_priority => match decoder.icc_profile().map_err(|_| Error::AssetIntegrity)? {
                Some(icc) if icc.len() > 4 * 1024 * 1024 => {
                    return Err(Error::Invalid("Image color profile exceeds 4 MiB"));
                }
                Some(icc) => ColorSource::Icc(icc),
                None => lower_priority.map_or(ColorSource::Decoder, ColorSource::Png),
            },
        };
        let image = DynamicImage::from_decoder(decoder).map_err(|_| Error::AssetIntegrity)?;
        checkpoint()?;
        Ok((image, color))
    }

    pub(crate) fn export_scope_pixels(
        &self,
        asset: &AssetRef,
        destination: &Path,
        sample_mode: crate::editor::ScopeSample,
    ) -> Result<()> {
        let original = self.read_image_bytes(asset, || Ok(()))?;
        Self::export_scope_pixel_bytes(original, asset.format, destination, sample_mode)
    }

    pub(crate) fn export_scope_pixel_bytes(
        original: Vec<u8>,
        format: AssetFormat,
        destination: &Path,
        sample_mode: crate::editor::ScopeSample,
    ) -> Result<()> {
        use crate::editor::ScopeSample;
        use crate::palette::{ColorSource, PngColor, sample};

        if !crate::data_links::is_image(format) {
            return Err(Error::Invalid("Connect an image to the scope"));
        }
        if sample_mode == ScopeSample::Native {
            if !matches!(
                format,
                AssetFormat::Png | AssetFormat::Tiff | AssetFormat::Jpeg
            ) {
                return Err(Error::Invalid(
                    "Native RGB analysis accepts PNG, TIFF or JPEG",
                ));
            }
            let (image, _) = Self::analysis_image_bytes(original, format, &mut || Ok(()))?;
            let pixels = image.into_rgba32f();
            return publish_export(destination, |output| {
                write_exposure_scope(output, &pixels, 3)
            });
        }
        if sample_mode == ScopeSample::Exposure
            && matches!(format, AssetFormat::Raw | AssetFormat::Exr)
        {
            let pixels = if format == AssetFormat::Raw {
                let settings = crate::editor::RawDevelop::default();
                rendered_images::develop_raw(&original, settings.exposure, settings.balance)?
            } else {
                let catalog = rendered_images::exr_catalog(original.as_slice())?;
                let pass = catalog
                    .passes
                    .iter()
                    .find(|pass| pass.color)
                    .ok_or(Error::Invalid("Connect a color OpenEXR pass"))?;
                rendered_images::exr_pass(&original, &pass.id)?.0
            };
            return publish_export(destination, |output| {
                write_exposure_scope(output, &pixels, 1)
            });
        }
        let (mut image, color) = if matches!(
            format,
            AssetFormat::Heic | AssetFormat::Avif | AssetFormat::Psd
        ) {
            (
                formats::decode(&original, format, u32::MAX)?,
                ColorSource::Decoder,
            )
        } else {
            Self::analysis_image_bytes(original, format, &mut || Ok(()))?
        };
        if sample_mode == ScopeSample::Exposure
            && matches!(color, ColorSource::Png(PngColor::Srgb))
            && matches!(
                image,
                DynamicImage::ImageRgb16(_) | DynamicImage::ImageRgba16(_)
            )
        {
            let pixels = image.into_rgba32f();
            return publish_export(destination, |output| {
                write_exposure_scope(output, &pixels, 2)
            });
        }
        if matches!(color, ColorSource::Decoder) {
            image
                .apply_color_space(image::metadata::Cicp::SRGB, Default::default())
                .map_err(|_| Error::Invalid("Unable to normalize the source to sRGB"))?;
        }
        let width = image.width();
        let height = image.height();
        publish_export(destination, |output| {
            write_scope_header(output, width, height)?;
            if matches!(
                color,
                ColorSource::Decoder | ColorSource::Png(PngColor::Srgb)
            ) && let DynamicImage::ImageRgba8(rgba) = &image
            {
                output.write_all(rgba.as_raw())?;
                return Ok(());
            }
            let mut pixels = Vec::new();
            let mut bytes = Vec::new();
            let direct = matches!(
                color,
                ColorSource::Decoder | ColorSource::Png(PngColor::Srgb)
            );
            let rows = (1_048_576 / width).max(1);
            for start in (0..height).step_by(rows as usize) {
                pixels.clear();
                bytes.clear();
                for y in start..height.min(start + rows) {
                    for x in 0..width {
                        pixels.push(sample(&image, x, y));
                    }
                }
                let to_byte = |value| ((u32::from(value) + 128) / 257) as u8;
                if direct {
                    bytes.extend(pixels.iter().flat_map(|&[r, g, b, a]| {
                        [
                            to_byte(r),
                            to_byte(g),
                            to_byte(b),
                            to_byte(a).max(u8::from(a != 0)),
                        ]
                    }));
                } else {
                    let rgb = color.srgb_samples(&pixels)?;
                    bytes.extend(rgb.into_iter().zip(&pixels).flat_map(|([r, g, b], pixel)| {
                        [r, g, b, to_byte(pixel[3]).max(u8::from(pixel[3] != 0))]
                    }));
                }
                output.write_all(&bytes)?;
            }
            Ok(())
        })
    }

    pub fn read_text(&self, asset: &AssetRef) -> Result<String> {
        self.read_text_with_checkpoint(asset, || Ok(()))
    }

    pub(crate) fn read_text_with_checkpoint(
        &self,
        asset: &AssetRef,
        checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<String> {
        if !asset.format.is_text() {
            return Err(Error::Invalid("Only TXT and Markdown can be edited here"));
        }
        if asset.bytes > MAX_EDIT_TEXT_BYTES as u64 {
            return Err(Error::Invalid("The file exceeds the 256 KiB editor limit"));
        }
        let mut bytes = Vec::with_capacity(asset.bytes as usize);
        self.copy_verified_with_checkpoint(asset, &mut bytes, checkpoint)?;
        match String::from_utf8(bytes) {
            Ok(text) => Ok(text),
            Err(error) => text_input::decode(error.as_bytes(), true)
                .map(|(text, _)| text.into_owned())
                .ok_or(Error::AssetIntegrity),
        }
    }

    pub fn prepare_text(
        &self,
        db: &Connection,
        previous: &AssetRef,
        text: &str,
    ) -> Result<AssetRef> {
        if text.len() > MAX_EDIT_TEXT_BYTES {
            return Err(Error::Invalid("The text exceeds the 256 KiB editor limit"));
        }
        if text.is_empty() || text.as_bytes().contains(&0) {
            return Err(Error::Invalid(
                "Enter nonempty UTF-8 text without NUL characters",
            ));
        }
        if self.read_text(previous)? == text {
            return Err(Error::Invalid("The file text has no changes"));
        }
        self.stage(
            db,
            previous.format,
            previous.name.clone(),
            previous.asset_id,
            |output| {
                output.write_all(text.as_bytes())?;
                Ok((
                    text.len() as u64,
                    format!("{:x}", Sha256::digest(text.as_bytes())),
                ))
            },
        )
    }

    pub(crate) fn prepare_generated_markdown(
        &self,
        db: &Connection,
        text: &str,
        previous: Option<Uuid>,
    ) -> Result<AssetRef> {
        let mut remaining = MAX_FILE_BYTES;
        self.stage(
            db,
            AssetFormat::Md,
            "notes.md".into(),
            previous.unwrap_or_else(Uuid::new_v4),
            |output| {
                copy_and_hash_progress(
                    &mut Cursor::new(text.as_bytes()),
                    output,
                    &mut remaining,
                    |_| Ok(()),
                )
            },
        )
    }

    pub(crate) fn prepare_generated_image(
        &self,
        db: &Connection,
        name: String,
        format: AssetFormat,
        bytes: &[u8],
        mut checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<AssetRef> {
        if !matches!(format, AssetFormat::Png | AssetFormat::Jpeg) || bytes.is_empty() {
            return Err(Error::Invalid("Invalid generated image"));
        }
        let mut remaining = MAX_FILE_BYTES;
        self.stage(db, format, name, Uuid::new_v4(), |output| {
            copy_and_hash_progress(&mut Cursor::new(bytes), output, &mut remaining, |_| {
                checkpoint()
            })
        })
    }

    pub(crate) fn prepare_generated_zip(
        &self,
        db: &Connection,
        name: String,
        previous: Option<Uuid>,
        write_zip: impl FnOnce(&mut File) -> Result<()>,
    ) -> Result<AssetRef> {
        self.stage(
            db,
            AssetFormat::Zip,
            name,
            previous.unwrap_or_else(Uuid::new_v4),
            |file| {
                write_zip(file)?;
                file.seek(SeekFrom::Start(0))?;
                let mut remaining = MAX_FILE_BYTES;
                copy_and_hash(file, &mut io::sink(), &mut remaining)
            },
        )
    }

    pub(crate) fn prepare_editor_render(
        &self,
        db: &Connection,
        version: Uuid,
        name: &str,
        format: AssetFormat,
        bytes: &[u8],
    ) -> Result<AssetRef> {
        let mut remaining = image_file_limit(format);
        self.stage_version(db, format, name.into(), version, version, |output| {
            copy_and_hash(&mut Cursor::new(bytes), output, &mut remaining)
        })
    }

    pub fn prepare(
        &self,
        db: &Connection,
        source: &Path,
        remaining: &mut u64,
        previous: Option<&AssetRef>,
    ) -> Result<AssetRef> {
        self.prepare_with_progress(db, source, remaining, previous, false, |_, _| Ok(()))
    }

    pub(crate) fn prepare_with_progress(
        &self,
        db: &Connection,
        source: &Path,
        remaining: &mut u64,
        previous: Option<&AssetRef>,
        allow_opaque: bool,
        mut progress: impl FnMut(u64, u64) -> Result<()>,
    ) -> Result<AssetRef> {
        let name = source_name(source)?;
        let format = match AssetFormat::from_path(source) {
            Err(_) if allow_opaque => AssetFormat::Opaque,
            other => other?,
        };
        if previous.is_some_and(|asset| asset.format != format) {
            return Err(Error::Invalid(
                "Choose a replacement with the original format",
            ));
        }
        self.stage_file(
            db,
            source,
            remaining,
            MAX_SPACE_IMPORT_BYTES,
            FileIdentity {
                format,
                name,
                asset_id: previous.map_or_else(Uuid::new_v4, |asset| asset.asset_id),
                previous_digest: None,
                import_batch: None,
            },
            &mut progress,
        )
    }

    pub(crate) fn prepare_import(
        &self,
        db: &Connection,
        source: &Path,
        remaining: &mut u64,
        file_limit: u64,
        batch: ImportBatch<'_>,
        mut progress: impl FnMut(u64, u64) -> Result<()>,
    ) -> Result<AssetRef> {
        self.stage_file(
            db,
            source,
            remaining,
            file_limit,
            FileIdentity {
                format: AssetFormat::from_path(source)?,
                name: source_name(source)?,
                asset_id: Uuid::new_v4(),
                previous_digest: None,
                import_batch: Some(batch),
            },
            &mut progress,
        )
    }

    pub(crate) fn prepare_import_refresh(
        &self,
        db: &Connection,
        project_path: &Path,
        source: &Path,
        previous: &AssetRef,
    ) -> Result<Option<AssetRef>> {
        if AssetFormat::from_path(source)? != previous.format {
            return Err(Error::Invalid(
                "Choose a replacement with the original format",
            ));
        }
        let mut input = open_source(source)?;
        let initial = input.metadata()?;
        if initial.len() == 0 || initial.len() > MAX_SPACE_IMPORT_BYTES {
            return Err(Error::Invalid(
                "The updated file is empty or exceeds 10 GiB",
            ));
        }
        let mut remaining = MAX_SPACE_IMPORT_BYTES;
        let (bytes, sha256) = copy_and_hash(
            &mut (&mut input).take(initial.len()),
            &mut io::sink(),
            &mut remaining,
        )?;
        check_source_version(&input, &initial, bytes)?;
        if sha256 == previous.sha256 {
            return Ok(None);
        }
        if let Some(path) = storage::project_relative(project_path, source)? {
            input.rewind()?;
            validate_content(&mut input, previous.format)?;
            check_source_version(&input, &initial, bytes)?;
            let asset = AssetRef {
                version_id: Uuid::new_v4(),
                bytes,
                sha256,
                ..previous.clone()
            };
            if self.verified_path(&path, &asset, &mut || Ok(()))?.is_none() {
                return Err(Error::Invalid("The project file changed during import"));
            }
            return self.stage_reference(db, asset, path).map(Some);
        }
        let mut remaining = MAX_SPACE_IMPORT_BYTES;
        let asset = self.prepare(db, source, &mut remaining, Some(previous))?;
        if asset.sha256 != sha256 {
            return Err(Error::Invalid("The source file changed during import"));
        }
        Ok(Some(asset))
    }

    pub fn prepare_edited_document(
        &self,
        db: &Connection,
        source: &Path,
        previous: &AssetRef,
    ) -> Result<AssetRef> {
        if !matches!(previous.format, AssetFormat::Pdf | AssetFormat::Docx)
            || AssetFormat::from_path(source)? != previous.format
        {
            return Err(Error::Invalid(
                "Choose an edited PDF or DOCX of the original format",
            ));
        }
        self.copy_verified(previous, &mut io::sink())?;
        let mut remaining = MAX_FILE_BYTES;
        self.stage_file(
            db,
            source,
            &mut remaining,
            MAX_FILE_BYTES,
            FileIdentity {
                format: previous.format,
                name: previous.name.clone(),
                asset_id: previous.asset_id,
                previous_digest: Some(&previous.sha256),
                import_batch: None,
            },
            &mut |_, _| Ok(()),
        )
    }

    fn stage_file(
        &self,
        db: &Connection,
        source: &Path,
        remaining: &mut u64,
        file_limit: u64,
        identity: FileIdentity<'_>,
        progress: &mut impl FnMut(u64, u64) -> Result<()>,
    ) -> Result<AssetRef> {
        let mut input = open_source(source)?;
        let initial = input.metadata()?;
        if initial.len() == 0 {
            return Err(Error::Invalid("The file is empty"));
        }
        if initial.len() > file_limit {
            return Err(Error::Invalid(if file_limit == MAX_SPACE_IMPORT_BYTES {
                "The file exceeds the 10 GiB limit"
            } else {
                "The file exceeds the 128 MiB limit"
            }));
        }
        if initial.len() > *remaining {
            return Err(Error::Invalid("The batch size limit would be exceeded"));
        }
        let FileIdentity {
            format,
            name,
            asset_id,
            previous_digest,
            import_batch,
        } = identity;
        let file_bytes = initial.len();
        progress(0, file_bytes)?;
        let mut checked_bytes = 0;
        if let Some(batch) = import_batch {
            let candidates = import_candidates(db, batch.items, format, file_bytes)?;
            let local = storage::project_relative(batch.project_path, source)?;
            if local.is_none() {
                self.start_import_reuse_search();
            }
            let working = if local.is_none() && candidates.is_empty() {
                Some(self.root_candidates(file_bytes, &mut || progress(0, file_bytes))?)
            } else {
                None
            };
            if local.is_some()
                || !candidates.is_empty()
                || working.as_ref().is_some_and(|paths| !paths.is_empty())
            {
                // Check for an existing blob before reserving disk space for a copy.
                let mut budget = *remaining;
                let (bytes, digest) = copy_and_hash_progress(
                    &mut (&mut input).take(file_bytes),
                    &mut io::sink(),
                    &mut budget,
                    |bytes| progress(bytes, file_bytes),
                )?;
                check_source_version(&input, &initial, bytes)?;
                for candidate in candidates.into_iter().filter(|asset| {
                    asset.sha256 == digest && (!batch.preserve_names || asset.name == name)
                }) {
                    match self.copy_verified_with_checkpoint(&candidate, &mut io::sink(), || {
                        progress(bytes, file_bytes)
                    }) {
                        Ok(()) => {
                            *remaining = budget;
                            return Ok(candidate);
                        }
                        Err(Error::AssetIntegrity) => continue,
                        Err(error) => return Err(error),
                    }
                }
                let asset = AssetRef {
                    asset_id,
                    version_id: Uuid::new_v4(),
                    name: name.clone(),
                    format,
                    bytes,
                    sha256: digest,
                };
                let mut checkpoint = || progress(bytes, file_bytes);
                let reference = if let Some(local) = local {
                    if self
                        .verified_path(&local, &asset, &mut checkpoint)?
                        .is_none()
                    {
                        return Err(Error::Invalid("The project file changed during import"));
                    }
                    Some(local)
                } else {
                    let working = match working {
                        Some(paths) => paths,
                        None => self.root_candidates(file_bytes, &mut checkpoint)?,
                    };
                    self.find_working_copy(&working, &asset, &mut checkpoint)?
                };
                if let Some(path) = reference {
                    input.rewind()?;
                    validate_content(&mut input, format)?;
                    check_source_version(&input, &initial, bytes)?;
                    let asset = self.stage_reference(db, asset, path)?;
                    *remaining = budget;
                    return Ok(asset);
                }
                checked_bytes = bytes;
                input.rewind()?;
            }
        }
        self.stage(db, format, name, asset_id, |output| {
            let (bytes, sha256) = copy_and_hash_progress(
                &mut (&mut input).take(file_bytes),
                output,
                remaining,
                |copied| progress(copied.max(checked_bytes), file_bytes),
            )?;
            check_source_version(&input, &initial, bytes)?;
            if previous_digest == Some(sha256.as_str()) {
                return Err(Error::Invalid(
                    "The edit copy is unchanged. Save changes in the editor first",
                ));
            }
            Ok((bytes, sha256))
        })
    }

    fn stage(
        &self,
        db: &Connection,
        format: AssetFormat,
        name: String,
        asset_id: Uuid,
        write: impl FnOnce(&mut File) -> Result<(u64, String)>,
    ) -> Result<AssetRef> {
        self.stage_version(db, format, name, asset_id, Uuid::new_v4(), write)
    }

    // A restored skeleton already owns the version record. Only publish verified bytes.
    pub(crate) fn restore_missing_version(
        &self,
        input: &mut impl Read,
        asset: &AssetRef,
    ) -> Result<()> {
        asset.validate()?;
        let staged = stage_name(asset.version_id);
        let blob = blob_name(asset.version_id, asset.format.suffix());
        let mut options = OpenOptions::new();
        options
            .read(true)
            .write(true)
            .create_new(true)
            .follow(FollowSymlinks::No);
        let mut output = self.staging.open_with(&staged, &options)?;
        let result = (|| {
            let mut remaining = asset.bytes;
            let (size, hash) = copy_and_hash(input, &mut output, &mut remaining)?;
            if size != asset.bytes || hash != asset.sha256 {
                return Err(Error::AssetIntegrity);
            }
            output.rewind()?;
            validate_content(&mut output, asset.format)?;
            output.sync_all()?;
            drop(output);
            self.staging.hard_link(&staged, &self.blobs, &blob)?;
            Ok(())
        })();
        unlink_if_present(&self.staging, &staged)?;
        result
    }

    pub(crate) fn prepare_clipboard_version(
        &self,
        db: &Connection,
        source: &Path,
        asset: &AssetRef,
    ) -> Result<AssetRef> {
        asset.validate()?;
        let mut input = open_source(source)?;
        if input.metadata()?.len() != asset.bytes {
            return Err(Error::AssetIntegrity);
        }
        self.stage_version(
            db,
            asset.format,
            asset.name.clone(),
            asset.asset_id,
            asset.version_id,
            |output| {
                let mut remaining = asset.bytes;
                let (bytes, sha256) = copy_and_hash(&mut input, output, &mut remaining)?;
                if bytes != asset.bytes || sha256 != asset.sha256 {
                    return Err(Error::AssetIntegrity);
                }
                Ok((bytes, sha256))
            },
        )
    }

    pub(crate) fn prepare_directory_media(
        &self,
        db: &Connection,
        root: &Dir,
        file: &crate::directory::DirectoryFile,
        batch: &[ImportItem],
    ) -> Result<AssetRef> {
        let format = file.format.ok_or(Error::Invalid("Unknown media format"))?;
        let name = file
            .relative_path
            .last()
            .ok_or(Error::AssetUnavailable)?
            .clone();
        validate_label(&name)?;
        let path = file.relative_path.join("/");
        let sha256 =
            crate::directory::read_file(root, file, MAX_FILE_BYTES, &mut io::sink(), || Ok(()))?;
        for candidate in import_candidates(db, batch, format, file.bytes)? {
            if candidate.sha256 == sha256
                && self
                    .verified_path(
                        &self.locations.borrow().path(&candidate),
                        &candidate,
                        &mut || Ok(()),
                    )?
                    .is_some()
            {
                return Ok(candidate);
            }
        }
        let asset = AssetRef {
            asset_id: file.asset_id,
            version_id: Uuid::new_v4(),
            name,
            format,
            bytes: file.bytes,
            sha256,
        };
        let mut source = self
            .verified_path(&path, &asset, &mut || Ok(()))?
            .ok_or(Error::AssetIntegrity)?;
        source.rewind()?;
        validate_content(&mut source, format)?;
        self.stage_reference(db, asset, path)
    }

    fn stage_version(
        &self,
        db: &Connection,
        format: AssetFormat,
        name: String,
        asset_id: Uuid,
        version_id: Uuid,
        write: impl FnOnce(&mut File) -> Result<(u64, String)>,
    ) -> Result<AssetRef> {
        let version = version_id.to_string();
        let staged = stage_name(version_id);
        let blob = blob_name(version_id, format.suffix());

        db.execute(
            "INSERT INTO asset_intents(version_id, suffix) VALUES (?1, ?2)",
            params![version, format.suffix()],
        )?;
        let mut published = false;
        let result = (|| {
            let mut options = OpenOptions::new();
            options
                .read(true)
                .write(true)
                .create_new(true)
                .follow(FollowSymlinks::No);
            let mut output = self.staging.open_with(&staged, &options)?;
            let (bytes, sha256) = write(&mut output)?;
            output.seek(SeekFrom::Start(0))?;
            validate_content(&mut output, format)?;
            output.sync_all()?;
            drop(output);
            let asset = AssetRef {
                asset_id,
                version_id,
                name,
                format,
                bytes,
                sha256,
            };
            let reference = self.duplicate_storage(db, &asset)?;
            db.execute(
                "UPDATE asset_intents SET bytes=?1, sha256=?2, relative_path=?3 WHERE version_id=?4",
                params![bytes as i64, asset.sha256, reference, version],
            )?;
            if reference.is_none() {
                self.staging.hard_link(&staged, &self.blobs, &blob)?;
                published = true;
            }
            self.staging.remove_file(&staged)?;
            if let Some(path) = reference {
                self.locations.borrow_mut().0.insert(version_id, path);
            }
            Ok(asset)
        })();

        if result.is_err() {
            if published {
                unlink_if_present(&self.blobs, &blob)?;
            }
            unlink_if_present(&self.staging, &staged)?;
            db.execute("DELETE FROM asset_intents WHERE version_id=?1", [&version])?;
        }
        result
    }

    pub fn recover(&self, db: &Connection) -> Result<()> {
        let mut statement =
            db.prepare("SELECT version_id, suffix, bytes, sha256 FROM asset_intents LIMIT 51")?;
        let intents: Vec<_> = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<_>>()?;
        drop(statement);
        if intents.len() > MAX_FILES {
            return Err(Error::Corrupt("Unexpected number of unfinished imports"));
        }
        for (id, suffix, size, sha256) in intents {
            let id_value =
                Uuid::parse_str(&id).map_err(|_| Error::Corrupt("Invalid import intent ID"))?;
            if id_value.is_nil() || !AssetFormat::is_storage_suffix(&suffix) {
                return Err(Error::Corrupt("Invalid import intent"));
            }
            if db
                .query_row(
                    "SELECT 1 FROM asset_versions WHERE version_id=?1",
                    [&id],
                    |_| Ok(()),
                )
                .optional()?
                .is_some()
            {
                return Err(Error::Corrupt("Published asset has an unfinished intent"));
            }
            let blob = blob_name(id_value, &suffix);
            match self.blobs.symlink_metadata(&blob) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
                Ok(metadata) => {
                    let expected_size = size.and_then(|bytes| u64::try_from(bytes).ok());
                    let mut file = open_regular(&self.blobs, &blob)?;
                    if !metadata.is_file()
                        || expected_size != Some(file.metadata()?.len())
                        || !sha256.as_ref().is_some_and(|value| valid_sha(value))
                    {
                        return Err(Error::Corrupt(
                            "An unfinished import does not match its recorded metadata",
                        ));
                    }
                    let mut budget = expected_size
                        .filter(|size| *size <= MAX_SPACE_IMPORT_BYTES)
                        .ok_or(Error::Corrupt("Invalid unfinished import size"))?;
                    let (bytes, digest) = copy_and_hash(&mut file, &mut io::sink(), &mut budget)?;
                    if Some(bytes) != expected_size || Some(digest) != sha256 {
                        return Err(Error::Corrupt("An unfinished import failed its checksum"));
                    }
                    self.blobs.remove_file(&blob)?;
                }
            }
            unlink_if_present(&self.staging, &stage_name(id_value))?;
            db.execute("DELETE FROM asset_intents WHERE version_id=?1", [&id])?;
        }
        Ok(())
    }
}

fn import_candidates(
    db: &Connection,
    batch: &[ImportItem],
    format: AssetFormat,
    bytes: u64,
) -> Result<Vec<AssetRef>> {
    let mut query = db.prepare(
        "SELECT metadata FROM asset_versions WHERE json_extract(metadata, '$.bytes')=?1 ORDER BY rowid",
    )?;
    let mut candidates = Vec::new();
    for row in query.query_map([bytes as i64], |row| row.get::<_, String>(0))? {
        let asset: AssetRef = serde_json::from_str(&row?)?;
        if asset.format == format {
            candidates.push(asset);
        }
    }
    candidates.extend(
        batch
            .iter()
            .filter_map(|item| item.asset.as_ref())
            .filter(|asset| asset.format == format && asset.bytes == bytes)
            .cloned(),
    );
    Ok(candidates)
}

fn check_source_version(file: &File, initial: &Metadata, bytes: u64) -> Result<()> {
    let current = file.metadata()?;
    if bytes != initial.len()
        || current.len() != bytes
        || initial.modified()? != current.modified()?
    {
        return Err(Error::Invalid("The source file changed during import"));
    }
    Ok(())
}

struct AssetPrefix(Vec<u8>);

impl Write for AssetPrefix {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let retain = bytes.len().min(TEXT_PREVIEW_BYTES - self.0.len());
        self.0.extend_from_slice(&bytes[..retain]);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(crate) fn write_exposure_scope(
    output: &mut impl Write,
    image: &image::Rgba32FImage,
    encoding: u32,
) -> Result<()> {
    crate::editor::dimensions(image.width(), image.height())?;
    write_scope_header(output, image.width(), image.height())?;
    output.write_all(b"FEX1")?;
    output.write_all(&encoding.to_le_bytes())?;
    let mut buffer = Vec::with_capacity(64 * 1024);
    for samples in image.as_raw().chunks(16 * 1024) {
        buffer.clear();
        buffer.extend(samples.iter().flat_map(|sample| sample.to_le_bytes()));
        output.write_all(&buffer)?;
    }
    Ok(())
}

pub(crate) fn write_scope_header(output: &mut impl Write, width: u32, height: u32) -> Result<()> {
    output.write_all(&width.to_le_bytes())?;
    output.write_all(&height.to_le_bytes())?;
    Ok(())
}

pub(crate) fn publish_export(
    destination: &Path,
    write: impl FnOnce(&mut File) -> Result<()>,
) -> Result<()> {
    publish_staged_export(destination, ".forge-export-", write)
}

pub(crate) fn publish_public_report(
    destination: &Path,
    write: impl FnOnce(&mut File) -> Result<()>,
) -> Result<()> {
    publish_staged_export(destination, ".report-", write)
}

fn publish_staged_export(
    destination: &Path,
    staging_prefix: &str,
    write: impl FnOnce(&mut File) -> Result<()>,
) -> Result<()> {
    let filename = source_name(destination)?;
    let parent = destination
        .parent()
        .ok_or(Error::Invalid("Choose a destination folder"))?;
    let folder = Dir::open_ambient_dir(parent, ambient_authority())?;
    match folder.symlink_metadata(&filename) {
        Ok(_) => return Err(Error::ExportExists),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    let staged = format!("{staging_prefix}{}.part", Uuid::new_v4());
    let mut options = OpenOptions::new();
    options
        .write(true)
        .create_new(true)
        .follow(FollowSymlinks::No);
    let mut output = folder.open_with(&staged, &options)?;
    let copied = write(&mut output).and_then(|()| Ok(output.sync_all()?));
    drop(output);
    let published = copied.and_then(|()| {
        folder
            .hard_link(&staged, &folder, &filename)
            .map_err(|error| {
                if error.kind() == io::ErrorKind::AlreadyExists {
                    Error::ExportExists
                } else {
                    error.into()
                }
            })
    });
    let clean = folder.remove_file(&staged);
    published?;
    // The verified destination is already committed. A cleanup failure must not report a failed copy.
    let _ = clean;
    Ok(())
}

pub(crate) fn source_name(path: &Path) -> Result<String> {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or(Error::Invalid("Invalid filename"))?;
    validate_label(name)?;
    if name.contains(['/', '\\', ':']) {
        return Err(Error::Invalid("Invalid filename"));
    }
    Ok(name.to_owned())
}

pub(crate) fn open_source(path: &Path) -> Result<File> {
    if !path.is_absolute() {
        return Err(Error::Invalid("Choose a local file"));
    }
    let parent = path.parent().ok_or(Error::Invalid("Invalid source path"))?;
    let filename = path.file_name().ok_or(Error::Invalid("Invalid filename"))?;
    if !fs::symlink_metadata(path)?.is_file() {
        return Err(Error::Invalid("Only regular files can be imported"));
    }
    let folder = Dir::open_ambient_dir(parent, ambient_authority())?;
    open_regular(&folder, Path::new(filename))
}

fn open_regular(dir: &Dir, path: impl AsRef<Path>) -> Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    let file = dir.open_with(path, &options)?;
    if !file.metadata()?.is_file() {
        return Err(Error::Invalid("Only regular files can be imported"));
    }
    Ok(file)
}

fn ensure_dir(parent: &Dir, name: &str) -> Result<()> {
    match parent.create_dir(name) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(error.into()),
    }
}

fn unlink_if_present(dir: &Dir, name: &str) -> Result<()> {
    match dir.remove_file(name) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

fn stage_name(id: Uuid) -> String {
    format!("asset-{id}.part")
}

fn blob_name(id: Uuid, suffix: &str) -> String {
    format!("asset-{id}.{suffix}")
}

fn copy_and_hash(
    input: &mut impl Read,
    output: &mut impl Write,
    remaining: &mut u64,
) -> Result<(u64, String)> {
    copy_and_hash_progress(input, output, remaining, |_| Ok(()))
}

pub(crate) fn copy_and_hash_progress(
    input: &mut impl Read,
    output: &mut impl Write,
    remaining: &mut u64,
    mut progress: impl FnMut(u64) -> Result<()>,
) -> Result<(u64, String)> {
    let mut buffer = [0u8; 64 * 1024];
    let mut total = 0;
    let mut sha = Sha256::new();
    loop {
        let count = input.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        total += count as u64;
        let exhausted = count as u64 > *remaining;
        *remaining = remaining.saturating_sub(count as u64);
        if exhausted {
            return Err(Error::Invalid("File or batch size limit exceeded"));
        }
        sha.update(&buffer[..count]);
        output.write_all(&buffer[..count])?;
        progress(total)?;
    }
    Ok((total, format!("{:x}", sha.finalize())))
}

fn validate_content(file: &mut File, format: AssetFormat) -> Result<()> {
    match format {
        AssetFormat::Png
        | AssetFormat::Jpeg
        | AssetFormat::Webp
        | AssetFormat::Gif
        | AssetFormat::Tiff => {
            decode_image(BufReader::new(file), format)?;
            Ok(())
        }
        AssetFormat::Exr | AssetFormat::Raw => {
            validate_image_file_size(format, file.metadata()?.len())?;
            let mut original = Vec::new();
            file.read_to_end(&mut original)?;
            decode_display_image(&original, format, None).map(|_| ())
        }
        AssetFormat::Txt | AssetFormat::Py | AssetFormat::Md | AssetFormat::Html => {
            validate_text(file)
        }
        AssetFormat::Pdf => validate_pdf(file),
        AssetFormat::Ai => validate_pdf(file).map_err(|error| match error {
            Error::Invalid(_) => {
                Error::Invalid("Save the Illustrator file with Create PDF Compatible File enabled")
            }
            other => other,
        }),
        AssetFormat::Svg | AssetFormat::Svgz | AssetFormat::Eps => vector::validate(file, format),
        AssetFormat::Docx => validate_docx(file),
        AssetFormat::Pptx => {
            let archive = zip::ZipArchive::new(file)
                .map_err(|_| Error::Invalid("Invalid PowerPoint package"))?;
            if archive.index_for_name("[Content_Types].xml").is_none()
                || archive.index_for_name("ppt/presentation.xml").is_none()
            {
                return Err(Error::Invalid("Invalid PowerPoint presentation"));
            }
            Ok(())
        }
        AssetFormat::Csv | AssetFormat::Tsv | AssetFormat::Xlsx => {
            crate::dataset::table_file(file, format, "Table").map(|_| ())
        }
        AssetFormat::Webm | AssetFormat::Mp4 | AssetFormat::Mov | AssetFormat::Mkv => {
            let bytes = file.metadata()?.len();
            crate::video::validate(file, bytes, format)
        }
        AssetFormat::Wav => {
            let bytes = file.metadata()?.len();
            crate::wav::validate(file, bytes)
        }
        AssetFormat::Opaque => Ok(()),
        _ => formats::validate(file, format),
    }
}

pub(crate) fn preview_image(original: Vec<u8>, format: AssetFormat) -> Result<AssetPreview> {
    encode_image_preview(decode_display_image(
        &original,
        format,
        Some(IMAGE_PREVIEW_EDGE),
    )?)
}

pub(crate) fn visual_thumbnail_bytes(
    original: Vec<u8>,
    format: AssetFormat,
    edge: u32,
) -> Result<AssetPreview> {
    if format.is_vector() {
        return vector::preview(format, original, edge);
    }
    encode_image_thumbnail(decode_display_image(&original, format, Some(edge))?, edge)
}

pub(crate) fn encode_image_preview(image: DynamicImage) -> Result<AssetPreview> {
    encode_image_thumbnail(image, IMAGE_PREVIEW_EDGE)
}

fn resize_for_display(image: DynamicImage, edge: u32) -> DynamicImage {
    if image.width().max(image.height()) > edge {
        image.thumbnail(edge, edge)
    } else {
        image
    }
}

fn encode_image_thumbnail(image: DynamicImage, edge: u32) -> Result<AssetPreview> {
    let thumbnail = resize_for_display(image, edge);
    let mut png = Cursor::new(Vec::new());
    thumbnail
        .write_to(&mut png, ImageFormat::Png)
        .map_err(|_| Error::Invalid("Could not encode the image preview"))?;
    Ok(AssetPreview::Image {
        png: png.into_inner(),
    })
}

fn decode_display_image(
    bytes: &[u8],
    format: AssetFormat,
    thumbnail_edge: Option<u32>,
) -> Result<DynamicImage> {
    match format {
        AssetFormat::Exr => rendered_images::decode_exr(bytes),
        AssetFormat::Raw => rendered_images::decode_raw(bytes, thumbnail_edge, false),
        AssetFormat::Heic | AssetFormat::Avif | AssetFormat::Psd => {
            formats::decode(bytes, format, thumbnail_edge.unwrap_or(2560))
        }
        AssetFormat::Psb => crate::project::psb_display(bytes, &mut || Ok(())),
        AssetFormat::Tiff => Ok(DynamicImage::ImageRgba8(
            decode_image(Cursor::new(bytes), format)?.into_rgba8(),
        )),
        _ => decode_image(Cursor::new(bytes), format),
    }
}

pub(crate) fn rendered_image_metadata(
    bytes: &[u8],
    format: AssetFormat,
    max_exif_bytes: usize,
) -> Result<(u32, u32, Option<Vec<u8>>)> {
    match format {
        AssetFormat::Raw => rendered_images::raw_metadata(bytes, max_exif_bytes),
        AssetFormat::Exr => {
            let [width, height] = rendered_images::exr_dimensions(bytes)?;
            Ok((width, height, None))
        }
        AssetFormat::Psd | AssetFormat::Psb => {
            let (width, height) = formats::photoshop_dimensions(bytes, format)?;
            Ok((width, height, None))
        }
        _ => Err(Error::Invalid("Image header is unavailable")),
    }
}

pub(crate) fn privacy_raw_display(bytes: &[u8]) -> Result<image::RgbaImage> {
    rendered_images::privacy_raw_display(bytes)
}

pub(crate) fn privacy_exr_display(bytes: &[u8]) -> Result<image::RgbImage> {
    rendered_images::privacy_exr_display(bytes)
}

pub(crate) fn privacy_heif_display(
    bytes: &[u8],
    format: AssetFormat,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<DynamicImage> {
    formats::decode_privacy_heif(bytes, format, checkpoint)
}

pub(crate) fn decode_image(
    input: impl BufRead + Seek,
    format: AssetFormat,
) -> Result<DynamicImage> {
    image_reader(input, format)?
        .decode()
        .map_err(|_| Error::Invalid("Image is damaged or exceeds decode limits"))
}

pub(crate) fn image_reader<R: BufRead + Seek>(
    mut input: R,
    format: AssetFormat,
) -> Result<ImageReader<R>> {
    let (expected, width, height) = image_header(&mut input, format)?;
    input.rewind()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(width);
    limits.max_image_height = Some(height);
    limits.max_alloc = Some(MAX_IMAGE_ALLOC);
    let mut reader = ImageReader::with_format(input, expected);
    reader.limits(limits);
    Ok(reader)
}

fn image_header(
    input: impl BufRead + Seek,
    format: AssetFormat,
) -> Result<(ImageFormat, u32, u32)> {
    let expected = match format {
        AssetFormat::Png => ImageFormat::Png,
        AssetFormat::Jpeg => ImageFormat::Jpeg,
        AssetFormat::Webp => ImageFormat::WebP,
        AssetFormat::Gif => ImageFormat::Gif,
        AssetFormat::Tiff => ImageFormat::Tiff,
        _ => return Err(Error::Invalid("Unsupported image format")),
    };
    let reader = ImageReader::new(input).with_guessed_format()?;
    if reader.format() != Some(expected) {
        return Err(Error::Invalid("Image data does not match the extension"));
    }
    let (width, height) = reader
        .into_dimensions()
        .map_err(|_| Error::Invalid("Invalid image header"))?;
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(Error::Invalid("Image exceeds the 40 megapixel limit"));
    }
    Ok((expected, width, height))
}

fn validate_text(file: &mut File) -> Result<()> {
    match validate_utf8_text(file) {
        Err(Error::Invalid(_)) if file.metadata()?.len() <= text_input::MAX_DOCUMENT_BYTES => {
            file.rewind()?;
            let mut bytes = Vec::new();
            file.take(text_input::MAX_DOCUMENT_BYTES + 1)
                .read_to_end(&mut bytes)?;
            if bytes.len() as u64 > text_input::MAX_DOCUMENT_BYTES {
                return Err(Error::Limit);
            }
            if text_input::decode(&bytes, true).is_some_and(|(text, _)| !text.contains('\0')) {
                Ok(())
            } else {
                Err(Error::Invalid(
                    "Text must use UTF-8, UTF-16 with a BOM, or recognizable Windows-1251 without NUL characters",
                ))
            }
        }
        result => result,
    }
}

fn validate_utf8_text(file: &mut File) -> Result<()> {
    let mut buffer = [0u8; 64 * 1024 + 3];
    let mut carry = 0;
    loop {
        let read = file.read(&mut buffer[carry..])?;
        if read == 0 {
            return if carry == 0 {
                Ok(())
            } else {
                Err(Error::Invalid("Text ends in an incomplete UTF-8 sequence"))
            };
        }
        let count = read + carry;
        if buffer[..count].contains(&0) {
            return Err(Error::Invalid("Text contains NUL bytes"));
        }
        match std::str::from_utf8(&buffer[..count]) {
            Ok(_) => carry = 0,
            Err(error) if error.error_len().is_none() => {
                carry = count - error.valid_up_to();
                buffer.copy_within(error.valid_up_to()..count, 0);
            }
            Err(_) => return Err(Error::Invalid("Text must be UTF-8")),
        }
    }
}

fn validate_pdf(file: &mut File) -> Result<()> {
    let mut header = [0; 8];
    file.read_exact(&mut header)
        .map_err(|_| Error::Invalid("Invalid PDF header"))?;
    if &header[..5] != b"%PDF-"
        || !matches!(header[5], b'1' | b'2')
        || header[6] != b'.'
        || !header[7].is_ascii_digit()
    {
        return Err(Error::Invalid("Invalid PDF header"));
    }
    let length = file.metadata()?.len();
    file.seek(SeekFrom::Start(length.saturating_sub(4096)))?;
    let mut tail = Vec::new();
    file.take(4096).read_to_end(&mut tail)?;
    if !tail.trim_ascii_end().ends_with(b"%%EOF") {
        return Err(Error::Invalid("PDF end marker is missing"));
    }
    Ok(())
}

fn validate_docx(file: &mut File) -> Result<()> {
    let mut archive =
        zip::ZipArchive::new(file).map_err(|_| Error::Invalid("Invalid DOCX package"))?;
    if archive.len() > 4096 {
        return Err(Error::Invalid("DOCX contains too many entries"));
    }
    let mut expanded = 0u64;
    for index in 0..archive.len() {
        let entry = archive
            .by_index_raw(index)
            .map_err(|_| Error::Invalid("Invalid DOCX entry"))?;
        expanded = expanded.saturating_add(entry.size());
        if expanded > MAX_BATCH_BYTES || entry.enclosed_name().is_none() || entry.is_symlink() {
            return Err(Error::Invalid(
                "DOCX package exceeds expansion limits or contains unsupported paths",
            ));
        }
    }
    for (path, root) in [
        ("[Content_Types].xml", "Types"),
        ("word/document.xml", "document"),
    ] {
        use quick_xml::{Reader, events::Event};
        const MAX_XML: u64 = 16 * 1024 * 1024;
        let member = archive
            .by_name(path)
            .map_err(|_| Error::Invalid("A required DOCX part is missing"))?;
        if !member.is_file() || member.size() == 0 || member.size() > MAX_XML {
            return Err(Error::Invalid("A required DOCX part exceeds its limit"));
        }
        let size = member.size();
        let mut xml = Vec::new();
        member
            .take(MAX_XML + 1)
            .read_to_end(&mut xml)
            .map_err(|_| Error::Invalid("Unable to decode DOCX document XML"))?;
        if xml.len() as u64 != size {
            return Err(Error::Invalid(
                "DOCX XML size does not match its package metadata",
            ));
        }
        let mut reader = Reader::from_reader(xml.as_slice());
        let mut depth = 0usize;
        let mut found_root = false;
        loop {
            let event = reader
                .read_event()
                .map_err(|_| Error::Invalid("Invalid DOCX document XML"))?;
            match event {
                Event::Start(ref element) | Event::Empty(ref element) if depth == 0 => {
                    if found_root || element.local_name().as_ref() != root {
                        return Err(Error::Invalid("Unexpected document element in DOCX XML"));
                    }
                    found_root = true;
                    if matches!(event, Event::Start(_)) {
                        depth = 1;
                    }
                }
                Event::Start(_) => depth += 1,
                Event::End(_) if depth > 0 => depth -= 1,
                Event::DocType(_) => {
                    return Err(Error::Invalid("DOCX XML declarations are not supported"));
                }
                Event::Eof => break,
                _ => {}
            }
            if depth > 256 {
                return Err(Error::Invalid("DOCX XML nesting limit exceeded"));
            }
        }
        if !found_root || depth != 0 {
            return Err(Error::Invalid("Incomplete DOCX document XML"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod exposure_scope_tests {
    use super::*;
    use crate::editor::ScopeSample;

    fn exported_samples(bytes: &[u8], encoding: u32) -> Vec<f32> {
        assert_eq!(&bytes[0..4], &1u32.to_le_bytes());
        assert_eq!(&bytes[4..8], &1u32.to_le_bytes());
        assert_eq!(&bytes[8..12], b"FEX1");
        assert_eq!(&bytes[12..16], &encoding.to_le_bytes());
        bytes[16..]
            .chunks_exact(4)
            .map(|sample| f32::from_le_bytes(sample.try_into().unwrap()))
            .collect()
    }

    #[test]
    fn exposure_scope_keeps_native_png16_code_values() {
        let pixel =
            image::ImageBuffer::from_pixel(1, 1, image::Rgba([4_201u16, 32_769, 60_924, 65_535]));
        let mut png = Cursor::new(Vec::new());
        DynamicImage::ImageRgba16(pixel)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let temp = crate::local_tool::Scratch::empty("exposure.raw").unwrap();
        let file = &temp.file;
        AssetStore::export_scope_pixel_bytes(
            png.into_inner(),
            AssetFormat::Png,
            file,
            ScopeSample::Native,
        )
        .unwrap();
        let bytes = std::fs::read(file).unwrap();
        let expected = [4_201u16, 32_769, 60_924, 65_535].map(|code| f32::from(code) / 65_535.);
        assert_eq!(exported_samples(&bytes, 3), expected);
    }

    #[test]
    fn exposure_scope_keeps_linear_exr_below_black_and_above_white() {
        let pixels = image::Rgba32FImage::from_pixel(1, 1, image::Rgba([-0.05, 0.18, 2.5, 1.0]));
        let exr = encode_linear_exr(&pixels).unwrap();
        let temp = crate::local_tool::Scratch::empty("exposure.raw").unwrap();
        let file = &temp.file;
        AssetStore::export_scope_pixel_bytes(exr, AssetFormat::Exr, file, ScopeSample::Exposure)
            .unwrap();
        let bytes = std::fs::read(file).unwrap();
        for (actual, expected) in exported_samples(&bytes, 1).iter().zip(pixels.as_raw()) {
            assert!((actual - expected).abs() < 0.0001);
        }
    }
}
