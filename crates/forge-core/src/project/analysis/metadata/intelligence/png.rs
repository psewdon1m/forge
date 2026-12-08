mod apng;

use std::{ops::Range, time::Instant};

use flate2::{Crc, Decompress, FlushDecompress, Status as ZlibStatus};
use serde_json::json;

use super::{Intelligence, MAX_MEMBER, Status, containers::Members, structures::le};
use crate::project::privacy::jpeg;

pub(super) const SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const STRUCTURE: &str = "PNG chunks";
const METADATA: &str = "PNG XMP, ICC and EXIF thumbnails";
const XMP_KEYWORD: &[u8] = b"XML:com.adobe.xmp\0";

pub(super) fn inspect<'a>(
    report: &mut Intelligence,
    file: &str,
    bytes: &[u8],
    remaining: usize,
    deadline: Instant,
) -> (Members<'a>, bool) {
    let mut inventory = Inventory {
        report,
        file,
        members: Members::extracted(METADATA),
        remaining,
        deadline,
        xmp_packets: 0,
        seen_profile: false,
        seen_exif: false,
    };
    let mut animation = apng::Scan::default();
    let status = inventory.scan(bytes, &mut animation);
    inventory.report.coverage(file, STRUCTURE, status);
    match status {
        Status::Malformed => inventory.report.diagnostic(
            file,
            STRUCTURE,
            status,
            "The PNG chunk sequence has an invalid header, checksum, boundary or ending.",
        ),
        Status::Limit => inventory.report.diagnostic(
            file,
            STRUCTURE,
            status,
            "The PNG chunk map reached the structure or time budget.",
        ),
        _ => {}
    }
    let renderable = matches!(status, Status::Complete | Status::Partial);
    if matches!(
        status,
        Status::Malformed | Status::Limit | Status::Unsupported
    ) && inventory.members.status == Status::Complete
    {
        inventory.members.status = status;
    }
    animation.report(&mut inventory, bytes, status);
    (inventory.members, renderable)
}

struct Chunk<'a> {
    kind: &'a [u8; 4],
    payload: &'a [u8],
    offset: usize,
    end: usize,
    checksum_ok: bool,
}

impl<'a> Chunk<'a> {
    fn read(bytes: &'a [u8], offset: usize) -> Option<Self> {
        let size = u32::from_be_bytes(le(bytes, offset)?);
        if size > i32::MAX as u32 {
            return None;
        }
        let end = offset.checked_add(12 + size as usize)?;
        let chunk = bytes.get(offset..end)?;
        let kind = chunk[4..8].try_into().ok()?;
        let mut crc = Crc::new();
        crc.update(&chunk[4..chunk.len() - 4]);
        Some(Self {
            kind,
            payload: &chunk[8..chunk.len() - 4],
            offset,
            end,
            checksum_ok: crc.sum() == u32::from_be_bytes(le(bytes, end - 4)?),
        })
    }
}

struct Inventory<'a, 'b> {
    report: &'a mut Intelligence,
    file: &'a str,
    members: Members<'b>,
    remaining: usize,
    deadline: Instant,
    xmp_packets: usize,
    seen_profile: bool,
    seen_exif: bool,
}

