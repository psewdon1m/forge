use super::{Cleaned, CleanerMode, Removed, Result, malformed, note};

fn orientation(bytes: &[u8]) -> Option<[u8; 26]> {
    let bytes = bytes.strip_prefix(b"Exif\0\0").unwrap_or(bytes);
    let little = match bytes.get(..4)? {
        b"II*\0" => true,
        b"MM\0*" => false,
        _ => return None,
    };
    let word = |bytes: &[u8]| {
        let bytes = bytes.try_into().ok()?;
        Some(if little {
            u16::from_le_bytes(bytes)
        } else {
            u16::from_be_bytes(bytes)
        })
    };
    let long = |bytes: &[u8]| {
        let bytes = bytes.try_into().ok()?;
        Some(if little {
            u32::from_le_bytes(bytes)
        } else {
            u32::from_be_bytes(bytes)
        })
    };
    let offset = long(bytes.get(4..8)?)? as usize;
    let entries = bytes.get(offset..)?;
    let count = usize::from(word(entries.get(..2)?)?);
    let directory = entries.get(2..2 + count * 12)?;
    for entry in directory.chunks_exact(12) {
        if word(&entry[..2]) != Some(0x112)
            || word(&entry[2..4]) != Some(3)
            || long(&entry[4..8]) != Some(1)
        {
            continue;
        }
        let value = word(&entry[8..10])?;
        if !(2..=8).contains(&value) {
            return None;
        }
        let mut minimal = *b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\0\0\0\0\0\0\0\0";
        minimal[18..20].copy_from_slice(&value.to_le_bytes());
        return Some(minimal);
    }
    None
}

pub(super) fn jpeg(bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    if !bytes.starts_with(b"\xff\xd8\xff") {
        return Err(malformed());
    }
    let mut out = Vec::with_capacity(bytes.len());
    out.extend_from_slice(&bytes[..2]);
    let mut removed = Removed::new();
    let mut offset = 2;
    let (mut image, mut scan) = (false, false);
    loop {
        let entropy = offset;
        if scan {
            loop {
                offset += bytes
                    .get(offset..)
                    .ok_or_else(malformed)?
                    .iter()
                    .position(|&byte| byte == 0xff)
                    .ok_or_else(malformed)?;
                let mut code = offset + 1;
                while bytes.get(code) == Some(&0xff) {
                    code += 1;
                }
                if !matches!(bytes.get(code), Some(0 | 0xd0..=0xd7)) {
                    break;
                }
                offset = code + 1;
            }
            out.extend_from_slice(&bytes[entropy..offset]);
        }
        let marker_start = offset;
        if bytes.get(offset) != Some(&0xff) {
            return Err(malformed());
        }
        while bytes.get(offset) == Some(&0xff) {
            offset += 1;
        }
        let marker = *bytes.get(offset).ok_or_else(malformed)?;
        offset += 1;
        if marker == 0xd9 && image {
            out.extend_from_slice(&bytes[marker_start..offset]);
            if offset < bytes.len() {
                note(&mut removed, "Data after JPEG end");
            }
            return Ok((out, removed));
        }
        if marker == 1 {
            out.extend_from_slice(&bytes[marker_start..offset]);
            continue;
        }
        if matches!(marker, 0 | 0xd0..=0xd9) {
            return Err(malformed());
        }
        let length = u16::from_be_bytes(
            bytes
                .get(offset..offset + 2)
                .ok_or_else(malformed)?
                .try_into()
                .unwrap(),
        ) as usize;
        if length < 2 {
            return Err(malformed());
        }
        let end = offset + length;
        let data = bytes.get(offset + 2..end).ok_or_else(malformed)?;
        match marker {
            0xe0 if !mode.full() && data.starts_with(b"JFIF\0") && data.len() >= 14 => {
                let neutral = b"\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00";
                if bytes[marker_start..end] != *neutral {
                    note(&mut removed, "JFIF density and thumbnail");
                }
                out.extend_from_slice(neutral);
            }
            0xee if !mode.full() && data.starts_with(b"Adobe") && data.len() >= 12 => {
                // The transform byte determines color interpretation for some CMYK/YCCK images.
                let normalized = [
                    0xff, 0xee, 0x00, 0x0e, b'A', b'd', b'o', b'b', b'e', 0, 100, 0, 0, 0, 0,
                    data[11],
                ];
                if bytes[marker_start..end] != normalized {
                    note(&mut removed, "Adobe APP14 flags");
                }
                out.extend_from_slice(&normalized);
            }
            0xe1 if data.starts_with(b"Exif\0\0") => {
                let minimal = (!mode.full()).then(|| orientation(data)).flatten();
                if let Some(minimal) = minimal {
                    out.extend_from_slice(b"\xff\xe1\0\x22Exif\0\0");
                    out.extend_from_slice(&minimal);
                }
                if minimal.is_none_or(|minimal| data[6..] != minimal) {
                    note(&mut removed, "EXIF / camera, GPS and thumbnail");
                }
            }
            0xe1 if data.starts_with(b"http://ns.adobe.com/") => note(&mut removed, "XMP"),
            0xe2 if !mode.full() && data.starts_with(b"ICC_PROFILE\0") => {
                out.extend_from_slice(&bytes[marker_start..end])
            }
            0xe2 if data.starts_with(b"ICC_PROFILE\0") => note(&mut removed, "ICC profile"),
            0xeb => note(&mut removed, "APP11 / JUMBF and Content Credentials"),
            0xed => note(&mut removed, "IPTC / Photoshop resources"),
            0xe0..=0xef => note(&mut removed, format!("APP{}", marker - 0xe0)),
            0xfe => note(&mut removed, "JPEG comment"),
            _ => out.extend_from_slice(&bytes[marker_start..end]),
        }
        if matches!(marker, 0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf)
            && data.len() >= 6
        {
            image = true;
        }
        scan = marker == 0xda || scan && marker == 0xdc;
        offset = end;
    }
}

