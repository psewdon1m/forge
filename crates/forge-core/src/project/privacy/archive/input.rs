use std::{collections::BTreeMap, io::Read, ops::Range, path::Path};

use flate2::bufread::DeflateDecoder;

use super::{
    CENTRAL, DESCRIPTOR, END, LOCAL, MAX_DEPTH, MAX_ENTRIES, MAX_SOURCE, checksum, integer,
    invalid, word,
};
use crate::{AssetFormat, Error, Result};

const MAX_EXPANDED: u64 = 192 * 1024 * 1024;
const UTF8: u16 = 1 << 11;
const DATA_DESCRIPTOR: u16 = 1 << 3;
const ENCRYPTED: u16 = 1 | (1 << 6) | (1 << 13);

#[derive(Clone, Copy)]
pub(in crate::project) enum Issue {
    Encrypted,
    Unsafe,
    Unsupported,
    Corrupt,
}

impl Issue {
    pub(in crate::project) fn reason(self) -> &'static str {
        match self {
            Self::Encrypted => "Encrypted member",
            Self::Unsafe => "Unsafe path, link or attributes",
            Self::Unsupported => "Unsupported member format or features",
            Self::Corrupt => "Invalid member data or nested ZIP",
        }
    }

    pub(in crate::project) fn error(self) -> Error {
        match self {
            Self::Encrypted => {
                Error::Link("CLEAN_ZIP_ENCRYPTED_MEMBER", "A ZIP member is encrypted")
            }
            Self::Unsafe => Error::Link(
                "CLEAN_ZIP_UNSAFE_MEMBER",
                "A ZIP member has an unsafe path, link or attributes",
            ),
            Self::Unsupported => Error::Link(
                "CLEAN_ZIP_UNSUPPORTED_MEMBER",
                "A ZIP member has an unsupported format or features",
            ),
            Self::Corrupt => Error::Link(
                "CLEAN_ZIP_MEMBER_INTEGRITY",
                "A ZIP member has invalid data or a malformed nested ZIP",
            ),
        }
    }
}

pub(in crate::project) enum Member {
    File {
        id: u32,
        path: String,
        format: AssetFormat,
        bytes: Vec<u8>,
    },
    MaterialLibrary {
        id: u32,
        path: String,
        bytes: Vec<u8>,
    },
    Archive(SourceArchive),
    Blocked(Issue),
}

pub(in crate::project) struct SourceArchive {
    pub members: Vec<Member>,
}

struct Budget {
    entries: usize,
    expanded: u64,
}

struct Header<'a> {
    flags: u16,
    method: u16,
    compressed: usize,
    size: usize,
    crc: u32,
    name: &'a [u8],
    extra: &'a [u8],
    host: u8,
    attributes: u32,
    offset: usize,
}

fn directory(bytes: &[u8]) -> Result<(usize, &[u8], &[u8])> {
    let end = (bytes.len().saturating_sub(22 + u16::MAX as usize)..bytes.len().saturating_sub(21))
        .rev()
        .filter_map(|offset| {
            bytes
                .get(offset..)
                .filter(|tail| {
                    tail.len() >= 22
                        && tail.starts_with(END)
                        && tail.len() == 22 + usize::from(word(tail, 20))
                })
                .map(|tail| (offset, tail))
        })
        .next()
        .ok_or_else(invalid)?;
    let (offset, fields) = end;
    let count = word(fields, 10);
    if word(fields, 4) != 0 || word(fields, 6) != 0 || word(fields, 8) != count || count == u16::MAX
    {
        return Err(invalid());
    }
    let start = integer(fields, 16) as usize;
    let table = bytes.get(start..offset).ok_or_else(invalid)?;
    if table.len() != integer(fields, 12) as usize {
        return Err(invalid());
    }
    Ok((usize::from(count), &bytes[..start], table))
}

fn central<'a>(directory: &mut &'a [u8]) -> Result<Header<'a>> {
    let fixed = directory
        .get(..46)
        .filter(|data| data.starts_with(CENTRAL))
        .ok_or_else(invalid)?;
    let name_size = usize::from(word(fixed, 28));
    let extra_size = usize::from(word(fixed, 30));
    let content = 46 + name_size + extra_size;
    let end = content + usize::from(word(fixed, 32));
    let (central, tail) = directory.split_at_checked(end).ok_or_else(invalid)?;
    *directory = tail;
    if word(fixed, 34) != 0
        || [20, 24, 42]
            .iter()
            .any(|&at| integer(fixed, at) == u32::MAX)
    {
        return Err(invalid());
    }
    Ok(Header {
        flags: word(fixed, 8),
        method: word(fixed, 10),
        crc: integer(fixed, 16),
        compressed: integer(fixed, 20) as usize,
        size: integer(fixed, 24) as usize,
        name: &central[46..46 + name_size],
        extra: &central[46 + name_size..content],
        host: fixed[5],
        attributes: integer(fixed, 38),
        offset: integer(fixed, 42) as usize,
    })
}

