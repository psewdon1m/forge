use std::path::Path;

use serde_json::{Value as Json, json};

use super::*;

const MAX_INPUT: u64 = 32 * 1024 * 1024;
const MAX_TEXT: usize = 64 * 1024;
const MAX_UNITS: usize = 256;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticSource {
    sha256: Option<String>,
    name: String,
    kind: &'static str,
    status: &'static str,
    source_bytes: u64,
    units: Vec<TextUnit>,
    signals: Vec<Json>,
    #[serde(skip_serializing_if = "Option::is_none")]
    embedded_preview: Option<(String, u64)>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TextUnit {
    text: String,
    method: &'static str,
    location: Json,
}

pub(super) fn copy_verified_media(
    project: &Project,
    file: &mut SourceFile,
    output: &mut impl std::io::Write,
    mut checkpoint: impl FnMut() -> Result<()>,
) -> Result<String> {
    let sha = |file: &SourceFile| match file {
        SourceFile::Managed(asset) => Some(asset.sha256.clone()),
        SourceFile::Directory(entry) => entry.sha256.clone(),
    };
    let expected = sha(file);
    file.verify(project, output, MAX_SPACE_IMPORT_BYTES, &mut checkpoint)?;
    let actual = sha(file).ok_or(Error::AssetIntegrity)?;
    if expected.is_some_and(|value| value != actual) {
        return Err(Error::AssetIntegrity);
    }
    checkpoint()?;
    Ok(actual)
}

impl Project {
    pub fn metadata_video_source(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
        destination: &Path,
        mut checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<SemanticSource> {
        let mut file = self.current_metadata_file(target, result, version)?.asset;
        let source_bytes = file.bytes();
        let mut report = SemanticSource {
            sha256: None,
            name: file.name().to_owned(),
            source_bytes,
            kind: "video",
            status: "limit",
            units: Vec::new(),
            signals: Vec::new(),
            embedded_preview: None,
        };
        if source_bytes > MAX_SPACE_IMPORT_BYTES {
            return Ok(report);
        }
        checkpoint()?;
        let (_, handle) = file.open_for_inspection(self)?;
        let mut header = Vec::new();
        handle.take(HEADER_LIMIT as u64).read_to_end(&mut header)?;
        let detected = Inspection::new(details::detect(&header, file.name()), String::new());
        if !detected.mime.starts_with("video/") {
            return Err(Error::Invalid(
                "Choose a recognized video for full timeline analysis",
            ));
        }
        crate::assets::publish_export(destination, |output| {
            report.sha256 = Some(copy_verified_media(
                self,
                &mut file,
                output,
                &mut checkpoint,
            )?);
            Ok(())
        })?;
        report.status = "complete";
        Ok(report)
    }

    pub fn metadata_semantic(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
        destination: Option<&Path>,
    ) -> Result<SemanticSource> {
        let file = self.current_metadata_file(target, result, version)?;
        let mut saved = file.asset.clone();
        let source_bytes = saved.bytes();
        let mut report = SemanticSource {
            sha256: None,
            name: saved.name().to_owned(),
            source_bytes,
            kind: "unsupported",
            status: "unsupported",
            units: Vec::new(),
            signals: Vec::new(),
            embedded_preview: None,
        };
        if let Some(inspection) = &file.inspection {
            if inspection.is_raw() && source_bytes <= MAX_FILE_BYTES {
                report.kind = "image";
                let Some(preview::MetadataPreview::Image { png }) = preview::embedded(self, file)?
                else {
                    return Ok(report);
                };
                report.sha256 = Some(copy_verified_media(
                    self,
                    &mut saved,
                    &mut std::io::sink(),
                    || Ok(()),
                )?);
                report.embedded_preview = Some((digest(&png), png.len() as u64));
                report.status = "complete";
                if let Some(destination) = destination {
                    crate::assets::publish_export(destination, |output| {
                        output.write_all(&png)?;
                        Ok(())
                    })?;
                }
                return Ok(report);
            }
            if source_bytes > MAX_INPUT
                && let Some(destination) = destination
                && (inspection.mime.starts_with("video/") || inspection.mime.starts_with("audio/"))
            {
                report.kind = if inspection.mime.starts_with("video/") {
                    "video"
                } else {
                    "audio"
                };
                crate::assets::publish_export(destination, |output| {
                    report.sha256 = Some(copy_verified_media(self, &mut saved, output, || Ok(()))?);
                    Ok(())
                })?;
                report.status = "complete";
                return Ok(report);
            }
        }
        if source_bytes > MAX_INPUT {
            report.status = "limit";
            return Ok(report);
        }
        let (bytes, sha256) = deep::verified_bytes(self, &mut saved)?;
        report.sha256 = Some(sha256);
        let format = details::detect(&bytes[..bytes.len().min(HEADER_LIMIT)], saved.name());
        let inspection = Inspection::new(format, String::new());
        let extension = Path::new(saved.name())
            .extension()
            .and_then(|part| part.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let mime = inspection.mime.as_str();
        report.kind = match (mime, extension.as_str()) {
            ("application/pdf", _) => "pdf",
            (
                "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "image/tiff"
                | "image/heic" | "image/avif",
                _,
            ) => "image",
            ("application/zip", "docx") => "document",
            ("application/zip", "xlsx") => "spreadsheet",
            ("text/plain", "srt" | "vtt") => "captions",
            ("application/json" | "text/csv" | "text/tab-separated-values", _) => "structuredText",
            ("text/plain" | "image/svg+xml", _) => "document",
            (mime, _) if mime.starts_with("audio/") => "audio",
            (mime, _) if mime.starts_with("video/") => "video",
            _ => "unsupported",
        };
        if report.kind == "unsupported" {
            return Ok(report);
        }
        report.status = "complete";
        if matches!(report.kind, "pdf" | "audio" | "video" | "image") {
            if mime == "image/png" {
                png_signals(&bytes, &mut report);
            }
            if let Some(destination) = destination {
                crate::assets::publish_export(destination, |output| {
                    use std::io::Write;
                    output.write_all(&bytes)?;
                    Ok(())
                })?;
            }
            return Ok(report);
        }
        if extension == "docx" {
            if source_bytes > super::super::document_text::MAX_DOCX_BYTES {
                report.status = "limit";
            } else if let Ok(text) = super::super::document_text::docx_text(&bytes, &mut || Ok(()))
            {
                text_lines(&mut report, &text, "docxText");
            } else {
                report.status = "unreadable";
            }
        } else if extension == "xlsx" {
            workbook(&mut report, &bytes);
        } else if let Some((text, _)) = details::text_data(&bytes) {
            if mime == "image/svg+xml" {
                svg_text(&mut report, &text);
            } else {
                let method = if report.kind == "captions" {
                    "subtitleText"
                } else {
                    "fileText"
                };
                text_lines(&mut report, &text, method);
            }
        } else {
            report.status = "unreadable";
        }
        Ok(report)
    }
}

fn text_lines(report: &mut SemanticSource, text: &str, method: &'static str) {
    let mut bytes = 0;
    for (index, line) in text.lines().enumerate() {
        let line: String = line
            .trim()
            .chars()
            .filter(|ch| !ch.is_control() || *ch == '\t')
            .collect();
        if line.is_empty() && method != "subtitleText" {
            continue;
        }
        if report.units.len() >= MAX_UNITS || bytes + line.len() > MAX_TEXT {
            report.status = "limit";
            break;
        }
        bytes += line.len();
        report.units.push(TextUnit {
            text: line,
            method,
            location: json!({"line": index + 1}),
        });
    }
}

fn workbook(report: &mut SemanticSource, bytes: &[u8]) {
    if bytes.len() > 8 * 1024 * 1024 {
        report.status = "limit";
        return;
    }
    let Ok(page) = crate::dataset::viewer::workbook(bytes, 0, 0, 0) else {
        report.status = "unreadable";
        return;
    };
    let page = serde_json::to_value(page).unwrap_or(Json::Null);
    let mut size = 0;
    if let Some(rows) = page.get("rows").and_then(Json::as_array) {
        for (index, row) in rows.iter().enumerate() {
            let Some(cells) = row.as_array() else {
                continue;
            };
            let text = cells
                .iter()
                .filter_map(Json::as_str)
                .collect::<Vec<_>>()
                .join("\t");
            if text.trim().is_empty() {
                continue;
            }
            size += text.len();
            if size > MAX_TEXT {
                report.status = "limit";
                break;
            }
            report.units.push(TextUnit { text, method: "spreadsheetCells", location: json!({
                "sheet": page.pointer("/sheets/0").and_then(Json::as_str), "row": index + 1, "firstColumn": 1,
            }) });
        }
    }
    if page.get("rowCount").and_then(Json::as_u64).unwrap_or(0) > 64
        || page.get("columnCount").and_then(Json::as_u64).unwrap_or(0) > 8
        || page
            .get("sheets")
            .and_then(Json::as_array)
            .is_some_and(|sheets| sheets.len() > 1)
    {
        report.status = "limit";
    }
}

fn svg_text(report: &mut SemanticSource, source: &str) {
    use quick_xml::{Reader, events::Event};
    let mut xml = Reader::from_str(source);
    let mut labels = Vec::new();
    let mut depth = 0_usize;
    let mut pending = None;
    for _ in 0..4096 {
        match xml.read_event() {
            Ok(Event::Start(e)) => {
                depth += 1;
                if pending.is_none() && matches!(e.local_name().as_ref(), "title" | "desc" | "text")
                {
                    pending = Some((depth, String::new()));
                }
            }
            Ok(Event::Text(text)) if pending.is_some() => {
                if let Some((_, value)) = pending.as_mut()
                    && value.len() < 4096
                {
                    value.extend(text.xml10_content().chars().take(4096));
                }
            }
            Ok(Event::End(_)) => {
                if pending.as_ref().is_some_and(|(start, _)| *start == depth)
                    && let Some((_, label)) = pending.take()
                {
                    labels.push(label);
                }
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Eof) => {
                text_lines(report, &labels.join("\n"), "svgText");
                return;
            }
            Err(_) => {
                report.status = "unreadable";
                return;
            }
            _ => {}
        }
    }
    text_lines(report, &labels.join("\n"), "svgText");
    report.status = "limit";
}

fn png_signals(bytes: &[u8], report: &mut SemanticSource) {
    let mut offset = 8_usize;
    for _ in 0..512 {
        let Some(header) = bytes.get(offset..offset + 8) else {
            break;
        };
        let size = u32::from_be_bytes(header[..4].try_into().expect("PNG chunk length")) as usize;
        let Some(end) = offset
            .checked_add(12)
            .and_then(|start| start.checked_add(size))
        else {
            break;
        };
        let Some(chunk) = bytes.get(offset + 8..end - 4) else {
            break;
        };
        if matches!(&header[4..], b"tEXt" | b"iTXt")
            && size <= 64 * 1024
            && let Some(separator) = chunk.iter().position(|&byte| byte == 0)
            && let Ok(key) = std::str::from_utf8(&chunk[..separator])
            && matches!(key, "parameters" | "prompt" | "workflow")
        {
            let rest = &chunk[separator + 1..];
            let field = if &header[4..] == b"tEXt" {
                rest
            } else {
                let Some(false) = rest.first().map(|&flag| flag != 0) else {
                    offset = end;
                    continue;
                };
                let mut fields = rest
                    .get(2..)
                    .unwrap_or_default()
                    .splitn(3, |&byte| byte == 0);
                let _ = (fields.next(), fields.next());
                fields.next().unwrap_or_default()
            };
            let mut crc = flate2::Crc::new();
            crc.update(&bytes[offset + 4..end - 4]);
            if bytes.get(end - 4..end) == Some(crc.sum().to_be_bytes().as_slice())
                && let Ok(value) = std::str::from_utf8(field)
                && !value.trim().is_empty()
                && report.signals.len() < 8
            {
                report.signals.push(json!({"kind": "recordedGenerationMetadata", "method": "PNG text chunk",
                    "key": key, "byteOffset": offset, "value": value.chars().take(8192).collect::<String>(),
                    "truncated": value.chars().nth(8192).is_some()}));
            }
        }
        offset = end;
        if &header[4..] == b"IEND" {
            break;
        }
    }
}
