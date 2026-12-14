use std::{
    collections::HashSet,
    fs,
    io::{Cursor, Read, Write},
    process::Stdio,
    time::Duration,
};

use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use quick_xml::{
    Reader, Writer,
    events::{BytesStart, Event},
};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

use super::{
    AssetFormat, Cleaned, CleanerMode, Error, MAX_FILE_BYTES, Removed, Result, images, malformed,
    media, note,
};
use crate::local_tool::{Scratch, ToolOutput, run_bounded};

fn add_value(removed: &mut Removed, field: &str, count: u32) {
    if count > 0 {
        *removed.entry(field.into()).or_default() += count;
    }
}

pub(super) fn pdf(bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    let scratch = Scratch::new("input.pdf", bytes)?;
    let executable = std::env::current_exe()?;
    let reply = run_bounded(
        &executable,
        &scratch.directory,
        &[if mode.full() {
            "--clean-metadata-pdf-full"
        } else {
            "--clean-metadata-pdf"
        }],
        Stdio::from(fs::File::open(&scratch.file)?),
        (Duration::from_secs(25), MAX_FILE_BYTES + 4),
        &mut || Ok(()),
    )?;
    let mut result = match reply {
        ToolOutput::Complete(data) if data.get(4..9) == Some(b"%PDF-") => data,
        ToolOutput::OutputLimit | ToolOutput::TimedOut => return Err(Error::Limit),
        _ => {
            return Err(Error::Invalid(
                "The PDF requires visible-page rendering or has encryption or invalid structure",
            ));
        }
    };
    let count = u32::from_le_bytes(result[..4].try_into().map_err(|_| malformed())?);
    result.drain(..4);
    let mut removed = Removed::new();
    add_value(
        &mut removed,
        "PDF properties, identifiers, signatures, attachments and previous revisions",
        count,
    );
    Ok((result, removed))
}

fn rewrite_xml(
    input: &[u8],
    remove_instructions: bool,
    omit: impl Fn(&BytesStart<'_>) -> bool,
    removed: &mut Removed,
) -> Result<Vec<u8>> {
    let xml = std::str::from_utf8(input).map_err(|_| malformed())?;
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Vec::with_capacity(input.len()));
    let mut skipping = 0;
    let mut depth = 0;
    let mut roots = 0;
    loop {
        let event = reader.read_event().map_err(|_| malformed())?;
        match &event {
            Event::Eof => break,
            Event::DocType(_) => return Err(malformed()),
            Event::Start(element) => {
                if depth == 0 {
                    roots += 1;
                }
                depth += 1;
                if skipping > 0 {
                    skipping += 1;
                    continue;
                }
                if omit(element) {
                    note(removed, "XML metadata element");
                    skipping = 1;
                    continue;
                }
            }
            Event::End(_) => {
                depth -= 1;
                if skipping > 0 {
                    skipping -= 1;
                    continue;
                }
            }
            Event::Empty(element) => {
                if depth == 0 {
                    roots += 1;
                }
                if skipping == 0 && omit(element) {
                    note(removed, "XML metadata element");
                    continue;
                }
            }
            Event::Comment(_) if skipping == 0 => {
                note(removed, "XML comments and processing instructions");
                continue;
            }
            Event::PI(instruction)
                if skipping == 0
                    && (remove_instructions || instruction.target() != "xml-stylesheet") =>
            {
                note(removed, "XML comments and processing instructions");
                continue;
            }
            _ => {}
        }
        if skipping == 0 {
            writer.write_event(event).map_err(|_| malformed())?;
        }
    }
    if depth != 0 || roots != 1 {
        return Err(malformed());
    }
    Ok(writer.into_inner())
}