pub(super) fn png(bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    let signature = b"\x89PNG\r\n\x1a\n";
    if !bytes.starts_with(signature) {
        return Err(malformed());
    }
    let mut out = signature.to_vec();
    let mut removed = Removed::new();
    let mut offset = 8;
    let mut data_seen = false;
    while let Some(header) = bytes.get(offset..offset + 8) {
        let count = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
        let kind = &header[4..];
        let end = offset
            .checked_add(12)
            .and_then(|base| base.checked_add(count))
            .ok_or_else(malformed)?;
        let chunk = bytes.get(offset..end).ok_or_else(malformed)?;
        let mut crc = flate2::Crc::new();
        crc.update(&chunk[4..chunk.len() - 4]);
        if crc.sum().to_be_bytes() != chunk[chunk.len() - 4..]
            || !kind.iter().all(u8::is_ascii_alphabetic)
            || (offset == 8 && (kind != b"IHDR" || count != 13))
        {
            return Err(malformed());
        }
        match kind {
            b"IHDR" | b"PLTE" | b"tRNS" | b"acTL" | b"fcTL" | b"fdAT" => {
                out.extend_from_slice(chunk)
            }
            b"iCCP" | b"cICP" | b"cHRM" | b"gAMA" | b"sRGB" | b"sBIT" if !mode.full() => {
                out.extend_from_slice(chunk)
            }
            b"pHYs" if !mode.full() && count == 9 && chunk[8..12] != chunk[12..16] => {
                out.extend_from_slice(chunk)
            }
            b"eXIf" if !mode.full() => {
                let data = &chunk[8..chunk.len() - 4];
                if let Some(minimal) = orientation(data) {
                    out.extend_from_slice(&(minimal.len() as u32).to_be_bytes());
                    out.extend_from_slice(b"eXIf");
                    out.extend_from_slice(&minimal);
                    let mut crc = flate2::Crc::new();
                    crc.update(b"eXIf");
                    crc.update(&minimal);
                    out.extend_from_slice(&crc.sum().to_be_bytes());
                    if data == minimal {
                        offset = end;
                        continue;
                    }
                }
                note(&mut removed, "EXIF");
            }
            b"IDAT" => {
                data_seen = true;
                out.extend_from_slice(chunk);
            }
            b"IEND" if data_seen && count == 0 => {
                out.extend_from_slice(chunk);
                if end < bytes.len() {
                    note(&mut removed, "Data after PNG end");
                }
                return Ok((out, removed));
            }
            _ if kind[0].is_ascii_uppercase() => return Err(malformed()),
            _ => {
                let family = match kind {
                    b"tEXt" | b"zTXt" | b"iTXt" => "PNG text",
                    b"eXIf" => "EXIF",
                    b"iCCP" => "ICC profile",
                    b"caBX" => "Content Credentials",
                    _ => std::str::from_utf8(kind).map_err(|_| malformed())?,
                };
                note(&mut removed, family);
            }
        }
        offset = end;
    }
    Err(malformed())
}