struct Local<'a> {
    span: Range<usize>,
    extra: &'a [u8],
    data: &'a [u8],
}

fn local<'a>(bytes: &'a [u8], record: &Header<'_>) -> Result<Local<'a>> {
    let tail = bytes.get(record.offset..).ok_or_else(invalid)?;
    let fixed = tail
        .get(..30)
        .filter(|field| field.starts_with(LOCAL))
        .ok_or_else(invalid)?;
    if word(fixed, 6) != record.flags || word(fixed, 8) != record.method {
        return Err(invalid());
    }
    let name_end = 30 + usize::from(word(fixed, 26));
    let data_start = name_end + usize::from(word(fixed, 28));
    let data_end = data_start
        .checked_add(record.compressed)
        .ok_or_else(invalid)?;
    if tail.get(30..name_end) != Some(record.name) {
        return Err(invalid());
    }
    let extra = tail.get(name_end..data_start).ok_or_else(invalid)?;
    let data = tail.get(data_start..data_end).ok_or_else(invalid)?;
    let expected = [record.crc, record.compressed as u32, record.size as u32];
    let reported = [integer(fixed, 14), integer(fixed, 18), integer(fixed, 22)];
    let end = if record.flags & DATA_DESCRIPTOR == 0 {
        if reported != expected {
            return Err(invalid());
        }
        data_end
    } else {
        if reported != [0; 3] && reported != expected {
            return Err(invalid());
        }
        let descriptor = &tail[data_end..];
        let matches = |descriptor: &[u8]| {
            descriptor.get(..12).is_some_and(|fields| {
                [integer(fields, 0), integer(fields, 4), integer(fields, 8)] == expected
            })
        };
        if descriptor.strip_prefix(DESCRIPTOR).is_some_and(matches) {
            data_end + 16
        } else if matches(descriptor) {
            data_end + 12
        } else {
            return Err(invalid());
        }
    };
    Ok(Local {
        span: record.offset..record.offset + end,
        extra,
        data,
    })
}

fn safe_path(name: &str) -> bool {
    let name = name.strip_suffix('/').unwrap_or(name);
    !name.is_empty()
        && name.len() <= 1024
        && !name.contains(['\\', ':', '<', '>', '"', '|', '?', '*'])
        && !name.chars().any(char::is_control)
        && name.split('/').all(|piece| {
            let legacy = piece
                .split('.')
                .next()
                .unwrap_or_default()
                .to_ascii_lowercase();
            let reserved = matches!(
                legacy.as_str(),
                "con" | "prn" | "aux" | "nul" | "conin$" | "conout$"
            ) || (legacy.len() == 4
                && (legacy.starts_with("com") || legacy.starts_with("lpt"))
                && legacy.as_bytes()[3].is_ascii_digit());
            !piece.is_empty() && !piece.ends_with(['.', ' ']) && !reserved
        })
}

fn plain_attributes(record: &Header<'_>, directory: bool) -> bool {
    let dos = record.attributes & 0xffff;
    if dos & 0x400 != 0 || !directory && dos & 0x10 != 0 {
        return false;
    }
    let kind = record.attributes >> 28;
    match record.host {
        3 | 19 => matches!((directory, kind), (_, 0) | (true, 4) | (false, 8)),
        0 | 10 | 14 => kind == 0 || matches!((directory, kind), (true, 4) | (false, 8)),
        _ => false,
    }
}

fn plain_extras(mut data: &[u8]) -> bool {
    while !data.is_empty() {
        let Some(field) = data.get(..4) else {
            return false;
        };
        // Timestamp and UID/GID records cannot express an alternate entry or a link.
        if !matches!(word(field, 0), 0x000a | 0x5455 | 0x7855 | 0x7875) {
            return false;
        }
        let Some(next) = data.get(4 + usize::from(word(field, 2))..) else {
            return false;
        };
        data = next;
    }
    true
}

fn member_format(name: &str) -> Option<AssetFormat> {
    let leaf = name.rsplit('/').next()?;
    AssetFormat::from_path(Path::new(leaf)).ok()
}

