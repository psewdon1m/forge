use std::{
    fs::File,
    io::{Cursor, Read},
    process::Stdio,
    time::{Duration, Instant},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::Value;

use super::{MAX_ARTIFACTS, Status};
use crate::{
    Result,
    local_tool::{Scratch, ToolOutput, run_bounded},
    project::analysis::metadata::tools::Tools,
};

type Zip<'a> = zip::ZipArchive<Cursor<&'a [u8]>>;

pub(super) struct Members<'a> {
    pub name: &'static str,
    pub status: Status,
    pub issue: Option<&'static str>,
    pub facts: Vec<(String, Value)>,
    pub entries: Vec<Member>,
    reader: Reader<'a>,
}

enum Reader<'a> {
    Zip(Box<Zip<'a>>),
    External(Scratch),
    Inline(Vec<String>),
    Empty,
}

pub(super) struct Member {
    pub index: usize,
    pub name: String,
    pub bytes: Option<u64>,
    pub status: Status,
}

impl<'a> Members<'a> {
    fn new(name: &'static str, reader: Reader<'a>) -> Self {
        Self {
            name,
            status: Status::Complete,
            issue: None,
            facts: vec![],
            entries: vec![],
            reader,
        }
    }

    fn skipped(name: &'static str, status: Status, reason: &'static str) -> Self {
        Self {
            status,
            issue: Some(reason),
            ..Self::new(name, Reader::Empty)
        }
    }

    pub(super) fn take_entries(&mut self) -> Vec<Member> {
        std::mem::take(&mut self.entries)
    }

    pub(super) fn read(
        &mut self,
        tools: &Tools,
        member: &Member,
        max: usize,
        deadline: Instant,
    ) -> Result<std::result::Result<Vec<u8>, Status>> {
        let data = match &mut self.reader {
            Reader::Zip(archive) => {
                let Ok(mut file) = archive.by_index(member.index) else {
                    return Ok(Err(Status::Malformed));
                };
                let mut bytes = Vec::new();
                if (&mut file)
                    .take(max as u64 + 1)
                    .read_to_end(&mut bytes)
                    .is_err()
                {
                    return Ok(Err(Status::Malformed));
                }
                bytes
            }
            Reader::External(scratch) => {
                let archive = scratch
                    .file
                    .file_name()
                    .and_then(|name| name.to_str())
                    .expect("generated name");
                let args = [
                    "x",
                    "-so",
                    "-spd",
                    "-bso0",
                    "-bsp0",
                    "-p-",
                    "--",
                    archive,
                    member.name.as_str(),
                ];
                let Some(program) = &tools.archive else {
                    return Ok(Err(Status::Unavailable));
                };
                match run_bounded(
                    program,
                    &scratch.directory,
                    &args,
                    Stdio::null(),
                    (remaining_time(deadline), max as u64),
                    &mut || Ok(()),
                )? {
                    ToolOutput::Complete(data) => data,
                    ToolOutput::OutputLimit | ToolOutput::TimedOut => {
                        return Ok(Err(Status::Limit));
                    }
                    ToolOutput::Failed => return Ok(Err(Status::Malformed)),
                }
            }
            Reader::Inline(contents) => {
                let Some(data) = contents
                    .get(member.index)
                    .filter(|data| !data.is_empty() || member.bytes == Some(0))
                else {
                    return Ok(Err(Status::Malformed));
                };
                let Ok(data) = STANDARD.decode(data) else {
                    return Ok(Err(Status::Malformed));
                };
                data
            }
            Reader::Empty => return Ok(Err(Status::Unsupported)),
        };
        Ok(if data.len() > max {
            Err(Status::Limit)
        } else if member.bytes.is_some_and(|size| size != data.len() as u64) {
            Err(Status::Malformed)
        } else {
            Ok(data)
        })
    }
}

fn remaining_time(deadline: Instant) -> Duration {
    deadline
        .saturating_duration_since(Instant::now())
        .min(Duration::from_secs(4))
}

pub(super) fn members<'a>(
    tools: &Tools,
    name: &str,
    bytes: &'a [u8],
    deadline: Instant,
) -> Result<Option<Members<'a>>> {
    if bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06") {
        return Ok(Some(zip(bytes)));
    }
    if bytes.starts_with(b"7z\xbc\xaf\x27\x1c") || bytes.starts_with(b"Rar!\x1a\x07") {
        return external(tools, name, bytes, deadline).map(Some);
    }
    if bytes[..bytes.len().min(1024)]
        .windows(5)
        .any(|window| window == b"%PDF-")
    {
        return pdf(name, bytes, deadline).map(Some);
    }
    if bytes.starts_with(b"\xff\xd8\xff") {
        return Ok(jpeg_thumbnail(bytes)
            .map(|bytes| inline("JPEG EXIF thumbnail", "thumbnail.jpg", bytes)));
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Ok(
            png_profile(bytes).map(|bytes| inline("PNG color profile", "profile.icc", bytes))
        );
    }
    if bytes.starts_with(b"glTF") || name.to_ascii_lowercase().ends_with(".gltf") {
        return Ok(gltf_images(bytes));
    }
    Ok(None)
}

