use serde_json::{Value, json};

use super::{Intelligence, Status};
use crate::{AssetFormat, assets::AssetStore, palette};

pub(super) fn inspect(
    report: &mut Intelligence,
    file: &str,
    name: &str,
    extension: &str,
    bytes: &[u8],
) {
    let result = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(("PNG chunks", png(report, file, bytes)))
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some(("JPEG segments", jpeg(report, file, bytes)))
    } else if bytes.starts_with(b"RIFF") || bytes.starts_with(b"RF64") {
        Some(("RIFF chunks", riff(report, file, bytes)))
    } else if bytes.starts_with(b"\x76\x2f\x31\x01") {
        Some(("OpenEXR headers", exr(report, file, bytes)))
    } else if matches!(
        bytes.get(..4),
        Some(b"II*\0" | b"MM\0*" | b"II+\0" | b"MM\0+")
    ) {
        Some(("TIFF directories", tiff::inspect(report, file, bytes)))
    } else if bytes.get(36..40) == Some(b"acsp") && bytes.len() >= 128 {
        report.fact(file, "ICC", "Profile class", json!(code(&bytes[12..16])));
        report.fact(file, "ICC", "Color space", json!(code(&bytes[16..20])));
        report.fact(file, "ICC", "Connection space", json!(code(&bytes[20..24])));
        report.block(file, "ICC header", 0, 128);
        Some(("ICC header", Status::Complete))
    } else if bytes
        .get(4..8)
        .is_some_and(|header| matches!(header, b"ftyp" | b"moov" | b"mdat"))
    {
        let profile = match bytes.get(8..12) {
            Some(b"avif") => Some((AssetFormat::Avif, "AVIF")),
            Some(b"heic" | b"heix" | b"mif1") => Some((AssetFormat::Heic, "HEIC")),
            _ => None,
        };
        if let Some((format, group)) = profile
            && let Some(picture) =
                crate::project::metadata_cleaner::heif::picture_info(bytes, format)
        {
            report.fact(
                file,
                group,
                "Primary picture dimensions",
                json!([picture.width, picture.height]),
            );
            let depth_label = if format == AssetFormat::Heic {
                "Configured bit depth"
            } else {
                "Coded bit depth"
            };
            report.fact(file, group, depth_label, json!(picture.coded_bit_depth));
            if picture.content_light {
                report.fact(
                    file,
                    group,
                    "Content light level property",
                    json!("Present"),
                );
            }
            if picture.mastering_display {
                report.fact(file, group, "Mastering display property", json!("Present"));
            }
            if let Some((rows, columns, tiles)) = picture.grid {
                report.fact(file, group, "Grid rows", json!(rows));
                report.fact(file, group, "Grid columns", json!(columns));
                report.fact(file, group, "Distinct coded tiles", json!(tiles));
            }
            if let Some((color, full_range)) = picture.declared_color {
                let range_label = match (picture.grid.is_some(), format) {
                    (true, AssetFormat::Avif) => "Grid color range",
                    (true, _) => "Declared grid color range",
                    (false, _) => "Declared picture color range",
                };
                report.fact(file, group, "Declared picture color", json!(color));
                report.fact(
                    file,
                    group,
                    range_label,
                    json!(if full_range { "Full" } else { "Limited" }),
                );
            }
        }
        Some((
            "ISO BMFF boxes",
            bmff(report, file, bytes, 0, bytes.len(), 0),
        ))
    } else if bytes.starts_with(b"MZ") {
        Some(("PE sections", pe(report, file, bytes)))
    } else if bytes.starts_with(b"OTTO")
        || bytes.starts_with(b"\0\x01\0\0")
        || bytes.starts_with(b"wOFF")
        || bytes.starts_with(b"wOF2")
        || bytes.starts_with(b"ttcf")
    {
        Some(("OpenType", font(report, file, bytes)))
    } else if matches!(extension, "csv" | "tsv" | "json" | "svg") {
        Some((
            "Structured text",
            structured_text(report, file, extension, bytes),
        ))
    } else {
        None
    };
    if let Some((analyzer, status)) = result {
        report.coverage(file, analyzer, status);
        if status == Status::Malformed {
            report.diagnostic(
                file,
                analyzer,
                status,
                "A declared block extends past the available data or has an invalid header.",
            );
        } else if status == Status::Limit {
            report.diagnostic(
                file,
                analyzer,
                status,
                "The structure map reached its depth or entry limit.",
            );
        }
    }
    if file == "root" {
        image_metrics(report, name, bytes);
    }
}

