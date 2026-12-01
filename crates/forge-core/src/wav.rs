use std::io::{Read, Seek, SeekFrom};

use crate::{Error, Result, assets::MAX_SPACE_IMPORT_BYTES};

const MIN_SAMPLE_RATE: u32 = 8_000;
pub(crate) const MAX_DURATION_MS: u64 = MAX_SPACE_IMPORT_BYTES * 1000 / MIN_SAMPLE_RATE as u64;

fn unsupported() -> Error {
    Error::Link(
        "WAV_UNSUPPORTED",
        "Use a WAV file with a readable PCM or floating-point audio stream",
    )
}

fn uint<const N: usize>(data: &[u8], offset: usize) -> Result<[u8; N]> {
    data.get(offset..offset + N)
        .and_then(|value| value.try_into().ok())
        .ok_or_else(unsupported)
}

fn format(data: &[u8]) -> Result<(u32, u32)> {
    let mut tag = u16::from_le_bytes(uint(data, 0)?);
    let channels = u32::from(u16::from_le_bytes(uint(data, 2)?));
    let rate = u32::from_le_bytes(uint(data, 4)?);
    let bytes_per_second = u32::from_le_bytes(uint(data, 8)?);
    let block = u32::from(u16::from_le_bytes(uint(data, 12)?));
    let bits = u32::from(u16::from_le_bytes(uint(data, 14)?));
    if tag == 0xfffe {
        const SUBTYPE_TAIL: &[u8] = b"\0\0\0\0\x10\0\x80\0\0\xaa\0\x38\x9b\x71";
        let extension = u16::from_le_bytes(uint(data, 16)?);
        let valid_bits = u32::from(u16::from_le_bytes(uint(data, 18)?));
        if extension < 22 || valid_bits > bits || data.get(26..40) != Some(SUBTYPE_TAIL) {
            return Err(unsupported());
        }
        tag = u16::from_le_bytes(uint(data, 24)?);
    }
    let valid_bits = match tag {
        1 => matches!(bits, 8 | 16 | 24 | 32),
        3 => matches!(bits, 32 | 64),
        _ => false,
    };
    if !valid_bits
        || !(1..=32).contains(&channels)
        || !(MIN_SAMPLE_RATE..=192_000).contains(&rate)
        || block != channels * (bits / 8)
        || bytes_per_second != rate * block
    {
        return Err(unsupported());
    }
    Ok((block, bytes_per_second))
}