pub(super) fn svg(format: AssetFormat, bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    let mut removed = Removed::new();
    let compressed = format == AssetFormat::Svgz;
    let mut decoded = Vec::new();
    let source = if compressed {
        GzDecoder::new(bytes)
            .take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut decoded)?;
        if decoded.len() as u64 > MAX_FILE_BYTES {
            return Err(Error::Limit);
        }
        if bytes.get(3).is_some_and(|flags| flags & 0x1e != 0)
            || bytes.get(4..8).is_some_and(|time| time != [0; 4])
        {
            note(&mut removed, "Gzip header properties");
        }
        &decoded
    } else {
        bytes
    };
    let result = rewrite_xml(
        source,
        mode.full(),
        |element| {
            let local = element.local_name();
            local.as_ref() == "metadata"
                || mode.full() && matches!(local.as_ref(), "title" | "desc")
        },
        &mut removed,
    )?;
    if !compressed {
        return Ok((result, removed));
    }
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(&result)?;
    Ok((encoder.finish()?, removed))
}

fn property_part(format: AssetFormat, path: &str) -> bool {
    match format {
        AssetFormat::Docx | AssetFormat::Xlsx | AssetFormat::Pptx => {
            path.to_ascii_lowercase().starts_with("docprops/")
        }
        AssetFormat::Odt => matches!(path, "meta.xml" | "Thumbnails/thumbnail.png"),
        _ => false,
    }
}

fn signature_part(path: &str) -> bool {
    let path = path.to_ascii_lowercase();
    path.starts_with("_xmlsignatures/") || path == "meta-inf/documentsignatures.xml"
}

fn package_ref(format: AssetFormat, element: &BytesStart<'_>, mode: CleanerMode) -> bool {
    let local = element.local_name();
    let attribute = match local.as_ref() {
        "Override" => "PartName",
        "Relationship" => "Target",
        "file-entry" if format == AssetFormat::Odt => "full-path",
        _ => return false,
    };
    element.attributes().flatten().any(|item| {
        let key = item.key.local_name();
        if key.as_ref() == attribute {
            let path = item.value.trim_start_matches('/');
            return property_part(format, path) || mode.full() && signature_part(path);
        }
        mode.full() && key.as_ref() == "Type" && item.value.contains("/digital-signature/")
    })
}

pub(super) fn zip(format: AssetFormat, bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    let mut quota = MAX_FILE_BYTES;
    clean_zip(format, bytes, 0, &mut quota, mode)
}

fn clean_zip(
    format: AssetFormat,
    bytes: &[u8],
    depth: usize,
    quota: &mut u64,
    mode: CleanerMode,
) -> Result<Cleaned> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| malformed())?;
    if archive.len() > 10_000 || depth > 3 {
        return Err(Error::Limit);
    }
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let mut removed = Removed::new();
    if !archive.comment().is_empty() {
        note(&mut removed, "ZIP archive comment");
    }
    let mut names = HashSet::new();
    for index in 0..archive.len() {
        let mut member = archive.by_index(index).map_err(|_| malformed())?;
        let name = member.name().map_err(|_| malformed())?.into_owned();
        if member.enclosed_name().is_none()
            || member.is_symlink()
            || member.encrypted()
            || name.contains(['\\', ':'])
            || !names.insert(name.to_ascii_lowercase())
            || name.split('/').any(|part| matches!(part, "." | ".."))
        {
            return Err(malformed());
        }
        if format != AssetFormat::Zip && signature_part(&name) {
            if mode.full() {
                note(&mut removed, "Office digital signatures");
                continue;
            }
            return Err(Error::Invalid(
                "Signed office packages require a signature-aware cleaner",
            ));
        }
        if property_part(format, &name) {
            note(&mut removed, "Office document properties and thumbnails");
            continue;
        }
        if !member.comment().is_empty() {
            note(&mut removed, "ZIP member comment");
        }
        if member
            .last_modified()
            .is_some_and(|time| time != zip::DateTime::default())
        {
            note(&mut removed, "ZIP member timestamps");
        }
        if member.extra_data().is_some_and(|data| !data.is_empty()) {
            note(&mut removed, "ZIP member extra fields");
        }
        let options = SimpleFileOptions::default();
        if member.is_dir() {
            writer
                .add_directory(name, options)
                .map_err(|_| malformed())?;
            continue;
        }
        if member.size() > *quota {
            return Err(Error::Limit);
        }
        let mut content = Vec::new();
        let limit = member.size() + 1;
        (&mut member).take(limit).read_to_end(&mut content)?;
        if content.len() as u64 != member.size() {
            return Err(malformed());
        }
        *quota -= member.size();
        let stored = format == AssetFormat::Odt && name == "mimetype";
        if stored && index != 0 {
            return Err(malformed());
        }
        let cleaned = if format != AssetFormat::Zip
            && (matches!(
                name.as_str(),
                "[Content_Types].xml" | "_rels/.rels" | "META-INF/manifest.xml"
            ) || mode.full() && (name.ends_with(".xml") || name.ends_with(".rels")))
        {
            rewrite_xml(
                &content,
                true,
                |element| package_ref(format, element, mode),
                &mut removed,
            )?
        } else if let Some((cleaned, tags)) = clean_member(&name, &content, depth, quota, mode)? {
            add_value(
                &mut removed,
                "Metadata in embedded files",
                tags.values().sum(),
            );
            cleaned
        } else {
            content
        };
        writer
            .start_file(
                name,
                options.compression_method(if stored {
                    CompressionMethod::Stored
                } else {
                    CompressionMethod::Deflated
                }),
            )
            .map_err(|_| malformed())?;
        writer.write_all(&cleaned)?;
    }
    let required = match format {
        AssetFormat::Docx => Some("word/document.xml"),
        AssetFormat::Xlsx => Some("xl/workbook.xml"),
        AssetFormat::Pptx => Some("ppt/presentation.xml"),
        AssetFormat::Odt => Some("content.xml"),
        _ => None,
    };
    if required.is_some_and(|entry| !names.contains(entry)) {
        return Err(malformed());
    }
    if format == AssetFormat::Odt && !names.contains("mimetype") {
        return Err(malformed());
    }
    Ok((
        writer.finish().map_err(|_| malformed())?.into_inner(),
        removed,
    ))
}