pub(super) fn le<const N: usize>(bytes: &[u8], offset: usize) -> Option<[u8; N]> {
    bytes.get(offset..offset.checked_add(N)?)?.try_into().ok()
}

fn code(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes)
        .chars()
        .map(|ch| if ch.is_control() { '�' } else { ch })
        .collect()
}

fn png(report: &mut Intelligence, file: &str, bytes: &[u8]) -> Status {
    let mut offset = 8;
    while let (Some(size), Some(kind)) = (le::<4>(bytes, offset), le::<4>(bytes, offset + 4)) {
        let size = u32::from_be_bytes(size) as usize;
        let Some(end) = offset
            .checked_add(12 + size)
            .filter(|end| *end <= bytes.len())
        else {
            return Status::Malformed;
        };
        if !report.block(file, &code(&kind), offset, end - offset) {
            return Status::Limit;
        }
        if &kind == b"acTL" && size == 8 {
            let frames = u32::from_be_bytes(le(bytes, offset + 8).expect("checked chunk"));
            let plays = u32::from_be_bytes(le(bytes, offset + 12).expect("checked chunk"));
            report.fact(file, "PNG", "Animation frames", json!(frames));
            report.fact(file, "PNG", "Animation plays", json!(plays));
        }
        if &kind == b"IEND" {
            if end < bytes.len() && !report.block(file, "Trailing bytes", end, bytes.len() - end) {
                return Status::Limit;
            }
            return Status::Complete;
        }
        offset = end;
    }
    Status::Malformed
}

fn jpeg(report: &mut Intelligence, file: &str, bytes: &[u8]) -> Status {
    use crate::project::privacy::jpeg;

    let mut limited = !report.block(file, "SOI", 0, 2);
    let mut image_scan = None;
    let mut gain_declaration = false;
    let end = jpeg::scan(bytes, |marker| {
        if let Some(start) = image_scan.take() {
            limited |= !report.block(file, "Image scan", start, marker.span.start - start);
        }
        let data = marker.payload;
        if marker.code == 0xe1 {
            gain_declaration |= jpeg::declares_gain_map(data);
        }
        let kind = match marker.code {
            0xe0 if data.starts_with(b"JFIF\0") => "APP0 JFIF".into(),
            0xe1 if data.starts_with(b"Exif\0\0") => "APP1 EXIF".into(),
            0xe1 if data.starts_with(b"http://ns.adobe.com/xap/") => "APP1 XMP".into(),
            0xe2 if data.starts_with(b"ICC_PROFILE\0") => "APP2 ICC".into(),
            0xe2 if data.starts_with(b"MPF\0") => "APP2 MPF".into(),
            0xe2 if data.starts_with(b"urn:iso:std:iso:ts:21496:-1\0") => "APP2 ISO 21496-1".into(),
            0xda => "SOS".into(),
            0xdb => "DQT".into(),
            0xc4 => "DHT".into(),
            code => format!("Marker FF{code:02X}"),
        };
        limited |= !report.block(file, &kind, marker.span.start, marker.span.len());
        if marker.code == 0xda {
            image_scan = Some(marker.span.end);
        }
        (!limited).then_some(())
    });
    if limited {
        return Status::Limit;
    }
    let Some(end) = end else {
        return Status::Malformed;
    };
    if let Some(start) = image_scan {
        limited |= !report.block(file, "Image scan", start, end - 2 - start);
    }
    limited |= !report.block(file, "EOI", end - 2, 2);
    let status = if end == bytes.len() && gain_declaration {
        report.fact(
            file,
            "JPEG",
            "HDR gain-map declaration without an auxiliary image",
            json!(true),
        );
        Status::Partial
    } else if end == bytes.len() {
        Status::Complete
    } else if let Some(gain) = jpeg::gain_map(bytes) {
        limited |= !report.block(
            file,
            "HDR gain-map JPEG",
            gain.auxiliary.start,
            gain.auxiliary.len(),
        );
        report.fact(file, "JPEG", "HDR gain map", json!(true));
        report.fact(
            file,
            "JPEG",
            "Gain-map JPEG bytes",
            json!(gain.auxiliary.len()),
        );
        report.fact(file, "JPEG", "ISO 21496-1 gain map", json!(gain.iso));
        report.fact(file, "JPEG", "XMP gain map", json!(gain.xmp));
        Status::Complete
    } else {
        limited |= !report.block(
            file,
            "Unverified JPEG trailing data",
            end,
            bytes.len() - end,
        );
        Status::Partial
    };
    if limited { Status::Limit } else { status }
}

