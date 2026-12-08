use std::{
    collections::BTreeMap,
    io::{Cursor, Read},
    path::Path,
    time::UNIX_EPOCH,
};

use serde::{Deserialize, Serialize};

use crate::project::privacy::coverage::CoverageLedger;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Inspection {
    pub format: String,
    pub mime: String,
    pub fields: Vec<Field>,
    pub fingerprint: String,
    #[serde(default, skip_serializing_if = "CoverageLedger::is_empty")]
    pub coverage: CoverageLedger,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dimensions: Option<[u32; 2]>,
    #[serde(default)]
    pub location: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embedded_image: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub archive_entries: Vec<ArchiveEntry>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ArchiveEntry {
    pub name: String,
    pub bytes: Option<u64>,
    pub packed_bytes: Option<u64>,
    pub encrypted: bool,
}

pub(super) const MAX_ARCHIVE_ENTRIES: usize = 4096;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Field {
    pub group: String,
    pub origin: Origin,
    pub label: String,
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_tag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protection: Option<super::protected::Protection>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum Origin {
    Filesystem,
    Embedded,
    Derived,
}

#[derive(Clone, Copy)]
pub(super) struct Format {
    label: &'static str,
    mime: &'static str,
    signature: &'static str,
    pub media: bool,
}

fn kind(label: &'static str, mime: &'static str, signature: &'static str) -> Format {
    Format {
        label,
        mime,
        signature,
        media: mime.starts_with("audio/") || mime.starts_with("video/"),
    }
}

pub(super) fn detect(bytes: &[u8], name: &str) -> Format {
    let ext = Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let starts = |value| bytes.starts_with(value);
    if starts(crate::assets::FBX_BINARY) || (ext == "fbx" && crate::assets::is_fbx_header(bytes)) {
        return kind("Autodesk FBX", "application/vnd.autodesk.fbx", "FBX");
    }
    if let Some(layer) = crate::assets::usd_layer(bytes) {
        return kind(layer, "model/vnd.usd", layer);
    }
    if starts(b"\x89PNG\r\n\x1a\n") {
        return kind("PNG", "image/png", "PNG");
    }
    if starts(b"\xff\xd8\xff") {
        return kind("JPEG", "image/jpeg", "JPEG SOI");
    }
    if starts(b"GIF87a") || starts(b"GIF89a") {
        return kind("GIF", "image/gif", "GIF");
    }
    if starts(b"8BPS") {
        return kind("Photoshop", "image/vnd.adobe.photoshop", "8BPS");
    }
    if starts(b"\x76\x2f\x31\x01") {
        return kind("OpenEXR", "image/x-exr", "OpenEXR");
    }
    if starts(b"II+\0") || starts(b"MM\0+") {
        return kind("TIFF", "image/tiff", "BigTIFF");
    }
    if starts(b"II*\0") || starts(b"MM\0*") {
        return if bytes.get(8..10) == Some(b"CR") {
            kind("Canon RAW / CR2", "image/x-canon-cr2", "TIFF / CR2")
        } else {
            kind("TIFF", "image/tiff", "TIFF")
        };
    }
    if starts(b"FUJIFILMCCD-RAW") {
        return kind("Fujifilm RAW / RAF", "image/x-fuji-raf", "RAF");
    }
    if starts(b"RIFF") {
        match bytes.get(8..12) {
            Some(b"WEBP") => return kind("WebP", "image/webp", "RIFF / WebP"),
            Some(b"WAVE") => return kind("WAV", "audio/wav", "RIFF / WAVE"),
            Some(b"AVI ") => return kind("AVI", "video/x-msvideo", "RIFF / AVI"),
            _ => {}
        }
    }
    if starts(b"RF64") && bytes.get(8..12) == Some(b"WAVE") {
        return kind("RF64", "audio/wav", "RF64 / WAVE");
    }
    if bytes.get(4..8) == Some(b"ftyp") {
        return match bytes.get(8..12) {
            Some(b"crx ") => kind("Canon RAW / CR3", "image/x-canon-cr3", "ISO BMFF / crx"),
            Some(b"heic" | b"heix" | b"hevc" | b"hevx") => {
                kind("HEIC", "image/heic", "ISO BMFF / HEVC")
            }
            Some(b"avif" | b"avis") => kind("AVIF", "image/avif", "ISO BMFF / AV1"),
            Some(b"mif1" | b"msf1") => kind("HEIF", "image/heif", "ISO BMFF / HEIF"),
            Some(b"qt  ") => kind("QuickTime / MOV", "video/quicktime", "ISO BMFF / QuickTime"),
            Some(b"M4A " | b"M4B ") => kind("MPEG-4 Audio", "audio/mp4", "ISO BMFF / Audio"),
            _ => kind("MPEG-4", "video/mp4", "ISO BMFF"),
        };
    }
    if matches!(
        bytes.get(4..8),
        Some(b"moov" | b"mdat" | b"wide" | b"free" | b"skip")
    ) && matches!(ext.as_str(), "mov" | "prores")
    {
        return kind("QuickTime / MOV", "video/quicktime", "QuickTime atom");
    }
    if starts(b"\x1a\x45\xdf\xa3") {
        return if bytes
            .get(..bytes.len().min(128))
            .is_some_and(|b| b.windows(4).any(|w| w == b"webm"))
        {
            kind("WebM", "video/webm", "EBML / WebM")
        } else {
            kind("Matroska", "video/x-matroska", "EBML")
        };
    }
    if starts(b"fLaC") {
        return kind("FLAC", "audio/flac", "FLAC");
    }
    if starts(b"ID3")
        || bytes
            .get(..2)
            .is_some_and(|p| p[0] == 0xff && p[1] & 0xe6 == 0xe2)
    {
        return kind("MPEG Audio", "audio/mpeg", "ID3 or MPEG audio frame");
    }
    if bytes
        .get(..2)
        .is_some_and(|p| p[0] == 0xff && p[1] & 0xf6 == 0xf0)
    {
        return kind("AAC", "audio/aac", "ADTS");
    }
    if starts(b"OggS") {
        return kind("Ogg", "audio/ogg", "Ogg");
    }
    if starts(b"FORM") && matches!(bytes.get(8..12), Some(b"AIFF" | b"AIFC")) {
        return kind("AIFF", "audio/aiff", "IFF / AIFF");
    }
    if bytes[..bytes.len().min(1024)]
        .windows(5)
        .any(|w| w == b"%PDF-")
    {
        return if ext == "ai" {
            kind(
                "Adobe Illustrator / AI",
                "application/pdf",
                "PDF-compatible Illustrator",
            )
        } else {
            kind("PDF", "application/pdf", "%PDF")
        };
    }
    if ext == "svgz" && starts(b"\x1f\x8b") {
        return kind("Compressed SVG", "image/svg+xml", "Gzip");
    }
    if crate::assets::vector::eps_header(bytes) || starts(b"\xc5\xd0\xd3\xc6") {
        return kind(
            "Encapsulated PostScript / EPS",
            "application/postscript",
            "EPS",
        );
    }
    if starts(b"PK\x03\x04") || starts(b"PK\x05\x06") {
        return kind("ZIP", "application/zip", "ZIP");
    }
    if starts(b"7z\xbc\xaf\x27\x1c") {
        return kind("7-Zip", "application/x-7z-compressed", "7z");
    }
    if starts(b"Rar!\x1a\x07") {
        return kind("RAR", "application/vnd.rar", "RAR");
    }
    if starts(b"MZ") {
        return kind(
            "Windows executable",
            "application/vnd.microsoft.portable-executable",
            "MZ",
        );
    }
    if starts(b"OTTO") {
        return kind("OpenType", "font/otf", "OTTO");
    }
    if starts(b"\x00\x01\x00\x00") {
        return kind("TrueType", "font/ttf", "sfnt");
    }
    if starts(b"ttcf") {
        return kind("Font collection", "font/collection", "ttcf");
    }
    if starts(b"wOFF") {
        return kind("Web font", "font/woff", "WOFF");
    }
    if starts(b"wOF2") {
        return kind("Web font 2", "font/woff2", "WOFF2");
    }
    if let Some((text, _)) = text_data(bytes) {
        let text = text.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
        if text.starts_with("<svg") || (text.starts_with("<?xml") && text.contains("<svg")) {
            return kind("SVG", "image/svg+xml", "");
        }
        if ext == "json" || text.starts_with(['{', '[']) {
            return kind("JSON", "application/json", "");
        }
        if ext == "csv" {
            return kind("CSV", "text/csv", "");
        }
        if ext == "tsv" {
            return kind("TSV", "text/tab-separated-values", "");
        }
        if !text.is_empty() && !text.chars().any(|c| c.is_control() && !c.is_whitespace()) {
            return kind("Text", "text/plain", "");
        }
    }
    kind("Unknown", "application/octet-stream", "")
}

impl Inspection {
    pub(super) fn new(format: Format, fingerprint: String) -> Self {
        let mut value = Self {
            format: format.label.into(),
            mime: format.mime.into(),
            fields: Vec::new(),
            fingerprint,
            coverage: CoverageLedger::default(),
            dimensions: None,
            location: false,
            embedded_image: None,
            archive_entries: Vec::new(),
        };
        if !format.signature.is_empty() {
            value.field(
                "General",
                Origin::Derived,
                "Format signature",
                format.signature,
            );
        }
        value
    }

    pub(super) fn field(&mut self, group: &str, origin: Origin, label: &str, value: impl ToString) {
        self.add_field(group, origin, label, value, None);
    }

    pub(super) fn extracted_field(&mut self, group: &str, label: &str, value: String, tag: &str) {
        self.add_field(group, Origin::Embedded, label, value, Some(tag));
    }

    fn add_field(
        &mut self,
        group: &str,
        origin: Origin,
        label: &str,
        value: impl ToString,
        source_tag: Option<&str>,
    ) {
        const MAX_FIELDS: usize = 220;
        let mut value: String = value
            .to_string()
            .chars()
            .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
            .take(1024)
            .collect();
        if value.trim().is_empty() {
            return;
        }
        let protection = super::protected::hide_text(&mut value);
        if let Some(existing) = self
            .fields
            .iter_mut()
            .find(|field| field.group == group && field.label == label)
        {
            if existing.source_tag.is_none() && existing.value == value && protection.is_none() {
                existing.source_tag = source_tag.map(str::to_owned);
            }
            return;
        }
        if self.fields.len() >= MAX_FIELDS {
            return;
        }
        self.fields.push(Field {
            group: group.into(),
            origin,
            label: label.into(),
            value,
            source_tag: source_tag.map(str::to_owned),
            protection,
        });
    }

    pub(super) fn tag(&self, label: &str) -> Option<&str> {
        self.fields
            .iter()
            .find(|field| field.label == label)
            .map(|field| field.value.as_str())
    }

    pub(super) fn creation_application(&mut self) {
        let fields = [
            ("Creator tool", "XMP CreatorTool"),
            ("Application", "Document application"),
            ("Creator", "PDF Creator"),
            ("Producer", "PDF Producer"),
        ];
        let explicit = |text: &str| {
            text.split(|c: char| !c.is_alphanumeric())
                .any(|word| word.eq_ignore_ascii_case("figma"))
        };
        let values = fields.into_iter().filter_map(|(label, source)| {
            let text = self.tag(label)?;
            if (label == "Creator" || label == "Producer") && self.mime != "application/pdf" {
                return None;
            }
            Some((text, source, label))
        });
        let application = values
            .clone()
            .find(|(text, _, _)| explicit(text))
            .map(|(_, source, _)| ("Figma".to_owned(), source))
            .or_else(|| {
                values
                    .filter(|(_, _, label)| *label != "Producer")
                    .map(|(text, source, _)| (text.to_owned(), source))
                    .next()
            });
        if let Some((application, source)) = application {
            self.field("General", Origin::Embedded, "Created with", application);
            self.field("General", Origin::Derived, "Application field", source);
        }
    }

    pub(super) fn set_format(&mut self, label: &str, mime: &str) {
        self.format = label.chars().take(96).collect();
        self.mime = mime.chars().take(96).collect();
    }

    pub(super) fn is_raw(&self) -> bool {
        matches!(
            self.mime.as_str(),
            "image/x-fuji-raf"
                | "image/x-canon-cr2"
                | "image/x-canon-cr3"
                | "image/x-adobe-dng"
                | "image/x-nikon-nef"
                | "image/x-sony-arw"
                | "image/x-panasonic-rw2"
                | "image/x-olympus-orf"
                | "image/x-pentax-pef"
        )
    }
}

pub(super) fn filesystem(
    value: &mut Inspection,
    relative: Option<&str>,
    metadata: &cap_std::fs::Metadata,
) {
    if let Some(relative) = relative {
        value.field("General", Origin::Filesystem, "Path", relative);
    }
    for (label, date) in [
        ("Filesystem created", metadata.created()),
        ("Filesystem modified", metadata.modified()),
    ] {
        if let Ok(date) = date
            && let Ok(elapsed) = date.into_std().duration_since(UNIX_EPOCH)
        {
            value.field("General", Origin::Filesystem, label, elapsed.as_millis());
        }
    }
    value.field(
        "General",
        Origin::Filesystem,
        "Read-only attribute",
        if metadata.permissions().readonly() {
            "Set"
        } else {
            "Clear"
        },
    );
}

pub(super) fn file_stamp(metadata: &cap_std::fs::Metadata) -> String {
    let modified = metadata
        .modified()
        .ok()
        .and_then(|t| t.into_std().duration_since(UNIX_EPOCH).ok());
    let created = metadata
        .created()
        .ok()
        .and_then(|t| t.into_std().duration_since(UNIX_EPOCH).ok());
    format!(
        "{:?}:{:?}:{}",
        modified,
        created,
        metadata.permissions().readonly()
    )
}

pub(super) fn text_data(bytes: &[u8]) -> Option<(std::borrow::Cow<'_, str>, &'static str)> {
    for (bom, label, decode) in [
        (
            [0xff, 0xfe],
            "UTF-16 LE",
            u16::from_le_bytes as fn([u8; 2]) -> u16,
        ),
        (
            [0xfe, 0xff],
            "UTF-16 BE",
            u16::from_be_bytes as fn([u8; 2]) -> u16,
        ),
    ] {
        if let Some(rest) = bytes.strip_prefix(&bom) {
            if rest.len() % 2 != 0 {
                return None;
            }
            let values: Vec<_> = rest.chunks_exact(2).map(|s| decode([s[0], s[1]])).collect();
            return Some((String::from_utf16(&values).ok()?.into(), label));
        }
    }
    let bom = bytes.strip_prefix(b"\xef\xbb\xbf");
    Some((
        std::str::from_utf8(bom.unwrap_or(bytes)).ok()?.into(),
        if bom.is_some() { "UTF-8 BOM" } else { "UTF-8" },
    ))
}

pub(super) fn builtin(value: &mut Inspection, bytes: &[u8], complete: bool) {
    match value.mime.as_str() {
        "image/png" => {
            if let Some(header) = bytes.get(16..26) {
                value.dimensions = Some([be32(header, 0), be32(header, 4)]);
                value.field("Color", Origin::Embedded, "Bit depth", header[8]);
                let (channels, alpha) = match header[9] {
                    0 | 3 => (1, false),
                    2 => (3, false),
                    4 => (2, true),
                    6 => (4, true),
                    _ => (0, false),
                };
                if channels != 0 {
                    value.field("Color", Origin::Embedded, "Channels", channels);
                }
                value.field(
                    "Color",
                    Origin::Embedded,
                    "Alpha",
                    if alpha || bytes.windows(4).any(|w| w == b"tRNS") {
                        "Present"
                    } else {
                        "None"
                    },
                );
                value.field("General", Origin::Embedded, "Compression", "Deflate");
            }
        }
        "image/vnd.adobe.photoshop" => {
            if bytes.len() >= 26 {
                value.dimensions = Some([be32(bytes, 18), be32(bytes, 14)]);
                value.field("Color", Origin::Embedded, "Channels", be16(bytes, 12));
                value.field("Color", Origin::Embedded, "Bit depth", be16(bytes, 22));
            }
        }
        "audio/wav" => wave(value, bytes),
        "audio/flac" => flac(value, bytes),
        "application/vnd.autodesk.fbx" => fbx(value, bytes),
        "application/zip" if complete => archive(value, bytes),
        "image/svg+xml" if complete => {
            if bytes.starts_with(b"\x1f\x8b") {
                if let Ok(xml) = crate::assets::vector::svgz(bytes) {
                    svg(value, &xml);
                }
            } else {
                svg(value, bytes);
            }
        }
        "application/postscript" => {
            if let Some([x, y, right, top]) = crate::assets::vector::eps_bounds(bytes) {
                value.field(
                    "Vector",
                    Origin::Embedded,
                    "Bounding box",
                    format!("{x} {y} {right} {top}"),
                );
                value.field(
                    "Vector",
                    Origin::Derived,
                    "Artwork size",
                    format!("{} × {} pt", right - x, top - y),
                );
            }
        }
        "application/vnd.microsoft.portable-executable" => executable(value, bytes),
        "font/ttf" | "font/otf" | "font/collection" | "font/woff" | "font/woff2" if complete => {
            super::font::inspect(value, bytes)
        }
        "application/json" | "text/csv" | "text/tab-separated-values" | "text/plain"
            if complete && bytes.len() <= 8 * 1024 * 1024 =>
        {
            text(value, bytes)
        }
        _ => {}
    }
}

fn fbx(value: &mut Inspection, bytes: &[u8]) {
    if let Some(header) = bytes.strip_prefix(crate::assets::FBX_BINARY) {
        value.field("Model", Origin::Embedded, "Encoding", "Binary");
        if let Some(version) = header.get(..4) {
            value.field("Model", Origin::Embedded, "FBX version", le32(version, 0));
        }
    } else {
        value.field("Model", Origin::Embedded, "Encoding", "ASCII");
        if let Ok(text) = std::str::from_utf8(bytes) {
            for (key, label) in [("FBXVersion:", "FBX version"), ("Creator:", "Exporter")] {
                if let Some(field) = text
                    .lines()
                    .take(100)
                    .find_map(|line| line.trim_start().strip_prefix(key))
                {
                    value.field(
                        "Model",
                        Origin::Embedded,
                        label,
                        field.trim().trim_matches('"'),
                    );
                }
            }
        }
    }
}

fn text(value: &mut Inspection, bytes: &[u8]) {
    let Some((input, encoding)) = text_data(bytes) else {
        return;
    };
    value.field("Data", Origin::Derived, "Encoding", encoding);
    match value.mime.as_str() {
        "application/json" => match serde_json::from_str::<serde_json::Value>(&input) {
            Ok(json) => {
                value.field("Data", Origin::Derived, "JSON syntax", "Valid");
                let mut paths = BTreeMap::new();
                json_paths(&json, "$", 0, &mut paths);
                let structure = paths
                    .into_iter()
                    .map(|(path, kind)| format!("{path} · {kind}"))
                    .collect::<Vec<_>>()
                    .join("\n");
                value.field("Data", Origin::Derived, "Key structure (sample)", structure);
                if let Some(object) = json.as_object() {
                    value.field(
                        "Data",
                        Origin::Derived,
                        "Top-level keys",
                        object
                            .keys()
                            .take(48)
                            .map(String::as_str)
                            .collect::<Vec<_>>()
                            .join(", "),
                    );
                } else if let Some(items) = json.as_array() {
                    value.field("Data", Origin::Derived, "Array items", items.len());
                }
            }
            Err(_) => value.field(
                "Data",
                Origin::Derived,
                "JSON syntax",
                "Invalid or exceeds parser depth",
            ),
        },
        "text/csv" | "text/tab-separated-values" => {
            let delimiter = if value.mime == "text/csv" {
                infer_delimiter(&input)
            } else {
                '\t'
            };
            let (mut rows, mut columns, mut widest) = (0usize, 1usize, 0usize);
            let (mut quoted, mut pending) = (false, false);
            let mut chars = input.chars().peekable();
            while let Some(c) = chars.next() {
                pending = true;
                if c == '"' {
                    if quoted && chars.peek() == Some(&'"') {
                        chars.next();
                    } else {
                        quoted = !quoted;
                    }
                } else if !quoted && c == delimiter {
                    columns += 1;
                } else if !quoted && matches!(c, '\n' | '\r') {
                    if c == '\r' && chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                    rows += 1;
                    widest = widest.max(columns);
                    columns = 1;
                    pending = false;
                }
            }
            if pending {
                rows += 1;
                widest = widest.max(columns);
            }
            value.field(
                "Data",
                Origin::Derived,
                "Delimiter",
                if delimiter == '\t' {
                    "Tab".into()
                } else {
                    delimiter.to_string()
                },
            );
            value.field("Data", Origin::Derived, "Rows", rows);
            value.field("Data", Origin::Derived, "Columns (maximum)", widest);
            if quoted {
                value.field(
                    "Data",
                    Origin::Derived,
                    "Delimited text",
                    "Unclosed quoted field",
                );
            }
        }
        _ => {
            value.field("Data", Origin::Derived, "Lines", input.lines().count());
        }
    }
}

fn json_paths(
    value: &serde_json::Value,
    path: &str,
    depth: usize,
    paths: &mut BTreeMap<String, &'static str>,
) {
    use serde_json::Value;
    if paths.len() >= 32 || depth > 6 {
        return;
    }
    let kind = match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    };
    paths
        .entry(path.to_owned())
        .and_modify(|existing| {
            if *existing != kind {
                *existing = "mixed";
            }
        })
        .or_insert(kind);
    match value {
        Value::Object(entries) => {
            for (key, value) in entries.iter().take(12) {
                let key = key.chars().take(32).collect::<String>();
                json_paths(value, &format!("{path}[{key:?}]"), depth + 1, paths);
            }
        }
        Value::Array(entries) => {
            for value in entries.iter().take(4) {
                json_paths(value, &format!("{path}[]"), depth + 1, paths);
            }
        }
        _ => {}
    }
}

fn archive(value: &mut Inspection, bytes: &[u8]) {
    let Ok(mut zip) = zip::ZipArchive::new(Cursor::new(bytes)) else {
        return;
    };
    if let Ok(mut root) = zip.by_index(0)
        && !root.is_dir()
        && root.compression() == zip::CompressionMethod::Stored
        && root
            .data_start()
            .is_some_and(|offset| offset.is_multiple_of(64))
    {
        let mut header = [0; 8];
        if root.read_exact(&mut header).is_ok()
            && let Some(layer) = crate::assets::usd_layer(&header)
        {
            value.set_format("USDZ", "model/vnd.usdz+zip");
            value.field(
                "Model",
                Origin::Embedded,
                "Root layer",
                root.name().unwrap_or_default().as_ref(),
            );
            value.field("Model", Origin::Embedded, "Root layer format", layer);
        }
    }
    let count = zip.len();
    let mut unpacked = 0u64;
    let mut packed = 0u64;
    let mut encrypted = 0;
    let mut names = Vec::new();
    if count <= 20_000 {
        for index in 0..count {
            let Ok(item) = zip.by_index_raw(index) else {
                return;
            };
            unpacked = unpacked.saturating_add(item.size());
            packed = packed.saturating_add(item.compressed_size());
            encrypted += usize::from(item.encrypted());
            if index < MAX_ARCHIVE_ENTRIES
                && let Ok(name) = item.name()
            {
                let name = name.chars().take(240).collect::<String>();
                if index < 32 {
                    names.push(name.clone());
                }
                value.archive_entries.push(ArchiveEntry {
                    name,
                    bytes: Some(item.size()),
                    packed_bytes: Some(item.compressed_size()),
                    encrypted: item.encrypted(),
                });
            }
        }
    }
    if zip.index_for_name("word/document.xml").is_some() {
        value.set_format(
            "Word / DOCX",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        );
    } else if zip.index_for_name("xl/workbook.xml").is_some() {
        value.set_format(
            "Excel / XLSX",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        );
    } else if read_zip(&mut zip, "mimetype").as_deref()
        == Some("application/vnd.oasis.opendocument.text")
    {
        value.set_format(
            "OpenDocument Text",
            "application/vnd.oasis.opendocument.text",
        );
    }
    value.field("Archive", Origin::Embedded, "Archive entries", count);
    if count <= 20_000 {
        value.field("Archive", Origin::Derived, "Uncompressed bytes", unpacked);
        value.field("Archive", Origin::Derived, "Compressed bytes", packed);
        if unpacked > 0 {
            value.field(
                "Archive",
                Origin::Derived,
                "Compressed size ratio",
                format!("{:.1}%", packed as f64 * 100.0 / unpacked as f64),
            );
        }
        value.field("Archive", Origin::Derived, "Encrypted entries", encrypted);
        value.field(
            "Archive",
            Origin::Embedded,
            "First entries",
            names.join("\n"),
        );
    }
    for (entry, properties) in [
        (
            "docProps/core.xml",
            &[
                ("title", "Title"),
                ("creator", "Author"),
                ("subject", "Subject"),
                ("keywords", "Keywords"),
                ("created", "Document created"),
                ("modified", "Document modified"),
            ][..],
        ),
        (
            "docProps/app.xml",
            &[
                ("Application", "Application"),
                ("Pages", "Stored page count"),
                ("Words", "Stored word count"),
                ("Company", "Company"),
            ][..],
        ),
        (
            "meta.xml",
            &[
                ("title", "Title"),
                ("initial-creator", "Author"),
                ("creation-date", "Document created"),
                ("date", "Document modified"),
                ("generator", "Application"),
            ][..],
        ),
    ] {
        if let Some(xml) = read_zip(&mut zip, entry) {
            xml_fields(value, &xml, properties);
        }
    }
    if let Some(xml) = read_zip(&mut zip, "xl/workbook.xml") {
        let (_, sheets) = xml_elements(&xml, "sheet", "name");
        value.field("Data", Origin::Embedded, "Sheets", sheets.join(", "));
        value.field("Data", Origin::Derived, "Sheet count", sheets.len());
        let sheet_files: Vec<_> = zip
            .file_names()
            .filter_map(Result::ok)
            .filter(|n| n.starts_with("xl/worksheets/sheet") && n.ends_with(".xml"))
            .take(32)
            .map(std::borrow::Cow::into_owned)
            .collect();
        for (i, name) in sheet_files.iter().enumerate() {
            if let Some(xml) = read_zip(&mut zip, name) {
                let (_, ranges) = xml_elements(&xml, "dimension", "ref");
                if let Some(range) = ranges.first() {
                    value.field(
                        "Data",
                        Origin::Embedded,
                        &format!("Sheet {} stored range", i + 1),
                        range,
                    );
                }
                let (cells, _) = xml_elements(&xml, "c", "");
                let (formulas, _) = xml_elements(&xml, "f", "");
                value.field(
                    "Data",
                    Origin::Derived,
                    &format!("Sheet {} cells", i + 1),
                    cells,
                );
                value.field(
                    "Data",
                    Origin::Derived,
                    &format!("Sheet {} formulas", i + 1),
                    formulas,
                );
            }
        }
    }
    if let Some(xml) = read_zip(&mut zip, "word/document.xml") {
        for (name, label) in [("sectPr", "Section declarations"), ("tbl", "Tables")] {
            value.field(
                "Document",
                Origin::Derived,
                label,
                xml_elements(&xml, name, "").0,
            );
        }
        for (entry, element, label) in [
            ("word/comments.xml", "comment", "Comments"),
            (
                "word/settings.xml",
                "documentProtection",
                "Document protection declaration",
            ),
        ] {
            let count =
                read_zip(&mut zip, entry).map_or(0, |xml| xml_elements(&xml, element, "").0);
            if count > 0 {
                value.field("Document", Origin::Derived, label, count);
            }
        }
        document_layout(value, &xml, true);
        if let Some(fonts) = read_zip(&mut zip, "word/fontTable.xml") {
            let (_, names) = xml_elements(&fonts, "font", "name");
            value.field(
                "Document",
                Origin::Embedded,
                "Declared fonts",
                names.join(", "),
            );
        }
    }
    let document_parts = match value.mime.as_str() {
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => {
            Some(("word/embeddings/", "_xmlsignatures/"))
        }
        "application/vnd.oasis.opendocument.text" => {
            Some(("Object", "META-INF/documentsignatures.xml"))
        }
        _ => None,
    };
    if let Some((attachments, signatures)) = document_parts {
        let names: Vec<_> = zip.file_names().filter_map(Result::ok).collect();
        let embedded = names
            .iter()
            .filter(|name| name.starts_with(attachments) && !name.ends_with('/'))
            .take(32)
            .map(|name| name.as_ref())
            .collect::<Vec<_>>()
            .join("\n");
        value.field(
            "Document",
            Origin::Embedded,
            "Embedded package entries",
            embedded,
        );
        if names
            .iter()
            .any(|name| name.starts_with(signatures) && !name.ends_with('/'))
        {
            value.field("Document", Origin::Embedded, "Signature records", "Present");
        }
    }
    if value.mime == "application/vnd.oasis.opendocument.text"
        && let Some(xml) = read_zip(&mut zip, "content.xml")
    {
        value.field(
            "Document",
            Origin::Derived,
            "Tables",
            xml_elements(&xml, "table", "").0,
        );
        value.field(
            "Document",
            Origin::Derived,
            "Sections",
            xml_elements(&xml, "section", "").0,
        );
        value.field(
            "Document",
            Origin::Derived,
            "Comments",
            xml_elements(&xml, "annotation", "").0,
        );
        document_layout(value, &xml, false);
        if let Some(styles) = read_zip(&mut zip, "styles.xml") {
            document_layout(value, &styles, false);
        }
    }
}

fn document_layout(value: &mut Inspection, xml: &str, word: bool) {
    use quick_xml::{Reader, events::Event};
    use std::collections::BTreeSet;
    let mut reader = Reader::from_str(xml);
    let mut sizes = BTreeSet::new();
    let mut fonts = BTreeSet::new();
    loop {
        let element = match reader.read_event() {
            Ok(Event::Start(tag) | Event::Empty(tag)) => tag,
            Ok(Event::Eof) | Err(_) => break,
            _ => continue,
        };
        let name = element.local_name();
        let (page_element, width, height, font_element) = if word {
            ("pgSz", "w", "h", "rFonts")
        } else {
            (
                "page-layout-properties",
                "page-width",
                "page-height",
                "font-face",
            )
        };
        if name.as_ref() == page_element && sizes.len() < 32 {
            let attribute = |key| {
                element
                    .attributes()
                    .flatten()
                    .find(|attribute| attribute.key.local_name().as_ref() == key)
                    .and_then(|attribute| {
                        attribute
                            .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            .ok()
                    })
                    .map(|value| value.into_owned())
            };
            if let (Some(w), Some(h)) = (attribute(width), attribute(height)) {
                if word {
                    if let (Ok(w), Ok(h)) = (w.parse::<u32>(), h.parse::<u32>()) {
                        sizes.insert(format!(
                            "{:.1} × {:.1} pt",
                            f64::from(w) / 20.0,
                            f64::from(h) / 20.0
                        ));
                    }
                } else {
                    sizes.insert(format!("{w} × {h}"));
                }
            }
        }
        if name.as_ref() == font_element && fonts.len() < 32 {
            for attr in element.attributes().flatten() {
                let key = attr.key.local_name();
                if ((word && matches!(key.as_ref(), "ascii" | "hAnsi" | "eastAsia" | "cs"))
                    || (!word && key.as_ref() == "font-family"))
                    && let Ok(text) = attr.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                {
                    fonts.insert(text.chars().take(96).collect::<String>());
                }
            }
        }
    }
    for (label, items) in [
        ("Declared page sizes", sizes),
        ("Declared font families", fonts),
    ] {
        if !items.is_empty() {
            let mut combined: std::collections::BTreeSet<_> = value
                .tag(label)
                .unwrap_or_default()
                .split(", ")
                .filter(|item| !item.is_empty())
                .map(str::to_owned)
                .collect();
            combined.extend(items);
            value
                .fields
                .retain(|field| field.group != "Document" || field.label != label);
            value.field(
                "Document",
                Origin::Embedded,
                label,
                combined.into_iter().take(32).collect::<Vec<_>>().join(", "),
            );
        }
    }
}

fn read_zip(zip: &mut zip::ZipArchive<Cursor<&[u8]>>, name: &str) -> Option<String> {
    const XML_LIMIT: u64 = 2 * 1024 * 1024;
    let item = zip.by_name(name).ok()?;
    if item.size() > XML_LIMIT {
        return None;
    }
    let mut text = String::new();
    item.take(XML_LIMIT + 1).read_to_string(&mut text).ok()?;
    (text.len() <= XML_LIMIT as usize).then_some(text)
}

fn xml_fields(value: &mut Inspection, xml: &str, properties: &[(&str, &str)]) {
    use quick_xml::{Reader, events::Event};
    let mut parser = Reader::from_str(xml);
    parser.config_mut().trim_text(true);
    let mut active = None;
    loop {
        match parser.read_event() {
            Ok(Event::Start(tag)) => {
                active = properties
                    .iter()
                    .find(|(key, _)| tag.local_name().as_ref() == *key)
            }
            Ok(Event::Text(text)) => {
                if let Some((_, label)) = active.take()
                    && let Ok(text) = quick_xml::escape::unescape(text.as_ref())
                {
                    value.field("Document", Origin::Embedded, label, text);
                }
            }
            Ok(Event::End(_)) => active = None,
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
}

fn xml_elements(xml: &str, element: &str, attribute: &str) -> (usize, Vec<String>) {
    use quick_xml::{Reader, events::Event};
    let mut parser = Reader::from_str(xml);
    let mut count = 0;
    let mut values = Vec::new();
    loop {
        match parser.read_event() {
            Ok(Event::Start(tag) | Event::Empty(tag)) if tag.local_name().as_ref() == element => {
                count += 1;
                for attr in tag.attributes().flatten() {
                    if attr.key.local_name().as_ref() == attribute
                        && values.len() < 128
                        && let Ok(text) = attr.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                    {
                        values.push(text.chars().take(256).collect());
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => return (count, values),
            _ => {}
        }
    }
}

fn svg(value: &mut Inspection, bytes: &[u8]) {
    use quick_xml::{Reader, events::Event};
    let Some((text, _)) = text_data(bytes) else {
        return;
    };
    let mut parser = Reader::from_str(&text);
    let (mut elements, mut links) = (0usize, 0usize);
    let mut references = std::collections::BTreeSet::new();
    loop {
        match parser.read_event() {
            Ok(Event::Start(tag) | Event::Empty(tag)) => {
                elements += 1;
                for attr in tag.attributes().flatten() {
                    let key = attr.key.local_name();
                    let Ok(text) = attr.normalized_value(quick_xml::XmlVersion::Implicit1_0) else {
                        continue;
                    };
                    if elements == 1 {
                        let label = match key.as_ref() {
                            "viewBox" => "ViewBox",
                            "width" => "SVG width",
                            "height" => "SVG height",
                            _ => "",
                        };
                        if !label.is_empty() {
                            value.field("Data", Origin::Embedded, label, &text);
                        }
                    }
                    if matches!(key.as_ref(), "href" | "src")
                        && !text.starts_with('#')
                        && !text.starts_with("data:")
                        && !text.is_empty()
                    {
                        links += 1;
                        if references.len() < 32 {
                            references.insert(text.chars().take(250).collect::<String>());
                        }
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => return,
            _ => {}
        }
    }
    value.field(
        "Data",
        Origin::Derived,
        "Elements",
        elements.saturating_sub(1),
    );
    value.field("Data", Origin::Derived, "External references", links);
    value.field(
        "Data",
        Origin::Embedded,
        "External reference targets",
        references.into_iter().collect::<Vec<_>>().join("\n"),
    );
}

fn wave(value: &mut Inspection, bytes: &[u8]) {
    let mut offset = 12usize;
    let mut byte_rate = 0;
    while let Some(head) = bytes.get(offset..offset.saturating_add(8)) {
        let size = le32(head, 4) as usize;
        let data = offset + 8;
        match &head[..4] {
            b"fmt " if bytes.get(data..data + 16).is_some() => {
                value.field("Audio", Origin::Embedded, "Channels", le16(bytes, data + 2));
                value.field(
                    "Audio",
                    Origin::Embedded,
                    "Sample rate",
                    format!("{} Hz", le32(bytes, data + 4)),
                );
                byte_rate = le32(bytes, data + 8);
                value.field(
                    "Audio",
                    Origin::Embedded,
                    "Bit depth",
                    le16(bytes, data + 14),
                );
            }
            b"bext" if bytes.get(data..data + 346).is_some() => {
                let tag = |from, to| {
                    String::from_utf8_lossy(&bytes[data + from..data + to])
                        .trim_end_matches('\0')
                        .trim()
                        .to_owned()
                };
                value.field("Audio", Origin::Embedded, "BWF description", tag(0, 256));
                value.field("Audio", Origin::Embedded, "BWF originator", tag(256, 288));
                let reference =
                    u64::from(le32(bytes, data + 338)) | (u64::from(le32(bytes, data + 342)) << 32);
                value.field(
                    "Audio",
                    Origin::Embedded,
                    "BWF time reference",
                    format!("{reference} samples"),
                );
            }
            b"data" if byte_rate > 0 && size != u32::MAX as usize => {
                value.field(
                    "Audio",
                    Origin::Derived,
                    "Duration",
                    format!("{:.3} s", size as f64 / f64::from(byte_rate)),
                );
            }
            _ => {}
        }
        let Some(next) = data.checked_add(size).and_then(|n| n.checked_add(size % 2)) else {
            break;
        };
        offset = next;
    }
}

fn flac(value: &mut Inspection, bytes: &[u8]) {
    if bytes.get(4).is_none_or(|b| b & 0x7f != 0) {
        return;
    }
    let Some(stream) = bytes.get(18..26) else {
        return;
    };
    let packed = u64::from_be_bytes(stream.try_into().expect("8 bytes"));
    let rate = packed >> 44;
    value.field(
        "Audio",
        Origin::Embedded,
        "Sample rate",
        format!("{rate} Hz"),
    );
    value.field(
        "Audio",
        Origin::Embedded,
        "Channels",
        ((packed >> 41) & 7) + 1,
    );
    value.field(
        "Audio",
        Origin::Embedded,
        "Bit depth",
        ((packed >> 36) & 31) + 1,
    );
    if rate > 0 {
        value.field(
            "Audio",
            Origin::Derived,
            "Duration",
            format!("{:.3} s", (packed & 0xfffffffff) as f64 / rate as f64),
        );
    }
}

fn executable(value: &mut Inspection, bytes: &[u8]) {
    if bytes.len() < 64 {
        return;
    }
    let offset = le32(bytes, 60) as usize;
    let Some(header) = bytes
        .get(offset..)
        .filter(|h| h.len() >= 26 && h.starts_with(b"PE\0\0"))
    else {
        return;
    };
    let machine = match le16(header, 4) {
        0x14c => "x86",
        0x8664 => "x64",
        0xaa64 => "ARM64",
        0x1c4 => "ARM",
        _ => "Other",
    };
    value.field("Binary", Origin::Embedded, "Architecture", machine);
    value.field("Binary", Origin::Embedded, "PE sections", le16(header, 6));
    let flags = le16(header, 22);
    value.field(
        "Binary",
        Origin::Embedded,
        "Binary type",
        if flags & 0x2000 != 0 { "DLL" } else { "EXE" },
    );
    let dirs = match le16(header, 24) {
        0x10b => 24 + 96,
        0x20b => 24 + 112,
        _ => return,
    };
    if header.len() >= dirs + 16 {
        let imports = pe_imports(bytes, header, dirs);
        if !imports.is_empty() {
            value.field(
                "Binary",
                Origin::Embedded,
                "Imported libraries",
                imports.join(", "),
            );
        }
    }
    if header.len() >= dirs + 40 && usize::from(le16(header, 20)) + 24 >= dirs + 40 {
        value.field(
            "Binary",
            Origin::Embedded,
            "Certificate table",
            if le32(header, dirs + 36) == 0 {
                "Absent"
            } else {
                "Present"
            },
        );
    }
}

pub(super) fn be16(bytes: &[u8], offset: usize) -> u16 {
    u16::from_be_bytes(bytes[offset..offset + 2].try_into().expect("header"))
}
pub(super) fn be32(bytes: &[u8], offset: usize) -> u32 {
    u32::from_be_bytes(bytes[offset..offset + 4].try_into().expect("header"))
}
fn le16(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(bytes[offset..offset + 2].try_into().expect("header"))
}
fn le32(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().expect("header"))
}

pub(super) fn infer_delimiter(input: &str) -> char {
    let mut counts = [0usize; 3];
    let mut quoted = false;
    for ch in input.chars() {
        if ch == '"' {
            quoted = !quoted;
        } else if !quoted {
            match ch {
                ',' => counts[0] += 1,
                ';' => counts[1] += 1,
                '\t' => counts[2] += 1,
                '\n' | '\r' => break,
                _ => {}
            }
        }
    }
    if counts[1] > counts[0] && counts[1] >= counts[2] {
        ';'
    } else if counts[2] > counts[0] && counts[2] > counts[1] {
        '\t'
    } else {
        ','
    }
}

pub(super) fn icc_description(bytes: &[u8]) -> Option<String> {
    let count = be32(bytes.get(..132)?, 128) as usize;
    for tag in bytes[132..].chunks_exact(12).take(count.min(512)) {
        if &tag[..4] != b"desc" {
            continue;
        }
        let offset = be32(tag, 4) as usize;
        let end = offset.checked_add(be32(tag, 8) as usize)?;
        let value = bytes.get(offset..end)?;
        match value.get(..4)? {
            b"desc" => {
                let len = be32(value.get(..12)?, 8) as usize;
                let text = value.get(12..12 + len.min(1024))?;
                return Some(
                    String::from_utf8_lossy(text)
                        .trim_end_matches('\0')
                        .to_owned(),
                );
            }
            b"mluc" if value.len() >= 28 && be32(value, 8) > 0 => {
                let len = (be32(value, 20) as usize).min(2048);
                let start = be32(value, 24) as usize;
                let text = value.get(start..start.checked_add(len)?)?;
                let words = text
                    .chunks_exact(2)
                    .map(|pair| be16(pair, 0))
                    .collect::<Vec<_>>();
                return Some(String::from_utf16_lossy(&words));
            }
            _ => {}
        }
    }
    None
}

fn pe_imports(bytes: &[u8], header: &[u8], dirs: usize) -> Vec<String> {
    let section_offset = 24 + usize::from(le16(header, 20));
    let Some(sections) = header.get(section_offset..) else {
        return Vec::new();
    };
    if section_offset < dirs + 16 {
        return Vec::new();
    }
    let to_offset = |rva: u32| {
        sections
            .chunks_exact(40)
            .take(usize::from(le16(header, 6)).min(128))
            .find_map(|section| {
                let displacement = rva.checked_sub(le32(section, 12))?;
                if displacement >= le32(section, 16) {
                    return None;
                }
                displacement
                    .checked_add(le32(section, 20))
                    .map(|offset| offset as usize)
            })
    };
    let Some(start) = to_offset(le32(header, dirs + 8)).filter(|start| *start < bytes.len()) else {
        return Vec::new();
    };
    let allowed = (le32(header, dirs + 12) as usize / 20).min(128);
    let mut imports = Vec::new();
    for descriptor in bytes[start..].chunks_exact(20).take(allowed) {
        let name_rva = le32(descriptor, 12);
        if name_rva == 0 {
            break;
        }
        if let Some(name) = to_offset(name_rva).and_then(|offset| bytes.get(offset..)) {
            let name = &name[..name.len().min(160)];
            if let Some(end) = name.iter().position(|b| *b == 0)
                && let Ok(text) = std::str::from_utf8(&name[..end])
                && !text.is_empty()
            {
                imports.push(text.to_owned());
            }
        }
    }
    imports.sort_unstable();
    imports.dedup();
    imports
}