pub(super) fn webp(bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    if !bytes.starts_with(b"RIFF") || bytes.get(8..12) != Some(b"WEBP") {
        return Err(malformed());
    }
    let end = declared_riff_end(bytes)?;
    let mut out = bytes[..12].to_vec();
    let mut removed = Removed::new();
    webp_chunks(&bytes[12..end], &mut out, &mut removed, false, mode)?;
    if end < bytes.len() {
        note(&mut removed, "Data after WebP container");
    }
    finish_riff(&mut out)?;
    Ok((out, removed))
}

fn webp_chunks(
    bytes: &[u8],
    out: &mut Vec<u8>,
    removed: &mut Removed,
    frame: bool,
    mode: CleanerMode,
) -> Result<()> {
    let mut offset = 0;
    let mut image = false;
    let mut feature_offset = None;
    let mut kept_metadata = 0;
    while offset < bytes.len() {
        let (kind, content, end) = riff_chunk(bytes, offset)?;
        match kind {
            b"VP8 " | b"VP8L" | b"ALPH" => {
                image |= kind != b"ALPH";
                push_chunk(out, kind, content)?;
            }
            b"VP8X" if content.len() == 10 && !frame => {
                let mut features = content.to_vec();
                features[0] &= 0b0001_0010; // alpha and animation
                feature_offset = Some(out.len() + 8);
                push_chunk(out, kind, &features)?;
            }
            b"ICCP" if !frame && !mode.full() => {
                kept_metadata |= 0x20;
                push_chunk(out, kind, content)?;
            }
            b"EXIF" if !frame && !mode.full() => {
                if let Some(minimal) = orientation(content) {
                    kept_metadata |= 0x08;
                    push_chunk(out, kind, &minimal)?;
                    if content == minimal {
                        offset = end;
                        continue;
                    }
                }
                note(removed, "EXIF");
            }
            b"ANIM" if content.len() == 6 && !frame => push_chunk(out, kind, content)?,
            b"ANMF" if content.len() >= 16 && !frame => {
                let mut cleaned = content[..16].to_vec();
                webp_chunks(&content[16..], &mut cleaned, removed, true, mode)?;
                push_chunk(out, kind, &cleaned)?;
                image = true;
            }
            _ => note(
                removed,
                match kind {
                    b"EXIF" => "EXIF",
                    b"XMP " => "XMP",
                    b"ICCP" => "ICC profile",
                    _ => "Other WebP chunk",
                },
            ),
        }
        offset = end;
    }
    if !image {
        return Err(malformed());
    }
    if let Some(index) = feature_offset {
        out[index] |= kept_metadata;
    }
    Ok(())
}