fn push_inline(members: &mut Members<'_>, name: &str, data: &[u8]) {
    let Reader::Inline(contents) = &mut members.reader else {
        return;
    };
    members.entries.push(Member {
        index: contents.len(),
        name: visible_name(name),
        bytes: Some(data.len() as u64),
        status: Status::Complete,
    });
    contents.push(STANDARD.encode(data));
}

fn inline<'a>(analyzer: &'static str, name: &str, bytes: Vec<u8>) -> Members<'a> {
    let mut members = Members::new(analyzer, Reader::Inline(Vec::new()));
    push_inline(&mut members, name, &bytes);
    members
}

fn jpeg_thumbnail(bytes: &[u8]) -> Option<Vec<u8>> {
    use exif::{In, Tag};
    let mut offset = 2;
    for _ in 0..64 {
        if bytes.get(offset) != Some(&0xff) {
            return None;
        }
        while bytes.get(offset) == Some(&0xff) {
            offset += 1;
        }
        let marker = *bytes.get(offset)?;
        if matches!(marker, 0xd9 | 0xda) {
            return None;
        }
        let size = usize::from(u16::from_be_bytes(super::structures::le(
            bytes,
            offset + 1,
        )?));
        if size < 2 {
            return None;
        }
        let end = offset + 1 + size;
        let data = bytes.get(offset + 3..end)?;
        offset = end;
        if marker != 0xe1 {
            continue;
        }
        let Some(tiff) = data.strip_prefix(b"Exif\0\0") else {
            continue;
        };
        let exif = exif::Reader::new().read_raw(tiff.to_vec()).ok()?;
        let field = |tag| {
            exif.get_field(tag, In::THUMBNAIL)?
                .value
                .get_uint(0)
                .map(|number| number as usize)
        };
        let start = field(Tag::JPEGInterchangeFormat)?;
        let length = field(Tag::JPEGInterchangeFormatLength)?;
        let image = tiff.get(start..start.checked_add(length)?)?;
        return image.starts_with(b"\xff\xd8\xff").then(|| image.to_vec());
    }
    None
}

fn png_profile(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut offset = 8;
    for _ in 0..128 {
        let size = u32::from_be_bytes(super::structures::le(bytes, offset)?) as usize;
        let code = bytes.get(offset + 4..offset + 8)?;
        let data = bytes.get(offset + 8..offset + 8 + size)?;
        if code == b"iCCP" {
            let zero = data.iter().take(80).position(|byte| *byte == 0)?;
            if data.get(zero + 1) != Some(&0) {
                return None;
            }
            let mut profile = Vec::new();
            flate2::read::ZlibDecoder::new(data.get(zero + 2..)?)
                .take(super::MAX_MEMBER as u64 + 1)
                .read_to_end(&mut profile)
                .ok()?;
            return (profile.len() <= super::MAX_MEMBER && profile.get(36..40) == Some(b"acsp"))
                .then_some(profile);
        }
        if code == b"IDAT" || code == b"IEND" {
            break;
        }
        offset += 12 + size;
    }
    None
}