pub(crate) fn validate(file: &mut (impl Read + Seek), file_bytes: u64) -> Result<()> {
    let mut header = [0; 12];
    file.read_exact(&mut header).map_err(|_| unsupported())?;
    let extended = matches!(&header[..4], b"RF64" | b"BW64");
    if (!extended && &header[..4] != b"RIFF") || &header[8..] != b"WAVE" {
        return Err(unsupported());
    }
    let (end, extended_data) = if extended {
        let mut header = [0; 36];
        file.read_exact(&mut header).map_err(|_| unsupported())?;
        if &header[..4] != b"ds64" || u32::from_le_bytes(uint(&header, 4)?) < 28 {
            return Err(unsupported());
        }
        (
            u64::from_le_bytes(uint(&header, 8)?)
                .checked_add(8)
                .ok_or_else(unsupported)?,
            u64::from_le_bytes(uint(&header, 16)?),
        )
    } else {
        (u64::from(u32::from_le_bytes(uint(&header, 4)?)) + 8, 0)
    };
    if end > file_bytes || file_bytes > MAX_SPACE_IMPORT_BYTES {
        return Err(unsupported());
    }
    let mut cursor = 12;
    let mut block = None;
    // Ignore ancillary chunks by seeking, including large broadcast and embedded metadata chunks.
    while cursor + 8 <= end {
        file.seek(SeekFrom::Start(cursor))?;
        let mut chunk = [0; 8];
        file.read_exact(&mut chunk).map_err(|_| unsupported())?;
        let kind = &chunk[..4];
        let size = u32::from_le_bytes(uint(&chunk, 4)?);
        let bytes = if extended && kind == b"data" && size == u32::MAX {
            extended_data
        } else {
            u64::from(size)
        };
        let start = cursor + 8;
        if bytes > end - start {
            return Err(unsupported());
        }
        if kind == b"data" {
            return match block {
                Some(block) if bytes > 0 && bytes % block == 0 => Ok(()),
                _ => Err(unsupported()),
            };
        }
        if kind == b"fmt " {
            if block.is_some() || bytes < 16 {
                return Err(unsupported());
            }
            let mut chunk = [0; 40];
            let data = &mut chunk[..bytes.min(40) as usize];
            file.read_exact(data).map_err(|_| unsupported())?;
            let tag = u16::from_le_bytes(uint(data, 0)?);
            let channels = u16::from_le_bytes(uint(data, 2)?);
            let rate = u32::from_le_bytes(uint(data, 4)?);
            let alignment = u16::from_le_bytes(uint(data, 12)?);
            if tag == 0 || channels == 0 || rate == 0 || alignment == 0 {
                return Err(unsupported());
            }
            let subtype = if tag == 0xfffe {
                if u16::from_le_bytes(uint(data, 16)?) < 22 || data.len() < 40 {
                    return Err(unsupported());
                }
                u16::from_le_bytes(uint(data, 24)?)
            } else {
                tag
            };
            let bits = u32::from(u16::from_le_bytes(uint(data, 14)?));
            if matches!(subtype, 1 | 3) {
                let valid = if subtype == 1 {
                    matches!(bits, 8 | 16 | 24 | 32)
                } else {
                    matches!(bits, 32 | 64)
                };
                if !valid || u32::from(alignment) != u32::from(channels) * (bits / 8) {
                    return Err(unsupported());
                }
            }
            block = Some(if matches!(subtype, 1 | 3) {
                u64::from(alignment)
            } else {
                1
            });
        }
        cursor = start + bytes + bytes % 2;
    }
    Err(unsupported())
}

pub(crate) fn duration(prefix: &[u8], file_bytes: u64) -> Result<u64> {
    let extended = matches!(prefix.get(..4), Some(b"RF64" | b"BW64"));
    if (!extended && prefix.get(..4) != Some(b"RIFF")) || prefix.get(8..12) != Some(b"WAVE") {
        return Err(unsupported());
    }
    let mut data_size = None;
    let end = if extended {
        if prefix.get(12..16) != Some(b"ds64") || u32::from_le_bytes(uint(prefix, 16)?) < 28 {
            return Err(unsupported());
        }
        data_size = Some(u64::from_le_bytes(uint(prefix, 28)?));
        u64::from_le_bytes(uint(prefix, 20)?)
            .checked_add(8)
            .ok_or_else(unsupported)?
    } else {
        u64::from(u32::from_le_bytes(uint(prefix, 4)?)) + 8
    };
    if end != file_bytes || end > MAX_SPACE_IMPORT_BYTES {
        return Err(unsupported());
    }
    let mut cursor = 12;
    let mut audio = None;
    while cursor + 8 <= prefix.len() {
        let kind = &prefix[cursor..cursor + 4];
        let size = u32::from_le_bytes(uint(prefix, cursor + 4)?);
        let bytes = if kind == b"data" && size == u32::MAX {
            data_size.ok_or_else(unsupported)?
        } else {
            u64::from(size)
        };
        let start = cursor + 8;
        if bytes > end || start as u64 + bytes + bytes % 2 > end {
            return Err(unsupported());
        }
        let next = start as u64 + bytes + bytes % 2;
        if kind == b"data" {
            let (block, bytes_per_second) = audio.ok_or_else(unsupported)?;
            let ms = bytes * 1000 / u64::from(bytes_per_second);
            return if bytes % u64::from(block) == 0 && ms > 0 {
                Ok(ms)
            } else {
                Err(unsupported())
            };
        }
        if kind == b"fmt " {
            if audio.is_some() || bytes < 16 {
                return Err(unsupported());
            }
            audio = Some(format(
                prefix
                    .get(start..start + bytes.min(40) as usize)
                    .ok_or_else(unsupported)?,
            )?);
        }
        cursor = next as usize;
    }
    Err(unsupported())
}