pub(super) fn declared_riff_end(bytes: &[u8]) -> Result<usize> {
    let size =
        u32::from_le_bytes(bytes.get(4..8).ok_or_else(malformed)?.try_into().unwrap()) as usize + 8;
    if size < 12 || size > bytes.len() {
        return Err(malformed());
    }
    Ok(size)
}

pub(super) fn riff_chunk(bytes: &[u8], offset: usize) -> Result<(&[u8; 4], &[u8], usize)> {
    let header = bytes.get(offset..offset + 8).ok_or_else(malformed)?;
    let size = u32::from_le_bytes(header[4..8].try_into().unwrap()) as usize;
    let end = offset
        .checked_add(8)
        .and_then(|value| value.checked_add(size))
        .ok_or_else(malformed)?;
    let aligned = end
        .checked_add(size % 2)
        .filter(|&value| value <= bytes.len())
        .ok_or_else(malformed)?;
    Ok((
        header[..4].try_into().unwrap(),
        &bytes[offset + 8..end],
        aligned,
    ))
}

pub(super) fn push_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) -> Result<()> {
    let size = u32::try_from(data.len()).map_err(|_| malformed())?;
    out.extend_from_slice(kind);
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(data);
    if size % 2 != 0 {
        out.push(0);
    }
    Ok(())
}

pub(super) fn finish_riff(out: &mut [u8]) -> Result<()> {
    let size = u32::try_from(out.len() - 8).map_err(|_| malformed())?;
    out[4..8].copy_from_slice(&size.to_le_bytes());
    Ok(())
}

pub(super) fn gif(bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    if !bytes.starts_with(b"GIF87a") && !bytes.starts_with(b"GIF89a") {
        return Err(malformed());
    }
    let header = bytes.get(..13).ok_or_else(malformed)?;
    let palette = |flags: u8| {
        if flags & 0x80 == 0 {
            0
        } else {
            3 << ((flags & 7) + 1)
        }
    };
    let mut offset = 13 + palette(header[10]);
    let mut out = bytes.get(..offset).ok_or_else(malformed)?.to_vec();
    let mut removed = Removed::new();
    if mode.full() && out[12] != 0 {
        out[12] = 0;
        note(&mut removed, "GIF pixel aspect ratio");
    }
    let mut image = false;
    while let Some(&tag) = bytes.get(offset) {
        let start = offset;
        offset += 1;
        match tag {
            0x3b if image => {
                out.push(tag);
                if offset < bytes.len() {
                    note(&mut removed, "Data after GIF end");
                }
                return Ok((out, removed));
            }
            0x2c => {
                let descriptor = bytes.get(offset..offset + 9).ok_or_else(malformed)?;
                offset += 10 + palette(descriptor[8]);
                offset = subblocks(bytes, offset)?;
                image = true;
                out.extend_from_slice(&bytes[start..offset]);
            }
            0x21 => {
                let extension = *bytes.get(offset).ok_or_else(malformed)?;
                offset += 1;
                let payload = offset;
                offset = subblocks(bytes, offset)?;
                let keep = match extension {
                    0xf9 | 0x01 => true,
                    0xff if !mode.full() => bytes.get(payload..payload + 12).is_some_and(|value| {
                        value == b"\x0bNETSCAPE2.0" || value == b"\x0bANIMEXTS1.0"
                    }),
                    _ => false,
                };
                if keep {
                    out.extend_from_slice(&bytes[start..offset]);
                } else {
                    note(
                        &mut removed,
                        if extension == 0xfe {
                            "GIF comment"
                        } else {
                            "GIF application metadata"
                        },
                    );
                }
            }
            _ => return Err(malformed()),
        }
    }
    Err(malformed())
}

fn subblocks(bytes: &[u8], mut offset: usize) -> Result<usize> {
    loop {
        let count = usize::from(*bytes.get(offset).ok_or_else(malformed)?);
        offset += 1 + count;
        if count == 0 {
            return Ok(offset);
        }
    }
}