fn riff(report: &mut Intelligence, file: &str, bytes: &[u8]) -> Status {
    let Some(kind) = bytes.get(8..12) else {
        return Status::Malformed;
    };
    report.fact(file, "RIFF", "Container type", json!(code(kind)));
    let mut offset = 12;
    while offset < bytes.len() {
        let (Some(kind), Some(size)) = (le::<4>(bytes, offset), le::<4>(bytes, offset + 4)) else {
            return Status::Malformed;
        };
        let size = u32::from_le_bytes(size);
        if size == u32::MAX && bytes.starts_with(b"RF64") {
            return Status::Partial;
        }
        let size = size as usize;
        let end = offset + 8 + size;
        if end > bytes.len() {
            return Status::Malformed;
        }
        if !report.block(file, &code(&kind), offset, end - offset) {
            return Status::Limit;
        }
        offset = end + size % 2;
    }
    Status::Complete
}

fn bmff(
    report: &mut Intelligence,
    file: &str,
    bytes: &[u8],
    mut offset: usize,
    end: usize,
    depth: usize,
) -> Status {
    while offset < end {
        let (Some(size), Some(kind)) = (le::<4>(bytes, offset), le::<4>(bytes, offset + 4)) else {
            return Status::Malformed;
        };
        let (size, header) = match u32::from_be_bytes(size) {
            0 => ((end - offset) as u64, 8),
            1 => {
                let Some(size) = le::<8>(bytes, offset + 8) else {
                    return Status::Malformed;
                };
                (u64::from_be_bytes(size), 16)
            }
            size => (u64::from(size), 8),
        };
        let Ok(size) = usize::try_from(size) else {
            return Status::Malformed;
        };
        if size < header || size > end - offset {
            return Status::Malformed;
        }
        if !report.block(file, &code(&kind), offset, size) {
            return Status::Limit;
        }
        if &kind == b"ftyp" && size >= header + 8 {
            report.fact(
                file,
                "ISO BMFF",
                "Major brand",
                json!(code(&bytes[offset + header..offset + header + 4])),
            );
        }
        if matches!(
            &kind,
            b"moov" | b"trak" | b"mdia" | b"minf" | b"stbl" | b"udta" | b"meta" | b"iprp" | b"ipco"
        ) {
            if depth >= 5 {
                return Status::Limit;
            }
            let start = offset + header + usize::from(&kind == b"meta") * 4;
            if start > offset + size {
                return Status::Malformed;
            }
            let status = bmff(report, file, bytes, start, offset + size, depth + 1);
            if status != Status::Complete {
                return status;
            }
        }
        offset += size;
    }
    Status::Complete
}

fn c_string<'a>(bytes: &'a [u8], offset: &mut usize) -> Option<&'a [u8]> {
    let data = bytes.get(*offset..)?;
    let end = data.iter().take(256).position(|byte| *byte == 0)?;
    *offset += end + 1;
    Some(&data[..end])
}

fn channels(bytes: &[u8]) -> Vec<Value> {
    let mut offset = 0;
    let mut values = Vec::new();
    while let Some(name) = c_string(bytes, &mut offset) {
        if name.is_empty() || values.len() >= 64 {
            break;
        }
        let (Some(sample), Some(x), Some(y)) = (
            le::<4>(bytes, offset),
            le::<4>(bytes, offset + 8),
            le::<4>(bytes, offset + 12),
        ) else {
            break;
        };
        let sample = match u32::from_le_bytes(sample) {
            0 => "UINT",
            1 => "HALF",
            2 => "FLOAT",
            _ => "Unknown",
        };
        values.push(json!({"name": code(name), "sampleType": sample, "sampling": [u32::from_le_bytes(x), u32::from_le_bytes(y)]}));
        offset += 16;
    }
    values
}