fn extract(
    record: &Header<'_>,
    data: &[u8],
    budget: &mut Budget,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<Option<Vec<u8>>> {
    let wanted = record.size as u64;
    if wanted > MAX_SOURCE
        || wanted > budget.expanded
        || wanted > (record.compressed as u64).saturating_mul(250) + 1024 * 1024
    {
        return Err(Error::Limit);
    }
    budget.expanded -= wanted;
    let bytes = if record.method == 0 {
        data.to_vec()
    } else {
        let mut decoder = DeflateDecoder::new(data);
        let mut inflated = Vec::with_capacity(record.size.min(64 * 1024));
        let mut buffer = [0u8; 64 * 1024];
        loop {
            checkpoint()?;
            let Ok(read) = decoder.read(&mut buffer) else {
                return Ok(None);
            };
            if read == 0 {
                break;
            }
            if inflated.len() + read > record.size {
                return Ok(None);
            }
            inflated.extend_from_slice(&buffer[..read]);
        }
        if !decoder.get_ref().is_empty() || decoder.total_in() as usize != data.len() {
            return Ok(None);
        }
        inflated
    };
    Ok((bytes.len() == record.size && checksum(&bytes) == record.crc).then_some(bytes))
}

fn scan(
    bytes: &[u8],
    depth: usize,
    budget: &mut Budget,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<SourceArchive> {
    if depth > MAX_DEPTH || bytes.len() as u64 > MAX_SOURCE {
        return Err(Error::Limit);
    }
    let (count, data, mut table) = directory(bytes)?;
    if count > budget.entries {
        return Err(Error::Limit);
    }
    let mut names = BTreeMap::new();
    let mut indexed = Vec::with_capacity(count);
    for _ in 0..count {
        checkpoint()?;
        let record = central(&mut table)?;
        let physical = local(data, &record)?;
        let name = std::str::from_utf8(record.name).ok();
        let directory = name.is_some_and(|part| part.ends_with('/'));
        if let Some(name) = name {
            let alias = name.trim_end_matches('/').to_lowercase();
            if names.insert(alias, directory).is_some() {
                return Err(invalid());
            }
        }
        indexed.push((record, physical, name, directory));
    }
    if !table.is_empty() {
        return Err(invalid());
    }
    for name in names.keys() {
        for (offset, _) in name.match_indices('/') {
            if names.get(&name[..offset]) == Some(&false) {
                return Err(invalid());
            }
        }
    }
    let mut spans = indexed
        .iter()
        .map(|(_, local, _, _)| local.span.clone())
        .collect::<Vec<_>>();
    spans.sort_unstable_by_key(|span| span.start);
    let mut end = 0;
    for span in spans {
        if span.start != end {
            return Err(invalid());
        }
        end = span.end;
    }
    if end != data.len() {
        return Err(invalid());
    }

    let mut members = Vec::new();
    for (record, local, name, directory) in indexed {
        checkpoint()?;
        budget.entries = budget.entries.checked_sub(1).ok_or(Error::Limit)?;
        let id = (MAX_ENTRIES - budget.entries) as u32;
        let member = if record.flags & ENCRYPTED != 0 || record.method == 99 {
            Member::Blocked(Issue::Encrypted)
        } else if name.is_none_or(|name| !safe_path(name))
            || !plain_attributes(&record, directory)
            || !plain_extras(record.extra)
            || !plain_extras(local.extra)
        {
            Member::Blocked(Issue::Unsafe)
        } else if record.flags & !(UTF8 | DATA_DESCRIPTOR | 6) != 0
            || !matches!(record.method, 0 | 8)
        {
            Member::Blocked(Issue::Unsupported)
        } else if directory {
            if record.size == 0
                && record.crc == 0
                && extract(&record, local.data, budget, checkpoint)?.is_some()
            {
                continue;
            }
            Member::Blocked(Issue::Corrupt)
        } else if name.is_some_and(|name| {
            name.rsplit_once('.')
                .is_some_and(|(_, suffix)| suffix.eq_ignore_ascii_case("mtl"))
        }) {
            if record.size > 1024 * 1024 {
                return Err(Error::Limit);
            }
            match extract(&record, local.data, budget, checkpoint)? {
                Some(bytes) => Member::MaterialLibrary {
                    id,
                    path: name.ok_or_else(invalid)?.into(),
                    bytes,
                },
                None => Member::Blocked(Issue::Corrupt),
            }
        } else if let Some(format) = name
            .and_then(member_format)
            .filter(|&format| super::super::capability_registry::archive_member_profile(format))
        {
            match extract(&record, local.data, budget, checkpoint)? {
                Some(bytes) if format == AssetFormat::Zip => {
                    match scan(&bytes, depth + 1, budget, checkpoint) {
                        Ok(child) => Member::Archive(child),
                        Err(Error::Link("CLEAN_ZIP_STRUCTURE", _)) => {
                            Member::Blocked(Issue::Corrupt)
                        }
                        Err(error) => return Err(error),
                    }
                }
                Some(bytes) => Member::File {
                    id,
                    path: name.ok_or_else(invalid)?.into(),
                    format,
                    bytes,
                },
                None => Member::Blocked(Issue::Corrupt),
            }
        } else {
            Member::Blocked(Issue::Unsupported)
        };
        members.push(member);
    }
    Ok(SourceArchive { members })
}

pub(in crate::project) fn read_source(
    bytes: &[u8],
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<SourceArchive> {
    scan(
        bytes,
        0,
        &mut Budget {
            entries: MAX_ENTRIES,
            expanded: MAX_EXPANDED,
        },
        checkpoint,
    )
}
