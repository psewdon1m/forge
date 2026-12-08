use std::{
    cell::RefCell,
    collections::HashMap,
    fs::File,
    io::{self, Read, Seek},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::video_color::{self, PixelFormat, PixelFormats};
use super::{
    ExifLocation,
    details::{ArchiveEntry, Format, Inspection, MAX_ARCHIVE_ENTRIES, Origin},
};
use crate::{
    Result,
    assets::MAX_FILE_BYTES,
    local_tool::{Scratch, executable, run_raw},
};

const OUTPUT_LIMIT: u64 = 512 * 1024;
const DEADLINE: Duration = Duration::from_secs(8);
pub(super) const MEDIA_DEMUXERS: &str =
    "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,flac,wav,ogg,aac,aiff,avi";
pub(super) const EMBEDDED_IMAGE_TAGS: [&str; 4] =
    ["JpgFromRaw", "PreviewImage", "ThumbnailImage", "OtherImage"];

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum ReaderIssue {
    ToolMissing,
    InputLimit,
    OutputLimit,
    TimedOut,
    ReaderFailed,
}

impl ReaderIssue {
    pub(super) fn code(self) -> &'static str {
        match self {
            Self::ToolMissing => "tool_missing",
            Self::InputLimit => "input_limit",
            Self::OutputLimit => "output_limit",
            Self::TimedOut => "timed_out",
            Self::ReaderFailed => "reader_failed",
        }
    }
}

pub(super) fn uses_exiftool(mime: &str) -> bool {
    !mime.starts_with("text/") && !matches!(mime, "application/json" | "image/svg+xml")
}

pub(super) fn reader_file_stamp(path: Option<&Path>) -> String {
    path.and_then(|path| {
        let data = path.metadata().ok()?;
        data.is_file().then(|| {
            format!(
                "{}:{}:{:?}",
                path.display(),
                data.len(),
                data.modified().ok()
            )
        })
    })
    .unwrap_or_default()
}

#[derive(Default)]
pub(super) struct Tools {
    pub(super) exiftool: Option<PathBuf>,
    pub(super) ffprobe: Option<PathBuf>,
    pub(super) archive: Option<PathBuf>,
    pixel_formats: RefCell<Option<HashMap<String, PixelFormat>>>,
}

impl Tools {
    pub(super) fn enrich_image(
        &self,
        value: &mut Inspection,
        name: &str,
        bytes: &[u8],
        deadline: std::time::Instant,
    ) -> Result<bool> {
        let Some(tool) = self.exiftool.as_deref() else {
            return Ok(true);
        };
        let scratch = Scratch::new(name, bytes)?;
        let fields = exif_with_limits(
            tool,
            &scratch,
            deadline
                .saturating_duration_since(std::time::Instant::now())
                .min(DEADLINE),
            &mut || Ok(()),
        )?;
        if let Some(fields) = fields {
            apply_exif(value, &fields);
            Ok(false)
        } else {
            Ok(true)
        }
    }

    pub(super) fn detect() -> Self {
        Self {
            exiftool: executable("FORGE_METADATA_EXIFTOOL", "exiftool"),
            ffprobe: executable("FORGE_METADATA_FFPROBE", "ffprobe"),
            archive: executable("FORGE_METADATA_7Z", "7z"),
            ..Self::default()
        }
    }

    pub(super) fn stamp(&self) -> String {
        [&self.exiftool, &self.ffprobe, &self.archive]
            .into_iter()
            .map(|path| reader_file_stamp(path.as_deref()))
            .collect::<Vec<_>>()
            .join("|")
    }