impl Inventory<'_, '_> {
    fn scan(&mut self, bytes: &[u8], animation: &mut apng::Scan) -> Status {
        let mut offset = SIGNATURE.len();
        let mut seen_idat = false;
        let mut after_idat = false;
        let mut seen_plte = false;
        let mut unknown = false;
        let mut unknown_critical = false;
        loop {
            if Instant::now() >= self.deadline {
                return Status::Limit;
            }
            let Some(chunk) = Chunk::read(bytes, offset) else {
                return Status::Malformed;
            };
            animation.identify(chunk.kind);
            if !chunk.kind.iter().all(u8::is_ascii_alphabetic) {
                return Status::Malformed;
            }
            let kind = std::str::from_utf8(chunk.kind).expect("ASCII PNG chunk type");
            let known = known_kind(chunk.kind);
            let xmp = matches!(chunk.kind, b"iTXt" | b"zTXt" | b"tEXt")
                && chunk.payload.starts_with(XMP_KEYWORD);
            let label = if xmp {
                format!("{kind} XMP packet")
            } else if !known {
                let class = if chunk.kind[0].is_ascii_uppercase() {
                    "critical"
                } else {
                    "ancillary"
                };
                format!("Unknown PNG {class} chunk {kind}")
            } else {
                match chunk.kind {
                    b"iCCP" => "iCCP ICC profile",
                    b"eXIf" => "eXIf EXIF profile",
                    _ => kind,
                }
                .into()
            };
            if !self
                .report
                .block(self.file, &label, offset, chunk.end - offset)
            {
                return Status::Limit;
            }
            if !chunk.checksum_ok {
                self.report.diagnostic(
                    self.file,
                    STRUCTURE,
                    Status::Malformed,
                    &format!("{kind} at byte {offset} failed its CRC check."),
                );
                return Status::Malformed;
            }
            if (offset == SIGNATURE.len()) != (chunk.kind == b"IHDR") {
                return Status::Malformed;
            }
            animation.record(&chunk, seen_idat);
            match chunk.kind {
                b"IHDR"
                    if chunk.payload.len() != 13
                        || chunk.payload[..4] == [0; 4]
                        || chunk.payload[4..8] == [0; 4] =>
                {
                    return Status::Malformed;
                }
                b"PLTE" if seen_idat || seen_plte => return Status::Malformed,
                b"PLTE" => seen_plte = true,
                b"IDAT" if after_idat => return Status::Malformed,
                b"IDAT" => seen_idat = true,
                b"IEND" => {
                    if !seen_idat || !chunk.payload.is_empty() {
                        return Status::Malformed;
                    }
                    if chunk.end < bytes.len() {
                        if !self.report.block(
                            self.file,
                            "Trailing bytes",
                            chunk.end,
                            bytes.len() - chunk.end,
                        ) {
                            return Status::Limit;
                        }
                        self.report.diagnostic(
                            self.file,
                            STRUCTURE,
                            Status::Unsupported,
                            "Bytes after IEND are outside the PNG datastream.",
                        );
                        unknown = true;
                    }
                    return if unknown_critical {
                        Status::Unsupported
                    } else if unknown {
                        Status::Partial
                    } else {
                        Status::Complete
                    };
                }
                b"acTL" if chunk.payload.len() == 8 => {
                    let frames = u32::from_be_bytes(le(chunk.payload, 0).expect("eight-byte acTL"));
                    let plays = u32::from_be_bytes(le(chunk.payload, 4).expect("eight-byte acTL"));
                    self.report
                        .fact(self.file, "PNG", "Animation frames", json!(frames));
                    self.report
                        .fact(self.file, "PNG", "Animation plays", json!(plays));
                }
                b"iCCP" => self.profile(&chunk, seen_plte || seen_idat),
                b"eXIf" => self.thumbnail(&chunk),
                _ if xmp => self.xmp(&chunk),
                _ if !known => {
                    unknown = true;
                    unknown_critical |= chunk.kind[0].is_ascii_uppercase();
                    self.report.diagnostic(
                        self.file,
                        STRUCTURE,
                        Status::Unsupported,
                        &format!("{label} at byte {offset} has an unknown payload format."),
                    );
                }
                _ => {}
            }
            after_idat |= seen_idat && chunk.kind != b"IDAT";
            offset = chunk.end;
        }
    }

    fn limit(&self) -> usize {
        self.remaining.min(MAX_MEMBER)
    }

    fn resource(&mut self, name: &str, source: &str, bytes: Result<Vec<u8>, Status>) {
        match &bytes {
            Ok(data) => self.remaining -= data.len(),
            Err(status) => {
                self.members.status = Status::Partial;
                let reason = match status {
                    Status::Limit => "The metadata or thumbnail exceeded the extraction budget.",
                    Status::Unsupported => "This metadata or thumbnail encoding is unsupported.",
                    _ => "The metadata or thumbnail field has invalid bytes or bounds.",
                };
                self.report.diagnostic(self.file, source, *status, reason);
            }
        }
        self.members.add_extracted(name, bytes);
    }