fn exr_value(kind: &[u8], value: &[u8]) -> Value {
    match (kind, value.len()) {
        (b"chlist", _) => json!(channels(value)),
        (b"box2i", 16) => json!(
            value
                .chunks_exact(4)
                .map(|item| i32::from_le_bytes(item.try_into().expect("four bytes")))
                .collect::<Vec<_>>()
        ),
        (b"int", 4) => json!(i32::from_le_bytes(value.try_into().expect("four bytes"))),
        (b"float", 4) => json!(f32::from_le_bytes(value.try_into().expect("four bytes"))),
        (b"double", 8) => json!(f64::from_le_bytes(value.try_into().expect("eight bytes"))),
        (b"string", len) if len <= 512 => json!(code(value)),
        _ => json!({"type": code(kind), "bytes": value.len()}),
    }
}

fn exr(report: &mut Intelligence, file: &str, bytes: &[u8]) -> Status {
    let Some(version) = le::<4>(bytes, 4).map(u32::from_le_bytes) else {
        return Status::Malformed;
    };
    let multipart = version & 0x1000 != 0;
    report.fact(file, "OpenEXR", "Version", json!(version & 0xff));
    report.fact(file, "OpenEXR", "Multipart", json!(multipart));
    report.fact(
        file,
        "OpenEXR",
        "Deep or non-image",
        json!(version & 0x0800 != 0),
    );
    let mut offset = 8;
    for part in 1..=32 {
        loop {
            let start = offset;
            let Some(name) = c_string(bytes, &mut offset) else {
                return Status::Malformed;
            };
            if name.is_empty() {
                if !multipart || bytes.get(offset) == Some(&0) {
                    report.fact(file, "OpenEXR", "Parts", json!(part));
                    return Status::Complete;
                }
                break;
            }
            let Some(kind) = c_string(bytes, &mut offset) else {
                return Status::Malformed;
            };
            let Some(size) = le::<4>(bytes, offset).map(u32::from_le_bytes) else {
                return Status::Malformed;
            };
            let size = size as usize;
            offset += 4;
            let Some(value) = bytes.get(offset..offset + size) else {
                return Status::Malformed;
            };
            offset += size;
            let name = format!("Part {part} · {}", code(name));
            if !report.block(file, &name, start, offset - start) {
                return Status::Limit;
            }
            report.fact(file, "OpenEXR", &name, exr_value(kind, value));
        }
    }
    Status::Limit
}

fn pe(report: &mut Intelligence, file: &str, bytes: &[u8]) -> Status {
    let Some(offset) = le::<4>(bytes, 0x3c).map(u32::from_le_bytes) else {
        return Status::Malformed;
    };
    let offset = offset as usize;
    if bytes.get(offset..offset + 4) != Some(b"PE\0\0") {
        return Status::Malformed;
    }
    let (Some(count), Some(optional)) = (le::<2>(bytes, offset + 6), le::<2>(bytes, offset + 20))
    else {
        return Status::Malformed;
    };
    let count = usize::from(u16::from_le_bytes(count));
    let table = offset + 24 + usize::from(u16::from_le_bytes(optional));
    for index in 0..count.min(64) {
        let offset = table + index * 40;
        let (Some(name), Some(size), Some(position)) = (
            le::<8>(bytes, offset),
            le::<4>(bytes, offset + 16),
            le::<4>(bytes, offset + 20),
        ) else {
            return Status::Malformed;
        };
        let name = code(
            &name[..name
                .iter()
                .position(|&byte| byte == 0)
                .unwrap_or(name.len())],
        );
        let size = u32::from_le_bytes(size) as usize;
        let position = u32::from_le_bytes(position) as usize;
        if size != 0 && bytes.get(position..position + size).is_none() {
            return Status::Malformed;
        }
        if !report.block(file, &name, position, size) {
            return Status::Limit;
        }
    }
    if count > 64 {
        Status::Limit
    } else {
        Status::Complete
    }
}