    pub(super) fn enrich(
        &self,
        value: &mut Inspection,
        format: Format,
        name: &str,
        bytes: &[u8],
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Option<String>> {
        let inspect_exif = self.exiftool.is_some() && uses_exiftool(&value.mime);
        let inspect_streams = self.ffprobe.is_some() && format.media;
        let inspect_pdf = value.mime == "application/pdf";
        let inspect_archive = value.mime == "application/x-7z-compressed" && self.archive.is_some();
        let inspect_signature = cfg!(windows) && value.tag("Certificate table") == Some("Present");
        if !inspect_exif
            && !inspect_streams
            && !inspect_pdf
            && !inspect_archive
            && !inspect_signature
        {
            if value.mime == "application/x-7z-compressed" {
                return Ok(Some(
                    "7-Zip is unavailable. Archive contents were not inspected.".into(),
                ));
            }
            if value.is_raw() {
                return Ok(Some(
                    "ExifTool is unavailable. Showing native RAW metadata.".into(),
                ));
            }
            return Ok(format
                .media
                .then(|| "FFprobe is unavailable. Showing native fields where available.".into()));
        }
        let scratch = Scratch::new(name, bytes)?;
        #[cfg(windows)]
        if inspect_signature {
            value.field(
                "Binary",
                Origin::Derived,
                "Authenticode",
                super::windows::authenticode(&scratch.file),
            );
        }
        let mut issue = None;
        if value.mime == "application/x-7z-compressed" && !inspect_archive {
            issue = Some("7-Zip is unavailable. Archive contents were not inspected.".into());
        }
        if inspect_archive {
            let tool = self.archive.as_deref().expect("checked");
            let name = scratch
                .file
                .file_name()
                .and_then(|name| name.to_str())
                .expect("generated filename");
            let args = ["l", "-slt", "-ba", "-sccUTF-8", "-p-", "--", name];
            let output = run_raw(
                tool,
                &scratch.directory,
                &args,
                Stdio::null(),
                (DEADLINE, 4 * 1024 * 1024),
                checkpoint,
            )?;
            if let Some(text) = output.and_then(|bytes| String::from_utf8(bytes).ok()) {
                archive_fields(value, &text);
            } else {
                issue = Some(
                    "The 7-Zip directory is encrypted, unavailable, or exceeds the reading limits."
                        .into(),
                );
            }
        }
        if inspect_pdf {
            let path = std::env::current_exe()?;
            let input = File::open(&scratch.file)?;
            let parsed = run(
                &path,
                &scratch,
                &["--inspect-pdf-metadata"],
                input.into(),
                checkpoint,
            )?
            .and_then(|data| serde_json::from_value::<Vec<(String, String)>>(data).ok());
            if let Some(fields) = parsed {
                for (label, text) in fields {
                    let origin = if label == "Page count"
                        || label.starts_with("Fonts")
                        || label.starts_with("Page sizes")
                        || matches!(
                            label.as_str(),
                            "Signature dictionaries"
                                | "Comments"
                                | "Embedded file specifications"
                                | "Restricted operations"
                        ) {
                        Origin::Derived
                    } else {
                        Origin::Embedded
                    };
                    value.field("Document", origin, &label, text);
                }
            } else if !inspect_exif {
                issue = Some("The PDF structure could not be read within its limits.".into());
            }
        }
        if inspect_exif {
            match exif(
                self.exiftool.as_deref().expect("checked"),
                &scratch,
                checkpoint,
            )? {
                Some(fields) => apply_exif(value, &fields),
                None if !format.media
                    && !matches!(
                        value.format.as_str(),
                        "Autodesk FBX" | "USDA" | "USDC" | "USDZ"
                    ) =>
                {
                    issue = Some("ExifTool returned no usable tags for this file.".into())
                }
                None => {}
            }
        }
        if inspect_streams {
            if !self.probe(&scratch, File::open(&scratch.file)?, value, checkpoint)? {
                issue = Some("FFprobe could not inspect the streams within its limits.".into());
            }
        } else if format.media {
            issue = Some(
                "FFprobe is unavailable. Showing native and embedded fields where available."
                    .into(),
            );
        }
        Ok(issue)
    }

    pub(super) fn inspect_open_media(
        &self,
        value: &mut Inspection,
        file: File,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<bool> {
        if self.ffprobe.is_none() {
            return Ok(false);
        }
        let scratch = Scratch::new("stream.bin", &[])?;
        self.probe(&scratch, file, value, checkpoint)
    }

    pub(super) fn inspect_video(
        &self,
        value: &mut Inspection,
        name: &str,
        mut input: File,
        keep_exif: bool,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Option<String>> {
        let scratch = Scratch::new(name, &[])?;
        if let Some(program) = self.exiftool.as_deref().filter(|_| keep_exif) {
            let mut copy = File::create(&scratch.file)?;
            io::copy(&mut (&mut input).take(MAX_FILE_BYTES), &mut copy)?;
            drop(copy);
            input.rewind()?;
            if let Some(fields) = exif(program, &scratch, checkpoint)? {
                apply_exif(value, &fields);
            }
        }
        if self.ffprobe.is_none() {
            return Ok(Some(
                "FFprobe is unavailable. Showing native and embedded fields where available."
                    .into(),
            ));
        }
        Ok((!self.probe(&scratch, input, value, checkpoint)?)
            .then(|| "FFprobe could not inspect the streams within its limits.".into()))
    }

    pub(super) fn location(&self, name: &str, bytes: &[u8]) -> Result<Option<ExifLocation>> {
        let Some(executable) = self.exiftool.as_deref() else {
            return Ok(None);
        };
        let scratch = Scratch::new(name, bytes)?;
        Ok(exif(executable, &scratch, &mut || Ok(()))?
            .as_ref()
            .and_then(exif_location))
    }
    fn probe(
        &self,
        scratch: &Scratch,
        input: File,
        value: &mut Inspection,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<bool> {
        let Some(program) = self.ffprobe.as_deref() else {
            return Ok(false);
        };
        let args = [
            "-v",
            "error",
            "-protocol_whitelist",
            "fd",
            "-format_whitelist",
            MEDIA_DEMUXERS,
            "-probesize",
            "8000000",
            "-analyzeduration",
            "5000000",
            "-of",
            "json",
            "-show_format",
            "-show_streams",
            "-i",
            "fd:",
        ];
        let Some(output) = run(program, scratch, &args, input.into(), checkpoint)? else {
            return Ok(false);
        };
        if video_color::has_pixel_format(&output) && self.pixel_formats.borrow().is_none() {
            let formats = run(
                program,
                scratch,
                &["-v", "error", "-show_pixel_formats", "-of", "json"],
                Stdio::null(),
                checkpoint,
            )?
            .and_then(|data| serde_json::from_value::<PixelFormats>(data).ok())
            .map(PixelFormats::by_name)
            .unwrap_or_default();
            self.pixel_formats.replace(Some(formats));
        }
        apply_probe(value, &output, self.pixel_formats.borrow().as_ref());
        Ok(true)
    }
}

fn exif(
    program: &Path,
    scratch: &Scratch,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<Option<Map<String, Value>>> {
    exif_with_limits(program, scratch, DEADLINE, checkpoint)
}

fn exif_with_limits(
    program: &Path,
    scratch: &Scratch,
    deadline: Duration,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<Option<Map<String, Value>>> {
    let name = scratch
        .file
        .file_name()
        .and_then(|name| name.to_str())
        .expect("generated filename");
    let args = [
        "-config",
        "",
        "-j",
        "-G1",
        "-s",
        "-a",
        "-fast2",
        "-GPSLatitude#",
        "-GPSLongitude#",
        "-GPSAltitude#",
        "-GPSAltitudeRef#",
        "-GPSImgDirection#",
        "-all",
        "--",
        name,
    ];
    let json: Option<Value> = run_raw(
        program,
        &scratch.directory,
        &args,
        Stdio::null(),
        (deadline, OUTPUT_LIMIT),
        checkpoint,
    )?
    .and_then(|bytes| serde_json::from_slice(&bytes).ok());
    Ok(json.and_then(|json| match json {
        Value::Array(mut files) => files.pop()?.as_object().cloned(),
        _ => None,
    }))
}

fn run(
    program: &Path,
    scratch: &Scratch,
    args: &[&str],
    input: Stdio,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<Option<Value>> {
    Ok(run_raw(
        program,
        &scratch.directory,
        args,
        input,
        (DEADLINE, OUTPUT_LIMIT),
        checkpoint,
    )?
    .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()))
}

fn plain(value: &Value) -> Option<String> {
    match value {
        Value::String(text) if text.len() <= 8192 && !text.starts_with("(Binary data") => {
            Some(text.to_owned())
        }
        Value::Number(num) => Some(num.to_string()),
        Value::Bool(value) => Some(value.to_string()),
        Value::Array(list) => Some(
            list.iter()
                .take(24)
                .filter_map(|value| {
                    if value.is_object() || value.is_array() {
                        None
                    } else {
                        plain(value)
                    }
                })
                .collect::<Vec<_>>()
                .join(", "),
        ),
        _ => None,
    }
}

fn lookup<'a>(tags: &'a Map<String, Value>, names: &[&str]) -> Option<&'a Value> {
    tagged_value(tags, names).map(|(_, value)| value)
}

fn tagged_value<'a>(
    tags: &'a Map<String, Value>,
    names: &[&str],
) -> Option<(&'a String, &'a Value)> {
    for name in names {
        if let Some(found) = tags.get_key_value(*name) {
            return Some(found);
        }
        if let Some(found) = tags
            .iter()
            .find(|(key, _)| key.rsplit(':').next() == Some(*name))
        {
            return Some(found);
        }
    }
    None
}

fn exif_location(tags: &Map<String, Value>) -> Option<ExifLocation> {
    let number = |name| {
        let v = lookup(tags, &[name])?;
        v.as_f64().or_else(|| v.as_str()?.parse().ok())
    };
    let (lat, lon) = (number("GPSLatitude")?, number("GPSLongitude")?);
    if !(lat.is_finite() && lon.is_finite() && lat.abs() <= 90.0 && lon.abs() <= 180.0) {
        return None;
    }
    let altitude = number("GPSAltitude")
        .filter(|value| value.is_finite())
        .map(|value| {
            if number("GPSAltitudeRef") == Some(1.0) {
                -value.abs()
            } else {
                value
            }
        });
    let direction = number("GPSImgDirection").filter(|value| (0.0..360.0).contains(value));
    Some(ExifLocation {
        latitude: lat,
        longitude: lon,
        altitude,
        direction,
        direction_reference: direction
            .and_then(|_| lookup(tags, &["GPSImgDirectionRef"]).and_then(plain)),
    })
}

fn apply_exif(value: &mut Inspection, tags: &Map<String, Value>) {
    if let (Some(kind), Some(mime)) = (
        lookup(tags, &["File:FileType"]).and_then(Value::as_str),
        lookup(tags, &["File:MIMEType"]).and_then(Value::as_str),
    ) && matches!(value.format.as_str(), "Unknown" | "TIFF" | "HEIF" | "ZIP")
    {
        value.set_format(kind, mime);
        value.field("General", Origin::Derived, "Detected by", "ExifTool");
    }
    if value.mime.starts_with("image/") {
        let dimension = |tags_list: &[&str]| {
            plain(lookup(tags, tags_list)?)
                .filter(|v| v.len() < 16)?
                .parse::<u32>()
                .ok()
                .filter(|n| *n > 0)
        };
        if value.dimensions.is_none() && value.is_raw() {
            value.dimensions = lookup(tags, &["RawImageCroppedSize", "DefaultCropSize"])
                .and_then(|size| match size {
                    Value::Array(parts) => {
                        Some([parts.first()?.as_u64()?, parts.get(1)?.as_u64()?])
                    }
                    Value::String(size) => {
                        let (w, h) = size.split_once(['x', ' '])?;
                        Some([w.parse().ok()?, h.parse().ok()?])
                    }
                    _ => None,
                })
                .and_then(|[w, h]| Some([u32::try_from(w).ok()?, u32::try_from(h).ok()?]))
                .filter(|[w, h]| *w > 0 && *h > 0);
        }
        if value.dimensions.is_none()
            && !value.is_raw()
            && let (Some(width), Some(height)) = (
                dimension(&["ExifImageWidth", "ImageWidth"]),
                dimension(&["ExifImageHeight", "ImageHeight"]),
            )
        {
            value.dimensions = Some([width, height]);
        }
        describe_embedded_image(value, tags);
        if value.is_raw() {
            describe_raw(value, tags);
        }
    }
    value.location |= exif_location(tags).is_some();
    for (group, tag, label) in [
        ("Camera", "Make", "Camera make"),
        ("Camera", "Model", "Camera model"),
        ("Camera", "SerialNumber", "Camera serial number"),
        ("Camera", "LensModel", "Lens model"),
        ("Camera", "LensID", "Lens identification"),
        ("Camera", "ExposureTime", "Exposure"),
        ("Camera", "FNumber", "Aperture"),
        ("Camera", "ISO", "ISO"),
        ("Camera", "FocalLength", "Focal length"),
        ("Camera", "ExposureCompensation", "Exposure compensation"),
        ("Camera", "WhiteBalance", "White balance"),
        ("Camera", "Flash", "Flash"),
        ("Camera", "MeteringMode", "Metering mode"),
        ("Camera", "FocusMode", "Focus mode"),
        ("Camera", "ExposureProgram", "Exposure program"),
        ("Camera", "Orientation", "Orientation"),
        ("Camera", "DateTimeOriginal", "Capture date"),
        ("Color", "ColorSpace", "Color space"),
        ("Color", "ProfileDescription", "ICC profile"),
        ("Color", "ProfileVersion", "ICC profile version"),
        ("Color", "BitsPerSample", "Bits per sample"),
        ("Color", "ColorComponents", "Color components"),
        ("Color", "ColorMode", "Color mode"),
        ("Color", "BitDepth", "Bit depth"),
        ("Color", "YCbCrSubSampling", "Chroma subsampling"),
        ("General", "Compression", "Compression"),
        ("General", "Software", "Software"),
        ("General", "ProcessingSoftware", "Processing software"),
        ("General", "XMPToolkit", "XMP toolkit"),
        ("General", "HistorySoftwareAgent", "Editing applications"),
        ("Color", "ColorSpaceData", "ICC color model"),
        ("Color", "ProfileCMMType", "ICC color management engine"),
        ("General", "Artist", "Artist"),
        ("General", "Copyright", "Copyright"),
        ("General", "Rights", "Rights"),
        ("General", "UsageTerms", "License terms"),
        ("General", "Keywords", "Keywords"),
        ("General", "CreatorTool", "Creator tool"),
        ("General", "HistoryAction", "Recorded edit actions"),
        ("Document", "Title", "Title"),
        ("Document", "Author", "Author"),
        ("Document", "Subject", "Subject"),
        ("Document", "PDF:Creator", "Creator"),
        ("Document", "PDF:Producer", "Producer"),
        ("Document", "XMP-dc:Creator", "Author"),
        ("Document", "Encryption", "Encryption"),
        ("Document", "PageCount", "Page count"),
        ("Document", "PDFVersion", "PDF version"),
        ("Document", "CreateDate", "Embedded creation date"),
        ("Document", "ModifyDate", "Embedded modification date"),
        ("Document", "HasSignatures", "Embedded signatures"),
        ("Document", "UserAccess", "Allowed operations"),
        ("Document", "Description", "Description"),
        ("Document", "Rights", "Document rights"),
        ("Binary", "FileVersion", "Binary file version"),
        ("Binary", "ProductName", "Product name"),
        ("Binary", "CompanyName", "Company name"),
        ("Binary", "ImageVersion", "Binary image version"),
        ("Font", "FontFamily", "Font family"),
        ("Font", "FontSubfamily", "Style"),
        ("Font", "License", "License"),
        ("Font", "LicenseInfoURL", "License URL"),
        ("Audio", "Artist", "Artist"),
        ("Audio", "Album", "Album"),
        ("Audio", "Genre", "Genre"),
        ("Audio", "Comment", "Comment"),
        ("Audio", "Year", "Release year"),
        ("Archive", "ZipFileName", "Archive entry name"),
        ("Archive", "ZipRequiredVersion", "ZIP version required"),
    ] {
        if (group == "Camera" && !value.mime.starts_with("image/"))
            || (group == "Audio" && !value.mime.starts_with("audio/"))
            || (group == "Color" && tag == "BitDepth" && value.mime.starts_with("video/"))
            || (group == "Color" && value.is_raw())
            || (group == "General" && tag == "Compression" && value.is_raw())
            || (group == "Binary" && !value.mime.contains("executable"))
            || (group == "Font" && !value.mime.starts_with("font/"))
        {
            continue;
        }
        let candidate = if group == "Audio" {
            ["ID3v2_4", "ID3v2_3", "ID3v2_2"]
                .iter()
                .find_map(|id3| tags.get_key_value(&format!("{id3}:{tag}")))
                .or_else(|| tagged_value(tags, &[tag]))
        } else {
            tagged_value(tags, &[tag])
        };
        if let Some((key, raw)) = candidate
            && let Some(text) = plain(raw)
            && !(group == "Audio" && tag == "Genre" && text == "None")
        {
            value.extracted_field(group, label, text, key);
        }
    }
}

fn describe_embedded_image(value: &mut Inspection, tags: &Map<String, Value>) {
    let Some(tag) = EMBEDDED_IMAGE_TAGS
        .into_iter()
        .find(|name| lookup(tags, &[*name]).is_some())
    else {
        return;
    };
    value.embedded_image = Some(tag.into());
    value.field("Embedded image", Origin::Embedded, "Image tag", tag);
    if let Some(text) = lookup(tags, &[tag]).and_then(Value::as_str)
        && let Some(size) = text
            .strip_prefix("(Binary data ")
            .and_then(|text| text.split_ascii_whitespace().next())
            .and_then(|size| size.parse::<u64>().ok())
    {
        value.field("Embedded image", Origin::Embedded, "Image bytes", size);
    }
    if value.mime == "image/x-fuji-raf" && tag == "PreviewImage" {
        for (key, label) in [
            ("File:ImageWidth", "Encoded width"),
            ("File:ImageHeight", "Encoded height"),
            ("File:BitsPerSample", "Bit depth"),
            ("File:ColorComponents", "Channels"),
            ("File:YCbCrSubSampling", "Chroma subsampling"),
            ("ExifIFD:ColorSpace", "Color space"),
        ] {
            if let Some(text) = tags.get(key).and_then(plain) {
                value.field("Embedded image", Origin::Embedded, label, text);
            }
        }
        value.field("Embedded image", Origin::Embedded, "Image format", "JPEG");
    }
}

fn describe_raw(value: &mut Inspection, tags: &Map<String, Value>) {
    if let Some([w, h]) = value.dimensions {
        value.field(
            "RAW",
            Origin::Embedded,
            "Image dimensions",
            format!("{w} × {h} px"),
        );
    }
    for (keys, label) in [
        (
            &["RawImageCroppedSize", "DefaultCropSize"][..],
            "Sensor crop",
        ),
        (
            &["RawImageFullSize", "RawImageSize"],
            "Full sensor dimensions",
        ),
        (&["RAFCompression", "RawCompression"], "RAW compression"),
        (&["CFARepeatPatternDim"], "CFA dimensions"),
        (&["CFAPattern2", "CFAPattern"], "CFA pattern"),
        (&["BlackLevel"], "Black level"),
        (&["WhiteLevel"], "White level"),
        (&["AsShotNeutral"], "As-shot neutral"),
        (&["ColorMatrix1"], "Camera color matrix 1"),
        (&["ColorMatrix2"], "Camera color matrix 2"),
    ] {
        if let Some(text) = lookup(tags, keys).and_then(plain) {
            value.field("RAW", Origin::Embedded, label, text);
        }
    }
    let raw_group = tags.iter().find_map(|(key, entry)| {
        let group = key.strip_suffix(":PhotometricInterpretation")?;
        let description = entry.as_str()?;
        (description.contains("Color Filter Array") || description.contains("Linear Raw"))
            .then_some(group)
    });
    let depth = lookup(
        tags,
        &["FujiIFD:BitsPerSample", "RawBitDepth", "RawBitsPerSample"],
    )
    .or_else(|| raw_group.and_then(|group| tags.get(&format!("{group}:BitsPerSample"))));
    if let Some(depth) = depth.and_then(plain) {
        value.field("RAW", Origin::Embedded, "Sensor bit depth", depth);
    }
}

fn apply_probe(
    value: &mut Inspection,
    probe: &Value,
    formats: Option<&HashMap<String, PixelFormat>>,
) {
    let mut counts: std::collections::BTreeMap<&str, usize> = std::collections::BTreeMap::new();
    if let Some(streams) = probe.get("streams").and_then(Value::as_array) {
        for stream in streams.iter().take(128) {
            let Some(kind) = stream.get("codec_type").and_then(Value::as_str) else {
                continue;
            };
            let attached = stream
                .pointer("/disposition/attached_pic")
                .is_some_and(|flag| flag.as_u64() == Some(1) || flag.as_bool() == Some(true));
            if attached {
                *counts.entry("attached picture").or_default() += 1;
                if value.mime.starts_with("audio/") && value.embedded_image.is_none() {
                    value.field("Audio", Origin::Embedded, "Embedded cover", "Available");
                    value.embedded_image = Some("Audio cover".into());
                    value.field(
                        "Embedded image",
                        Origin::Embedded,
                        "Image tag",
                        "Audio cover",
                    );
                    for (key, label) in [
                        ("codec_name", "Image format"),
                        ("width", "Encoded width"),
                        ("height", "Encoded height"),
                    ] {
                        if let Some(text) = stream.get(key).and_then(plain) {
                            value.field("Embedded image", Origin::Embedded, label, text);
                        }
                    }
                }
                continue;
            }
            *counts.entry(kind).or_default() += 1;
            let group = match kind {
                "video" => "Video",
                "audio" => "Audio",
                "subtitle" => "Subtitles",
                _ => "Container",
            };
            if value.dimensions.is_none()
                && kind == "video"
                && let (Some(width), Some(height)) = (
                    stream.get("width").and_then(Value::as_u64),
                    stream.get("height").and_then(Value::as_u64),
                )
                && let (Ok(width), Ok(height)) = (u32::try_from(width), u32::try_from(height))
            {
                value.dimensions = Some([width, height]);
            }
            let index = stream.get("index").and_then(Value::as_u64).unwrap_or(0) + 1;
            if kind == "video" {
                video_color::apply(value, stream, index, formats);
            }
            for (key, label) in [
                ("codec_name", "Codec"),
                ("profile", "Profile"),
                ("bit_rate", "Bit rate (bps)"),
                ("bits_per_raw_sample", "Raw sample bits"),
                ("bits_per_sample", "Sample bits"),
                ("sample_aspect_ratio", "Pixel aspect ratio"),
                ("display_aspect_ratio", "Display aspect ratio"),
                ("width", "Width"),
                ("height", "Height"),
                ("avg_frame_rate", "Average FPS"),
                ("r_frame_rate", "Base frame rate"),
                ("duration", "Duration (s)"),
                ("sample_rate", "Sample rate (Hz)"),
                ("channels", "Channels"),
                ("channel_layout", "Channel layout"),
                ("time_base", "Time base"),
                ("nb_frames", "Frames"),
                ("codec_tag_string", "Codec tag"),
            ] {
                if kind == "video" && matches!(key, "bits_per_raw_sample" | "bits_per_sample") {
                    continue;
                }
                if kind != "video" && matches!(key, "avg_frame_rate" | "r_frame_rate") {
                    continue;
                }
                if let Some(text) = stream
                    .get(key)
                    .and_then(plain)
                    .filter(|v| !matches!(v.as_str(), "N/A" | "0/0"))
                {
                    let origin = if matches!(key, "avg_frame_rate" | "bit_rate" | "duration") {
                        Origin::Derived
                    } else {
                        Origin::Embedded
                    };
                    value.field(group, origin, &format!("{index} · {label}"), text);
                }
            }
            for (tag, label) in [
                ("language", "Language"),
                ("timecode", "Timecode"),
                ("title", "Track title"),
                ("creation_time", "Track creation time"),
                ("encoder", "Encoding application"),
                ("writing_library", "Writing library"),
                ("handler_name", "Track handler"),
            ] {
                if let Some(text) = stream
                    .get("tags")
                    .and_then(|tags| tags.get(tag))
                    .and_then(plain)
                {
                    value.field(group, Origin::Embedded, &format!("{index} · {label}"), text);
                }
            }
            if kind == "audio"
                && let Some(codec) = stream.get("codec_name").and_then(Value::as_str)
                && let Some(compression) = audio_compression(codec, stream)
            {
                value.field(
                    "Audio",
                    Origin::Derived,
                    &format!("{index} · Encoding"),
                    compression,
                );
            }
        }
    }
    for (kind, count) in counts {
        if let Some(label) = match kind {
            "audio" => Some("Audio tracks"),
            "video" => Some("Video streams"),
            "subtitle" => Some("Subtitle tracks"),
            "attachment" => Some("Attachments"),
            "attached picture" => Some("Attached pictures"),
            _ => None,
        } {
            value.field("Container", Origin::Derived, label, count);
        }
    }
    if let Some(format) = probe.get("format") {
        for (key, label) in [
            ("format_long_name", "Container"),
            ("duration", "Duration (s)"),
            ("bit_rate", "Overall bit rate (bps)"),
        ] {
            if let Some(text) = format.get(key).and_then(plain) {
                value.field("Container", Origin::Derived, label, text);
            }
        }
        for (key, label) in [
            ("title", "Title"),
            ("creation_time", "Container creation time"),
            ("timecode", "Timecode"),
            ("artist", "Artist"),
            ("album", "Album"),
            ("genre", "Genre"),
            ("date", "Release date"),
            ("comment", "Comment"),
        ] {
            if let Some(text) = format
                .get("tags")
                .and_then(|tags| tags.get(key))
                .and_then(plain)
            {
                value.field("Container", Origin::Embedded, label, text);
            }
        }
    }
}

fn audio_compression(codec: &str, stream: &Value) -> Option<&'static str> {
    match codec {
        "flac" | "alac" | "wavpack" | "ape" | "truehd" | "mlp" | "tta" | "shorten" => {
            Some("Lossless")
        }
        "dts" if stream.get("profile").and_then(Value::as_str) == Some("DTS-HD MA") => {
            Some("Lossless")
        }
        "aac" | "mp3" | "mp2" | "opus" | "vorbis" | "ac3" | "eac3" | "dts" => Some("Lossy"),
        "pcm_alaw" | "pcm_mulaw" => Some("Lossy companding"),
        codec if codec.starts_with("pcm_") => Some("Uncompressed PCM"),
        codec if codec.starts_with("adpcm_") => Some("Lossy"),
        _ => None,
    }
}

fn archive_fields(value: &mut Inspection, text: &str) {
    let mut entries = 0usize;
    let mut size = 0u64;
    let mut packed = 0u64;
    let mut encrypted = 0usize;
    let mut names = Vec::new();
    let mut current: Option<ArchiveEntry> = None;
    for line in text.lines().chain(std::iter::once("")) {
        if (line.is_empty() || line.starts_with("Path = "))
            && let Some(entry) = current.take()
        {
            entries += 1;
            size = size.saturating_add(entry.bytes.unwrap_or_default());
            packed = packed.saturating_add(entry.packed_bytes.unwrap_or_default());
            encrypted += usize::from(entry.encrypted);
            if names.len() < 32 {
                names.push(entry.name.clone());
            }
            if value.archive_entries.len() < MAX_ARCHIVE_ENTRIES {
                value.archive_entries.push(entry);
            }
        }
        let Some((key, field)) = line.split_once(" = ") else {
            continue;
        };
        match key {
            "Path" => {
                current = Some(ArchiveEntry {
                    name: field.chars().take(240).collect(),
                    bytes: None,
                    packed_bytes: None,
                    encrypted: false,
                })
            }
            "Size" => {
                if let Some(entry) = current.as_mut() {
                    entry.bytes = field.parse().ok();
                }
            }
            "Packed Size" => {
                if let Some(entry) = current.as_mut() {
                    entry.packed_bytes = field.parse().ok();
                }
            }
            "Encrypted" => {
                if let Some(entry) = current.as_mut() {
                    entry.encrypted = field == "+";
                }
            }
            _ => {}
        }
    }
    value.field("Archive", Origin::Embedded, "Archive entries", entries);
    value.field(
        "Archive",
        Origin::Embedded,
        "First entries",
        names.join("\n"),
    );
    value.field("Archive", Origin::Derived, "Uncompressed bytes", size);
    value.field("Archive", Origin::Derived, "Compressed bytes", packed);
    value.field("Archive", Origin::Derived, "Encrypted entries", encrypted);
    if size > 0 {
        value.field(
            "Archive",
            Origin::Derived,
            "Compressed size ratio",
            format!("{:.1}%", packed as f64 * 100.0 / size as f64),
        );
    }
}
