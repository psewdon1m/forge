use std::{borrow::Cow, collections::BTreeMap, io::Read, ops::Range};

use ttf_parser::{RawFace, Tag, cmap, name};

use super::details::{Inspection, Origin, be16, be32};

const TABLE_LIMIT: usize = 24 * 1024 * 1024;
const TAGS: [[u8; 4]; 3] = [*b"cmap", *b"name", *b"maxp"];
type TableRanges = BTreeMap<[u8; 4], Range<usize>>;

pub(super) fn inspect(value: &mut Inspection, bytes: &[u8]) {
    if bytes.starts_with(b"wOF2") {
        if let Some((data, tables)) = woff2(bytes) {
            inspect_face(value, "", |tag| {
                Some(Cow::Borrowed(data.get(tables.get(&tag)?.clone())?))
            });
        }
    } else if bytes.starts_with(b"wOFF") {
        inspect_face(value, "", |tag| woff_table(bytes, &tag));
    } else {
        let count = ttf_parser::fonts_in_collection(bytes).unwrap_or(1);
        if count > 1 {
            value.field("Font", Origin::Embedded, "Faces", count);
        }
        for index in 0..count.min(8) {
            if let Ok(face) = RawFace::parse(bytes, index) {
                let prefix = if count > 1 {
                    format!("{} · ", index + 1)
                } else {
                    String::new()
                };
                inspect_face(value, &prefix, |tag| {
                    face.table(Tag::from_bytes(&tag)).map(Cow::Borrowed)
                });
            }
        }
    }
}

fn inspect_face<'a>(
    value: &mut Inspection,
    prefix: &str,
    table: impl Fn([u8; 4]) -> Option<Cow<'a, [u8]>>,
) {
    let mut field = |origin, label, text: String| {
        value.field("Font", origin, &format!("{prefix}{label}"), text);
    };
    if let Some(maxp) = table(*b"maxp").filter(|data| data.len() >= 6) {
        field(Origin::Embedded, "Glyph count", be16(&maxp, 4).to_string());
    }
    if let Some(data) = table(*b"name")
        && let Some(names) = name::Table::parse(&data)
    {
        for entry in names.names.into_iter().take(512) {
            let label = match entry.name_id {
                1 => "Font family",
                2 => "Style",
                5 => "Font version",
                13 => "License",
                14 => "License URL",
                _ => continue,
            };
            if let Some(text) = entry.to_string() {
                field(Origin::Embedded, label, text);
            }
        }
    }
    if let Some(data) = table(*b"cmap")
        && let Some(cmap) = cmap::Table::parse(&data)
    {
        let tables = cmap
            .subtables
            .into_iter()
            .take(32)
            .filter(|table| table.is_unicode())
            .collect::<Vec<_>>();
        let limit = if tables.iter().any(|table| {
            matches!(
                table.format,
                cmap::Format::SegmentedCoverage(_)
                    | cmap::Format::ManyToOneRangeMappings(_)
                    | cmap::Format::TrimmedArray(_)
            )
        }) {
            0x10ffff
        } else {
            0xffff
        };
        let mut ranges = Vec::new();
        let mut count = 0;
        let mut first = None;
        let mut range_count = 0;
        for cp in 0..=limit + 1 {
            let present = cp <= limit
                && char::from_u32(cp).is_some()
                && tables
                    .iter()
                    .any(|table| table.glyph_index(cp).is_some_and(|id| id.0 != 0));
            if present {
                count += 1;
                first.get_or_insert(cp);
            } else if let Some(start) = first.take() {
                range_count += 1;
                if ranges.len() < 40 {
                    ranges.push(if start + 1 == cp {
                        format!("U+{start:04X}")
                    } else {
                        format!("U+{start:04X}–U+{:04X}", cp - 1)
                    });
                }
            }
        }
        if !tables.is_empty() {
            field(
                Origin::Derived,
                "Supported Unicode characters",
                count.to_string(),
            );
            field(
                Origin::Derived,
                "Unicode range count",
                range_count.to_string(),
            );
            field(
                Origin::Derived,
                "Unicode ranges (first 40)",
                ranges.join(", "),
            );
        }
    }
}

fn woff_table<'a>(bytes: &'a [u8], tag: &[u8; 4]) -> Option<Cow<'a, [u8]>> {
    let record = bytes
        .get(44..)?
        .chunks_exact(20)
        .take(be16(bytes, 12) as usize)
        .find(|item| item.starts_with(tag))?;
    let offset = be32(record, 4) as usize;
    let packed = be32(record, 8) as usize;
    let size = be32(record, 12) as usize;
    if size > TABLE_LIMIT || packed > size {
        return None;
    }
    let raw = bytes.get(offset..offset.checked_add(packed)?)?;
    if packed == size {
        return Some(Cow::Borrowed(raw));
    }
    let mut data = Vec::new();
    flate2::read::ZlibDecoder::new(raw)
        .take(size as u64 + 1)
        .read_to_end(&mut data)
        .ok()?;
    (data.len() == size).then_some(Cow::Owned(data))
}

fn woff2(bytes: &[u8]) -> Option<(Vec<u8>, TableRanges)> {
    if bytes.get(4..8)? == b"ttcf" {
        return None;
    }
    let mut input = bytes.get(48..)?;
    let mut offset = 0usize;
    let mut tables = BTreeMap::new();
    let count = be16(bytes, 12).min(256);
    if count != be16(bytes, 12) {
        return None;
    }
    for _ in 0..count {
        let (&flags, rest) = input.split_first()?;
        input = rest;
        let index = flags & 63;
        let tag = match index {
            0 => Some(*b"cmap"),
            4 => Some(*b"maxp"),
            5 => Some(*b"name"),
            63 => {
                let tag = input.get(..4)?.try_into().ok()?;
                input = &input[4..];
                Some(tag)
            }
            _ => None,
        };
        let original = base128(&mut input)?;
        // glyf/loca use version 3 for the identity transform, other tables use 0.
        let transformed =
            if matches!(index, 10 | 11) || matches!(tag.as_ref(), Some(b"glyf" | b"loca")) {
                flags >> 6 != 3
            } else {
                flags >> 6 != 0
            };
        let size = if transformed {
            base128(&mut input)?
        } else {
            original
        };
        let end = offset.checked_add(size)?;
        if end > TABLE_LIMIT {
            return None;
        }
        if let Some(tag) = tag.filter(|tag| !transformed && TAGS.contains(tag)) {
            tables.insert(tag, offset..end);
        }
        offset = end;
    }
    let limit = tables.values().map(|range| range.end).max()?;
    let packed = input.get(..be32(bytes, 20) as usize)?;
    let mut data = Vec::new();
    brotli_decompressor::Decompressor::new(packed, 8192)
        .take(limit as u64)
        .read_to_end(&mut data)
        .ok()?;
    (data.len() == limit).then_some((data, tables))
}

fn base128(input: &mut &[u8]) -> Option<usize> {
    let mut value = 0u32;
    for index in 0..5 {
        let (&byte, rest) = input.split_first()?;
        *input = rest;
        if (index == 0 && byte == 0x80) || value > u32::MAX >> 7 {
            return None;
        }
        value = (value << 7) | u32::from(byte & 127);
        if byte & 128 == 0 {
            return Some(value as usize);
        }
    }
    None
}