    fn xmp(&mut self, chunk: &Chunk<'_>) {
        self.xmp_packets += 1;
        let name = if self.xmp_packets == 1 {
            "metadata.xmp".into()
        } else {
            format!("metadata-{}.xmp", self.xmp_packets)
        };
        let bytes = xmp_payload(
            chunk.kind,
            &chunk.payload[XMP_KEYWORD.len()..],
            self.limit(),
            self.deadline,
        );
        self.resource(&name, "PNG XMP packet", bytes);
    }

    fn profile(&mut self, chunk: &Chunk<'_>, late: bool) {
        let name = if self.seen_profile {
            "duplicate-profile.icc"
        } else {
            "profile.icc"
        };
        let bytes = if self.seen_profile || late {
            Err(Status::Malformed)
        } else {
            icc_profile(chunk.payload, self.limit(), self.deadline)
        };
        self.seen_profile = true;
        self.resource(name, "PNG ICC profile", bytes);
    }

    fn thumbnail(&mut self, chunk: &Chunk<'_>) {
        let name = if self.seen_exif {
            "duplicate-thumbnail.jpg"
        } else {
            "thumbnail.jpg"
        };
        let result = if self.seen_exif {
            Err(Status::Malformed)
        } else {
            jpeg_thumbnail(chunk.payload, self.limit())
        };
        self.seen_exif = true;
        let result = match result {
            Ok(Some(range))
                if self.report.block(
                    self.file,
                    "EXIF JPEG thumbnail",
                    chunk.offset + 8 + range.start,
                    range.len(),
                ) =>
            {
                Ok(chunk.payload[range].to_vec())
            }
            Ok(Some(_)) => Err(Status::Limit),
            Ok(None) => return,
            Err(error) => Err(error),
        };
        self.resource(name, "PNG EXIF thumbnail", result);
    }
}

fn known_kind(kind: &[u8; 4]) -> bool {
    matches!(
        kind,
        b"IHDR"
            | b"PLTE"
            | b"IDAT"
            | b"IEND"
            | b"bKGD"
            | b"cHRM"
            | b"cICP"
            | b"cLLI"
            | b"eXIf"
            | b"gAMA"
            | b"hIST"
            | b"iCCP"
            | b"iTXt"
            | b"mDCV"
            | b"pHYs"
            | b"sBIT"
            | b"sPLT"
            | b"sRGB"
            | b"tEXt"
            | b"tIME"
            | b"tRNS"
            | b"zTXt"
            | b"acTL"
            | b"fcTL"
            | b"fdAT"
            | b"caBX"
    )
}

fn split_null(bytes: &[u8]) -> Result<(&[u8], &[u8]), Status> {
    let at = bytes
        .iter()
        .position(|&byte| byte == 0)
        .ok_or(Status::Malformed)?;
    Ok((&bytes[..at], &bytes[at + 1..]))
}

fn xmp_payload(
    kind: &[u8; 4],
    bytes: &[u8],
    limit: usize,
    deadline: Instant,
) -> Result<Vec<u8>, Status> {
    let data = match kind {
        b"iTXt" => {
            let [flag, method, header @ ..] = bytes else {
                return Err(Status::Malformed);
            };
            let (language, header) = split_null(header)?;
            let (translation, text) = split_null(header)?;
            if !language.is_ascii() || std::str::from_utf8(translation).is_err() {
                return Err(Status::Malformed);
            }
            match (flag, method) {
                (0, _) => copy_text(text, limit)?,
                (1, 0) => inflate(text, limit, deadline)?,
                _ => return Err(Status::Unsupported),
            }
        }
        b"zTXt" => inflate(zlib_payload(bytes)?, limit, deadline)?,
        _ => copy_text(bytes, limit)?,
    };
    if data.is_empty() || data.contains(&0) || std::str::from_utf8(&data).is_err() {
        return Err(Status::Malformed);
    }
    Ok(data)
}

fn copy_text(bytes: &[u8], limit: usize) -> Result<Vec<u8>, Status> {
    if bytes.len() > limit {
        return Err(Status::Limit);
    }
    Ok(bytes.to_vec())
}