fn font(report: &mut Intelligence, file: &str, bytes: &[u8]) -> Status {
    let format = if bytes.starts_with(b"wOFF") {
        Some((44, 20, 12, 8))
    } else if bytes.starts_with(b"wOF2") {
        None
    } else if bytes.starts_with(b"ttcf") {
        report.fact(
            file,
            "OpenType",
            "Faces",
            json!(ttf_parser::fonts_in_collection(bytes)),
        );
        None
    } else {
        Some((12, 16, 4, 12))
    };
    let Some((table, stride, count_offset, length_offset)) = format else {
        return Status::Partial;
    };
    let Some(count) = le::<2>(bytes, count_offset).map(u16::from_be_bytes) else {
        return Status::Malformed;
    };
    let count = usize::from(count);
    report.fact(file, "OpenType", "Table count", json!(count));
    for index in 0..count.min(96) {
        let entry = table + index * stride;
        let (Some(tag), Some(offset), Some(size)) = (
            le::<4>(bytes, entry),
            le::<4>(bytes, entry + if stride == 20 { 4 } else { 8 }),
            le::<4>(bytes, entry + length_offset),
        ) else {
            return Status::Malformed;
        };
        let offset = u32::from_be_bytes(offset) as usize;
        let size = u32::from_be_bytes(size) as usize;
        if bytes.get(offset..offset + size).is_none() {
            return Status::Malformed;
        }
        if !report.block(file, &code(&tag), offset, size) {
            return Status::Limit;
        }
    }
    if count > 96 {
        Status::Limit
    } else {
        Status::Complete
    }
}

fn structured_text(report: &mut Intelligence, file: &str, extension: &str, bytes: &[u8]) -> Status {
    if bytes.len() > 2 * 1024 * 1024 {
        return Status::Limit;
    }
    if extension == "json" {
        let Ok(document) = serde_json::from_slice::<Value>(
            bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes),
        ) else {
            return Status::Malformed;
        };
        let mut counts = [0; 4];
        let mut stack = vec![(&document, 1)];
        let mut depth = 0;
        while let Some((value, level)) = stack.pop() {
            depth = depth.max(level);
            match value {
                Value::Object(fields) => {
                    counts[0] += 1;
                    stack.extend(fields.values().map(|value| (value, level + 1)));
                }
                Value::Array(items) => {
                    counts[1] += 1;
                    stack.extend(items.iter().map(|value| (value, level + 1)));
                }
                Value::Null => counts[2] += 1,
                _ => counts[3] += 1,
            }
        }
        for (name, count) in ["Objects", "Arrays", "Null values", "Scalars"]
            .into_iter()
            .zip(counts)
        {
            report.metric(file, "JSON", name, json!(count));
        }
        report.metric(file, "JSON", "Maximum nesting", json!(depth));
        return Status::Complete;
    }
    let Some((text, _)) = super::super::details::text_data(bytes) else {
        return Status::Malformed;
    };
    if extension == "svg" {
        use quick_xml::{Reader, events::Event};
        let mut reader = Reader::from_str(&text);
        let mut counts = std::collections::BTreeMap::new();
        loop {
            match reader.read_event() {
                Ok(Event::Start(element) | Event::Empty(element)) => {
                    let name = element.local_name().as_ref().to_owned();
                    if counts.len() < 128 || counts.contains_key(&name) {
                        *counts.entry(name).or_insert(0) += 1;
                    }
                }
                Ok(Event::Eof) => break,
                Err(_) => return Status::Malformed,
                _ => {}
            }
        }
        report.metric(file, "SVG", "Element counts", json!(counts));
        return Status::Complete;
    }
    report.metric(
        file,
        "Delimited text",
        "Physical lines",
        json!(text.lines().count()),
    );
    report.metric(
        file,
        "Delimited text",
        "Blank physical lines",
        json!(text.lines().filter(|line| line.trim().is_empty()).count()),
    );
    Status::Complete
}

fn image_metrics(report: &mut Intelligence, name: &str, bytes: &[u8]) {
    let Ok(format) = AssetFormat::from_path(std::path::Path::new(name)) else {
        return;
    };
    if bytes.len() <= 8 * 1024 * 1024
        && matches!(
            format,
            AssetFormat::Png | AssetFormat::Jpeg | AssetFormat::Webp
        )
        && let Ok((image, profile)) =
            AssetStore::analysis_image_bytes(bytes.to_vec(), format, &mut || Ok(()))
        && let Ok(colors) = palette::image_palette(
            image,
            &profile,
            4,
            &mut palette::Histogram::default(),
            &mut || Ok(()),
        )
    {
        report.metric("root", "Palette", "Dominant colors", json!(colors));
    }
}
mod tiff;