fn clean_member(
    name: &str,
    content: &[u8],
    depth: usize,
    quota: &mut u64,
    mode: CleanerMode,
) -> Result<Option<Cleaned>> {
    let extension = name
        .rsplit_once('.')
        .map_or(String::new(), |(_, extension)| {
            extension.to_ascii_lowercase()
        });
    let cleaned = match extension.as_str() {
        "jpg" | "jpeg" if content.starts_with(b"\xff\xd8") => images::jpeg(content, mode)?,
        "png" if content.starts_with(b"\x89PNG\r\n\x1a\n") => images::png(content, mode)?,
        "gif" if content.starts_with(b"GIF8") => images::gif(content, mode)?,
        "webp" if content.get(8..12) == Some(b"WEBP") => images::webp(content, mode)?,
        "wav" if content.get(8..12) == Some(b"WAVE") => media::wav(content, mode)?,
        "flac" if content.starts_with(b"fLaC") => media::flac(content, mode)?,
        "pdf" if content.starts_with(b"%PDF-") => pdf(content, mode)?,
        "svg" => svg(AssetFormat::Svg, content, mode)?,
        "svgz" => svg(AssetFormat::Svgz, content, mode)?,
        "zip" | "docx" | "xlsx" | "pptx" | "odt" if content.starts_with(b"PK") => {
            let format = match extension.as_str() {
                "docx" => AssetFormat::Docx,
                "xlsx" => AssetFormat::Xlsx,
                "pptx" => AssetFormat::Pptx,
                "odt" => AssetFormat::Odt,
                _ => AssetFormat::Zip,
            };
            clean_zip(format, content, depth + 1, quota, mode)?
        }
        _ if mode.full() => {
            let leaf = name.rsplit('/').next().unwrap_or(name);
            let Ok(format) = AssetFormat::from_path(std::path::Path::new(leaf)) else {
                return Ok(None);
            };
            if matches!(
                format,
                AssetFormat::Zip
                    | AssetFormat::Docx
                    | AssetFormat::Xlsx
                    | AssetFormat::Pptx
                    | AssetFormat::Odt
            ) {
                return Ok(None);
            }
            match super::clean(format, leaf, content.to_vec(), mode) {
                Ok(cleaned) => cleaned,
                Err(Error::Link("CLEAN_FORMAT_UNAVAILABLE" | "OPENUSD_COMPONENT_REQUIRED", _)) => {
                    return Ok(None);
                }
                Err(error) => return Err(error),
            }
        }
        _ => return Ok(None),
    };
    Ok(Some(cleaned))
}