fn icc_profile(bytes: &[u8], limit: usize, deadline: Instant) -> Result<Vec<u8>, Status> {
    let (name, _) = split_null(&bytes[..bytes.len().min(80)])?;
    if name.is_empty() {
        return Err(Status::Malformed);
    }
    let compressed = bytes.get(name.len() + 1..).ok_or(Status::Malformed)?;
    let profile = inflate(zlib_payload(compressed)?, limit, deadline)?;
    if profile.get(36..40) != Some(b"acsp") || big_word(&profile, 0) != Some(profile.len()) {
        return Err(Status::Malformed);
    }
    let tag_count = big_word(&profile, 128).ok_or(Status::Malformed)?;
    let table_end = tag_count
        .checked_mul(12)
        .and_then(|size| size.checked_add(132))
        .ok_or(Status::Malformed)?;
    let tags = profile.get(132..table_end).ok_or(Status::Malformed)?;
    for entry in tags.chunks_exact(12) {
        let start = big_word(entry, 4).ok_or(Status::Malformed)?;
        let size = big_word(entry, 8).ok_or(Status::Malformed)?;
        if start < table_end
            || start
                .checked_add(size)
                .is_none_or(|end| end > profile.len())
        {
            return Err(Status::Malformed);
        }
    }
    Ok(profile)
}

fn zlib_payload(bytes: &[u8]) -> Result<&[u8], Status> {
    match bytes.split_first() {
        Some((0, data)) => Ok(data),
        Some(_) => Err(Status::Unsupported),
        None => Err(Status::Malformed),
    }
}

fn big_word(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_be_bytes(le(bytes, at)?) as usize)
}

fn inflate(bytes: &[u8], limit: usize, deadline: Instant) -> Result<Vec<u8>, Status> {
    let mut decoder = Decompress::new(true);
    let mut data = Vec::new();
    let mut buffer = [0; 8192];
    loop {
        if Instant::now() >= deadline {
            return Err(Status::Limit);
        }
        let (start, written) = (decoder.total_in(), decoder.total_out());
        let status = decoder
            .decompress(&bytes[start as usize..], &mut buffer, FlushDecompress::None)
            .map_err(|_| Status::Malformed)?;
        let count = (decoder.total_out() - written) as usize;
        if count > limit - data.len() {
            return Err(Status::Limit);
        }
        data.extend_from_slice(&buffer[..count]);
        if status == ZlibStatus::StreamEnd {
            return if decoder.total_in() as usize == bytes.len() {
                Ok(data)
            } else {
                Err(Status::Malformed)
            };
        }
        if count == 0 && decoder.total_in() == start {
            return Err(Status::Malformed);
        }
    }
}

fn jpeg_thumbnail(tiff: &[u8], limit: usize) -> Result<Option<Range<usize>>, Status> {
    Ok(exif_thumbnail(tiff, limit)?.map(|item| item.range))
}

pub(in crate::project::analysis::metadata) struct ExifThumbnail {
    pub range: Range<usize>,
    pub needs_alignment: bool,
}

impl ExifThumbnail {
    pub(in crate::project::analysis::metadata) fn at(mut self, origin: usize) -> Self {
        self.range = self.range.start + origin..self.range.end + origin;
        self
    }
}