fn gltf_images(bytes: &[u8]) -> Option<Members<'_>> {
    let (json, binary) = if bytes.starts_with(b"glTF") {
        let size = u32::from_le_bytes(super::structures::le(bytes, 12)?) as usize;
        if bytes.get(16..20) != Some(b"JSON") {
            return None;
        }
        let tail = 20 + size;
        let binary = (bytes.get(tail + 4..tail + 8) == Some(b"BIN\0"))
            .then(|| {
                let size = u32::from_le_bytes(super::structures::le(bytes, tail)?) as usize;
                bytes.get(tail + 8..tail + 8 + size)
            })
            .flatten();
        (bytes.get(20..tail)?, binary)
    } else {
        (bytes, None)
    };
    if json.len() > 8 * 1024 * 1024 {
        return None;
    }
    let document: Value = serde_json::from_slice(json).ok()?;
    let images = document.get("images")?.as_array()?;
    let views = document.get("bufferViews").and_then(Value::as_array);
    let mut members = Members::new("glTF textures", Reader::Inline(Vec::new()));
    let mut remaining = 8 * 1024 * 1024;
    for (index, image) in images.iter().take(64).enumerate() {
        let data = image
            .get("uri")
            .and_then(Value::as_str)
            .and_then(|uri| uri.strip_prefix("data:image/")?.split_once(";base64,"))
            .and_then(|(_, data)| (data.len() <= 4 * 1024 * 1024).then_some(data))
            .and_then(|data| STANDARD.decode(data).ok());
        let data = data.as_deref().or_else(|| {
            let view = usize::try_from(image.get("bufferView")?.as_u64()?).ok()?;
            let view = views?.get(view)?;
            if view.get("buffer")?.as_u64()? != 0 {
                return None;
            }
            let offset =
                usize::try_from(view.get("byteOffset").and_then(Value::as_u64).unwrap_or(0))
                    .ok()?;
            let bytes = usize::try_from(view.get("byteLength")?.as_u64()?).ok()?;
            binary?.get(offset..offset.checked_add(bytes)?)
        });
        let Some(data) = data else { continue };
        if data.len() > super::MAX_MEMBER || data.len() > remaining {
            members.status = Status::Limit;
            members.issue = Some("Embedded textures exceed the image budget.");
            continue;
        }
        let extension = if data.starts_with(b"\x89PNG") {
            "png"
        } else if data.starts_with(b"\xff\xd8\xff") {
            "jpg"
        } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
            "webp"
        } else {
            "bin"
        };
        push_inline(
            &mut members,
            &format!("texture-{}.{}", index + 1, extension),
            data,
        );
        remaining -= data.len();
    }
    if images.len() > 64 {
        members.status = Status::Limit;
        members.issue = Some("The image listing exceeds the texture budget.");
    }
    Some(members)
}

pub(super) fn safe_member_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 512
        && !name.starts_with(['@', '-'])
        && !name.contains(':')
        && !name.chars().any(char::is_control)
        && name
            .split(['/', '\\'])
            .all(|part| !matches!(part, "" | "." | ".."))
}

fn zip(bytes: &[u8]) -> Members<'_> {
    const ANALYZER: &str = "ZIP structure";
    let Ok(mut archive) = zip::ZipArchive::new(Cursor::new(bytes)) else {
        return Members::skipped(
            ANALYZER,
            Status::Malformed,
            "The ZIP central directory could not be read.",
        );
    };
    let count = archive.len();
    let mut members = Members::new(ANALYZER, Reader::Empty);
    for index in 0..count.min(MAX_ARTIFACTS) {
        let Ok(file) = archive.by_index_raw(index) else {
            members.status = Status::Partial;
            members.issue = Some("An archive member header could not be read.");
            continue;
        };
        if file.is_dir() {
            continue;
        }
        let name = file.name().map(|name| name.to_string()).unwrap_or_default();
        let status =
            if file.is_symlink() || file.enclosed_name().is_none() || !safe_member_name(&name) {
                Status::Unsupported
            } else if file.encrypted() {
                Status::Encrypted
            } else {
                Status::Complete
            };
        members.entries.push(Member {
            index,
            name: visible_name(&name),
            bytes: Some(file.size()),
            status,
        });
    }
    if count > MAX_ARTIFACTS {
        members.status = Status::Limit;
        members.issue = Some("The archive exceeds the number of entries inspected per file.");
    }
    members
        .facts
        .push(("Archive members".into(), serde_json::json!(count)));
    members.reader = Reader::Zip(Box::new(archive));
    members
}

