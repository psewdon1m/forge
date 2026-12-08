use std::{
    collections::HashMap,
    fs::File,
    io::{Cursor, Read},
    process::Stdio,
    time::{Duration, Instant},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::Value;

use super::{MAX_ARTIFACTS, Status, StructureIssue};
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
    pub reasons: Vec<StructureIssue>,
    pub facts: Vec<(String, Value)>,
    pub entries: Vec<Member>,
    pub references: HashMap<usize, Vec<String>>,
    reader: Reader<'a>,
}

enum Reader<'a> {
    Zip(Box<Zip<'a>>),
    External(Scratch),
    Inline(Vec<String>),
    Extracted(Vec<Option<Vec<u8>>>),
    Borrowed(Vec<Vec<&'a [u8]>>),
    Empty,
}

pub(super) struct Member {
    pub index: usize,
    pub name: String,
    pub bytes: Option<u64>,
    pub status: Status,
    pub reason: Option<StructureIssue>,
}

impl<'a> Members<'a> {
    fn new(name: &'static str, reader: Reader<'a>) -> Self {
        Self {
            name,
            status: Status::Complete,
            issue: None,
            reasons: vec![],
            facts: vec![],
            entries: vec![],
            references: HashMap::new(),
            reader,
        }
    }

    pub(super) fn extracted(name: &'static str) -> Self {
        Self::new(name, Reader::Extracted(Vec::new()))
    }

    pub(super) fn borrowed(name: &'static str) -> Self {
        Self::new(name, Reader::Borrowed(Vec::new()))
    }

    pub(super) fn add_borrowed(&mut self, name: String, bytes: &'a [u8]) -> usize {
        self.add_borrowed_parts(name, vec![bytes])
    }

    pub(super) fn add_borrowed_parts(&mut self, name: String, parts: Vec<&'a [u8]>) -> usize {
        let Reader::Borrowed(contents) = &mut self.reader else {
            unreachable!("borrowed member requires a borrowed reader");
        };
        let index = contents.len();
        self.entries.push(Member {
            index,
            name,
            bytes: Some(parts.iter().map(|part| part.len() as u64).sum()),
            status: Status::Complete,
            reason: None,
        });
        contents.push(parts);
        index
    }

    pub(super) fn add_extracted(
        &mut self,
        name: &str,
        result: std::result::Result<Vec<u8>, Status>,
    ) {
        let Reader::Extracted(contents) = &mut self.reader else {
            return;
        };
        let (content, status) = match result {
            Ok(bytes) => (Some(bytes), Status::Complete),
            Err(status) => (None, status),
        };
        self.entries.push(Member {
            index: contents.len(),
            name: visible_name(name),
            bytes: content.as_ref().map(|bytes| bytes.len() as u64),
            status,
            reason: None,
        });
        contents.push(content);
    }

    fn skipped(name: &'static str, status: Status, reason: &'static str) -> Self {
        Self {
            status,
            issue: Some(reason),
            ..Self::new(name, Reader::Empty)
        }
    }

    fn stopped(name: &'static str, reason: StructureIssue) -> Self {
        Self {
            status: reason.status(),
            reasons: vec![reason],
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
    ) -> Result<std::result::Result<Vec<u8>, StructureIssue>> {
        let data = match &mut self.reader {
            Reader::Zip(archive) => {
                let mut file = match archive.by_index(member.index) {
                    Ok(file) => file,
                    Err(zip::result::ZipError::UnsupportedArchive(_)) => {
                        return Ok(Err(StructureIssue::UnsupportedMember));
                    }
                    Err(_) => return Ok(Err(StructureIssue::ArchiveMemberUnreadable)),
                };
                let mut bytes = Vec::new();
                let mut bounded = (&mut file).take(max as u64 + 1);
                let mut chunk = [0; 8192];
                loop {
                    if Instant::now() >= deadline {
                        return Ok(Err(StructureIssue::InspectionTimeout));
                    }
                    match bounded.read(&mut chunk) {
                        Ok(0) => break,
                        Ok(count) => bytes.extend_from_slice(&chunk[..count]),
                        Err(_) => return Ok(Err(StructureIssue::ArchiveMemberUnreadable)),
                    }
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
                    return Ok(Err(StructureIssue::ArchiveReaderMissing));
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
                    ToolOutput::OutputLimit => return Ok(Err(StructureIssue::DecodedOutputLimit)),
                    ToolOutput::TimedOut => return Ok(Err(StructureIssue::InspectionTimeout)),
                    ToolOutput::Failed => return Ok(Err(StructureIssue::ArchiveMemberUnreadable)),
                }
            }
            Reader::Inline(contents) => {
                let Some(data) = contents
                    .get(member.index)
                    .filter(|data| !data.is_empty() || member.bytes == Some(0))
                else {
                    return Ok(Err(StructureIssue::ArchiveMemberUnreadable));
                };
                let Ok(data) = STANDARD.decode(data) else {
                    return Ok(Err(StructureIssue::ArchiveMemberUnreadable));
                };
                data
            }
            Reader::Extracted(contents) => {
                let Some(data) = contents.get_mut(member.index).and_then(Option::take) else {
                    return Ok(Err(StructureIssue::ArchiveMemberUnreadable));
                };
                data
            }
            Reader::Borrowed(contents) => {
                let parts = &contents[member.index];
                let Some(size) = parts
                    .iter()
                    .try_fold(0usize, |size, part| size.checked_add(part.len()))
                else {
                    return Ok(Err(StructureIssue::DecodedOutputLimit));
                };
                if size > max {
                    return Ok(Err(StructureIssue::DecodedOutputLimit));
                }
                let mut data = Vec::with_capacity(size);
                for part in parts {
                    data.extend_from_slice(part);
                }
                data
            }
            Reader::Empty => return Ok(Err(StructureIssue::UnsupportedMember)),
        };
        Ok(if data.len() > max {
            Err(StructureIssue::DecodedOutputLimit)
        } else if member.bytes.is_some_and(|size| size != data.len() as u64) {
            Err(StructureIssue::ArchiveMemberSizeMismatch)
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
        reason: None,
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
        return Members::stopped(ANALYZER, StructureIssue::ArchiveDirectoryInvalid);
    };
    let count = archive.len();
    let mut members = Members::new(ANALYZER, Reader::Empty);
    for index in 0..count.min(MAX_ARTIFACTS) {
        let Ok(file) = archive.by_index_raw(index) else {
            members.status = Status::Partial;
            if !members
                .reasons
                .contains(&StructureIssue::ArchiveMemberUnreadable)
            {
                members
                    .reasons
                    .push(StructureIssue::ArchiveMemberUnreadable);
            }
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
            reason: (status == Status::Unsupported).then_some(StructureIssue::UnsafeMemberPath),
        });
    }
    if count > MAX_ARTIFACTS {
        members.status = Status::Limit;
        members.reasons.push(StructureIssue::ArtifactCountLimit);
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
        return Ok(Members::stopped(
            ANALYZER,
            StructureIssue::ArchiveReaderMissing,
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
            members.reasons.push(StructureIssue::ArtifactCountLimit);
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
            reason: (status == Status::Unsupported).then_some(StructureIssue::UnsafeMemberPath),
        });
    }
    let mut counts = std::collections::BTreeMap::new();
    for entry in &members.entries {
        *counts.entry(entry.name.clone()).or_insert(0) += 1;
    }
    for entry in &mut members.entries {
        if counts[&entry.name] > 1 {
            entry.status = Status::Unsupported;
            entry.reason = Some(StructureIssue::UnsupportedMember);
        }
    }
    Ok(members)
}

#[derive(Deserialize)]
struct PdfTree {
    facts: Vec<(String, Value)>,
    attachments: Vec<PdfAttachment>,
    encrypted: bool,
    issues: Vec<StructureIssue>,
    failure: Option<StructureIssue>,
}

#[derive(Deserialize)]
struct PdfAttachment {
    name: String,
    bytes: Option<u64>,
    data: Option<String>,
    reason: Option<StructureIssue>,
}

fn pdf<'a>(name: &str, bytes: &[u8], deadline: Instant) -> Result<Members<'a>> {
    const ANALYZER: &str = "PDF structure";
    if bytes.len() as u64 > crate::research::MAX_PDF_BYTES {
        return Ok(Members::stopped(ANALYZER, StructureIssue::PdfInputLimit));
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
                return Ok(Members::stopped(ANALYZER, StructureIssue::PdfWorkerFailed));
            }
        },
        ToolOutput::OutputLimit => {
            return Ok(Members::stopped(
                ANALYZER,
                StructureIssue::PdfReaderOutputLimit,
            ));
        }
        ToolOutput::TimedOut => {
            return Ok(Members::stopped(
                ANALYZER,
                StructureIssue::InspectionTimeout,
            ));
        }
        ToolOutput::Failed => {
            return Ok(Members::stopped(ANALYZER, StructureIssue::PdfWorkerFailed));
        }
    };
    if let Some(failure) = data.failure {
        return Ok(Members::stopped(ANALYZER, failure));
    }
    let mut members = Members::new(ANALYZER, Reader::Empty);
    members.facts = data.facts;
    if data.encrypted {
        members.status = Status::Encrypted;
        members.issue = Some("Encrypted objects require access to the document.");
    } else if data
        .issues
        .iter()
        .any(|reason| reason.status() == Status::Limit)
    {
        members.status = Status::Limit;
    } else if !data.issues.is_empty() {
        members.status = Status::Partial;
    }
    members.reasons = data.issues;
    let mut contents = Vec::new();
    for (index, attachment) in data.attachments.into_iter().enumerate() {
        let reason = if !safe_member_name(&attachment.name) {
            Some(StructureIssue::UnsafeMemberPath)
        } else if attachment.data.is_none() {
            attachment
                .reason
                .or(Some(StructureIssue::PdfAttachmentUnreadable))
        } else {
            None
        };
        members.entries.push(Member {
            index,
            name: visible_name(&attachment.name),
            bytes: attachment.bytes,
            status: reason.map_or(Status::Complete, StructureIssue::status),
            reason,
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