pub(in crate::project::analysis::metadata) fn exif_thumbnail(
    tiff: &[u8],
    limit: usize,
) -> Result<Option<ExifThumbnail>, Status> {
    use exif::{In, Tag, Value};
    if tiff.len() > MAX_MEMBER {
        return Err(Status::Limit);
    }
    if !matches!(tiff.get(..4), Some(b"II*\0" | b"MM\0*")) {
        return Err(Status::Malformed);
    }
    let exif = exif::Reader::new()
        .read_raw(tiff.to_vec())
        .map_err(|_| Status::Malformed)?;
    if !exif.fields().any(|field| field.ifd_num == In::THUMBNAIL) {
        return Ok(None);
    }
    if let Some(field) = exif.get_field(Tag::Compression, In::THUMBNAIL)
        && field.value.get_uint(0) != Some(6)
    {
        return Err(Status::Unsupported);
    }
    let field = |tag| exif.get_field(tag, In::THUMBNAIL);
    let (start, size) = match (
        field(Tag::JPEGInterchangeFormat),
        field(Tag::JPEGInterchangeFormatLength),
    ) {
        (None, None) => return Err(Status::Unsupported),
        (Some(start), Some(size)) => match (&start.value, &size.value) {
            (Value::Long(start), Value::Long(size)) => match (start.as_slice(), size.as_slice()) {
                ([start], [size]) => (*start as usize, *size as usize),
                _ => return Err(Status::Malformed),
            },
            _ => return Err(Status::Malformed),
        },
        _ => return Err(Status::Malformed),
    };
    if size > limit {
        return Err(Status::Limit);
    }
    let end = start.checked_add(size).ok_or(Status::Malformed)?;
    let bytes = tiff.get(start..end).ok_or(Status::Malformed)?;
    if jpeg::scan(bytes, |_| Some(())) != Some(size) {
        return Err(Status::Malformed);
    }
    let needs_alignment = exif
        .get_field(Tag::Orientation, In::THUMBNAIL)
        .is_some_and(|field| field.value.get_uint(0) != Some(1));
    Ok(Some(ExifThumbnail {
        range: start..end,
        needs_alignment,
    }))
}

pub(in crate::project::analysis::metadata) fn exif_thumbnail_range(
    bytes: &[u8],
    limit: usize,
    appearance: bool,
) -> Result<Option<ExifThumbnail>, Status> {
    let mut offset = SIGNATURE.len();
    let mut exif = None;
    let mut animated = false;
    let mut color_interpretation = false;
    let mut gamma_or_primaries = false;
    let mut standard_rgb = false;
    for _ in 0..super::MAX_BLOCKS {
        let chunk = Chunk::read(bytes, offset).ok_or(Status::Malformed)?;
        if !chunk.checksum_ok || (offset == SIGNATURE.len()) != (chunk.kind == b"IHDR") {
            return Err(Status::Malformed);
        }
        offset = chunk.end;
        match chunk.kind {
            b"eXIf" => {
                if exif.replace(chunk).is_some() {
                    return Err(Status::Malformed);
                }
            }
            b"acTL" => animated = true,
            b"cICP" => color_interpretation = true,
            b"cHRM" | b"gAMA" => gamma_or_primaries = true,
            b"sRGB" => standard_rgb = true,
            b"IEND" if !chunk.payload.is_empty() => return Err(Status::Malformed),
            b"IEND" => {
                if appearance
                    && exif.is_some()
                    && (animated || color_interpretation || gamma_or_primaries && !standard_rgb)
                {
                    return Err(Status::Unsupported);
                }
                return exif.map_or(Ok(None), |chunk| {
                    exif_thumbnail(chunk.payload, limit)
                        .map(|item| item.map(|item| item.at(chunk.offset + 8)))
                });
            }
            _ => {}
        }
    }
    Err(Status::Limit)
}

pub(in crate::project::analysis::metadata) fn xmp_packet(
    bytes: &[u8],
    limit: usize,
    deadline: Instant,
) -> Result<Option<Vec<u8>>, Status> {
    let mut offset = SIGNATURE.len();
    let mut packet = None;
    for _ in 0..super::MAX_BLOCKS {
        if Instant::now() >= deadline {
            return Err(Status::Limit);
        }
        let chunk = Chunk::read(bytes, offset).ok_or(Status::Malformed)?;
        if !chunk.checksum_ok || (offset == SIGNATURE.len()) != (chunk.kind == b"IHDR") {
            return Err(Status::Malformed);
        }
        offset = chunk.end;
        if matches!(chunk.kind, b"tEXt" | b"zTXt" | b"iTXt")
            && let Some(text) = chunk.payload.strip_prefix(XMP_KEYWORD)
        {
            if packet.is_some() {
                return Err(Status::Partial);
            }
            packet = Some(xmp_payload(chunk.kind, text, limit, deadline)?);
        }
        if chunk.kind == b"IEND" {
            return if chunk.payload.is_empty() {
                Ok(packet)
            } else {
                Err(Status::Malformed)
            };
        }
    }
    Err(Status::Limit)
}