fn external<'a>(tools: &Tools, name: &str, bytes: &[u8], deadline: Instant) -> Result<Members<'a>> {
    const ANALYZER: &str = "7-Zip structure";
    let Some(program) = &tools.archive else {
        return Ok(Members::skipped(
            ANALYZER,
            Status::Unavailable,
            "7-Zip is unavailable.",
        ));
    };
    let scratch = Scratch::new(name, bytes)?;
    let archive = scratch
        .file
        .file_name()
        .and_then(|name| name.to_str())
        .expect("generated name");
    let args = ["l", "-slt", "-ba", "-sccUTF-8", "-p-", "--", archive];
    let output = run_bounded(
        program,
        &scratch.directory,
        &args,
        Stdio::null(),
        (remaining_time(deadline), 512 * 1024),
        &mut || Ok(()),
    )?;
    let text = match output {
        ToolOutput::Complete(bytes) => String::from_utf8(bytes).ok(),
        ToolOutput::OutputLimit | ToolOutput::TimedOut => {
            return Ok(Members::skipped(
                ANALYZER,
                Status::Limit,
                "Archive listing exceeds the inspection budget.",
            ));
        }
        ToolOutput::Failed => {
            return Ok(Members::skipped(
                ANALYZER,
                Status::Malformed,
                "The archive listing failed or requires a password.",
            ));
        }
    };
    let Some(text) = text else {
        return Ok(Members::skipped(
            ANALYZER,
            Status::Malformed,
            "The archive listing is invalid.",
        ));
    };
    let mut members = Members::new(ANALYZER, Reader::External(scratch));
    let normalized = text.replace("\r\n", "\n");
    for (index, entry) in normalized
        .split("\n\n")
        .filter(|entry| !entry.is_empty())
        .enumerate()
    {
        if index >= MAX_ARTIFACTS {
            members.status = Status::Limit;
            members.issue = Some("The archive exceeds the number of entries inspected per file.");
            break;
        }
        let get = |key| {
            entry
                .lines()
                .filter_map(|line| line.split_once(" = "))
                .find_map(|(field, content)| (field == key).then_some(content))
        };
        let Some(name) = get("Path") else { continue };
        let attr = get("Attributes").unwrap_or_default();
        if get("Folder") == Some("+") || attr.starts_with('D') {
            continue;
        }
        let status = if !safe_member_name(name)
            || get("Symbolic Link").is_some()
            || get("Hard Link").is_some()
            || attr.starts_with('L')
        {
            Status::Unsupported
        } else if get("Encrypted") == Some("+") {
            Status::Encrypted
        } else {
            Status::Complete
        };
        members.entries.push(Member {
            index,
            name: visible_name(name),
            bytes: get("Size").and_then(|n| n.parse().ok()),
            status,
        });
    }
    let mut counts = std::collections::BTreeMap::new();
    for entry in &members.entries {
        *counts.entry(entry.name.clone()).or_insert(0) += 1;
    }
    for entry in &mut members.entries {
        if counts[&entry.name] > 1 {
            entry.status = Status::Unsupported;
        }
    }
    Ok(members)
}

#[derive(Deserialize)]
struct PdfTree {
    facts: Vec<(String, Value)>,
    attachments: Vec<PdfAttachment>,
    limited: bool,
    encrypted: bool,
}

#[derive(Deserialize)]
struct PdfAttachment {
    name: String,
    bytes: Option<u64>,
    data: Option<String>,
}

fn pdf<'a>(name: &str, bytes: &[u8], deadline: Instant) -> Result<Members<'a>> {
    const ANALYZER: &str = "PDF structure";
    if bytes.len() as u64 > crate::research::MAX_PDF_BYTES {
        return Ok(Members::skipped(
            ANALYZER,
            Status::Limit,
            "The PDF exceeds the structure worker's input limit.",
        ));
    }
    let scratch = Scratch::new(name, bytes)?;
    let output = run_bounded(
        &std::env::current_exe()?,
        &scratch.directory,
        &["--inspect-pdf-structure"],
        File::open(&scratch.file)?.into(),
        (remaining_time(deadline), 4 * 1024 * 1024),
        &mut || Ok(()),
    )?;
    let data: PdfTree = match output {
        ToolOutput::Complete(bytes) => match serde_json::from_slice(&bytes) {
            Ok(data) => data,
            Err(_) => {
                return Ok(Members::skipped(
                    ANALYZER,
                    Status::Malformed,
                    "The PDF structure result is invalid.",
                ));
            }
        },
        ToolOutput::OutputLimit | ToolOutput::TimedOut => {
            return Ok(Members::skipped(
                ANALYZER,
                Status::Limit,
                "The PDF structure worker reached a resource limit.",
            ));
        }
        ToolOutput::Failed => {
            return Ok(Members::skipped(
                ANALYZER,
                Status::Malformed,
                "The PDF structure could not be parsed.",
            ));
        }
    };
    let mut members = Members::new(ANALYZER, Reader::Empty);
    members.facts = data.facts;
    if data.encrypted {
        members.status = Status::Encrypted;
        members.issue = Some("Encrypted objects require access to the document.");
    } else if data.limited {
        members.status = Status::Limit;
        members.issue = Some("The PDF object or attachment budget was reached.");
    }
    let mut contents = Vec::new();
    for (index, attachment) in data.attachments.into_iter().enumerate() {
        let status = if !safe_member_name(&attachment.name) {
            Status::Unsupported
        } else if attachment.data.is_some() {
            Status::Complete
        } else {
            Status::Limit
        };
        members.entries.push(Member {
            index,
            name: visible_name(&attachment.name),
            bytes: attachment.bytes,
            status,
        });
        contents.push(attachment.data.unwrap_or_default());
    }
    members.reader = Reader::Inline(contents);
    Ok(members)
}

fn visible_name(name: &str) -> String {
    name.chars()
        .filter(|character| !character.is_control())
        .take(512)
        .collect()
}
