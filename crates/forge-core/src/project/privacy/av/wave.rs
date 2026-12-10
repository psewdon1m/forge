use super::{MAX_BYTES, Pcm, digest, unsupported};
use crate::{Error, Result};

fn u16le(bytes: &[u8], index: usize) -> u16 {
    u16::from_le_bytes(bytes[index..index + 2].try_into().unwrap())
}

fn u32le(bytes: &[u8], index: usize) -> u32 {
    u32::from_le_bytes(bytes[index..index + 4].try_into().unwrap())
}

fn check_length(pcm: &Pcm, samples: &[u8]) -> Result<()> {
    if samples.is_empty() || !samples.len().is_multiple_of(pcm.alignment()?) {
        return Err(unsupported());
    }
    Ok(())
}

fn pcm_format(data: &[u8]) -> Result<Pcm> {
    if data.len() < 16 {
        return Err(unsupported());
    }
    let channels = u16le(data, 2);
    let bits = u16le(data, 14);
    let valid = match (u16le(data, 0), data.len()) {
        (1, 16) => true,
        (1, 18) => u16le(data, 16) == 0,
        (0xfffe, 40) => {
            u16le(data, 16) == 22
                && u16le(data, 18) == bits
                && matches!((channels, u32le(data, 20)), (1, 0 | 4) | (2, 0 | 3))
                && &data[24..] == b"\x01\0\0\0\0\0\x10\0\x80\0\0\xaa\0\x38\x9b\x71"
        }
        _ => false,
    };
    let pcm = Pcm {
        rate: u32le(data, 4),
        channels,
        bits,
    };
    let align = pcm.alignment()? as u32;
    if !valid || u32le(data, 8) != pcm.rate * align || u32::from(u16le(data, 12)) != align {
        return Err(unsupported());
    }
    Ok(pcm)
}

pub(super) fn source(bytes: &[u8]) -> Result<(Pcm, &[u8])> {
    if bytes.len() < 12 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(unsupported());
    }
    let end = (u32le(bytes, 4) as usize)
        .checked_add(8)
        .ok_or_else(unsupported)?;
    let mut chunks = bytes.get(12..end).ok_or_else(unsupported)?;
    let mut pcm = None;
    let mut samples = None;
    while !chunks.is_empty() {
        let header = chunks.get(..8).ok_or_else(unsupported)?;
        let len = u32le(header, 4) as usize;
        let (body, remaining) = chunks[8..]
            .split_at_checked(len.next_multiple_of(2))
            .ok_or_else(unsupported)?;
        chunks = remaining;
        let data = &body[..len];
        match &header[..4] {
            b"fmt " if pcm.is_none() => pcm = Some(pcm_format(data)?),
            b"data" if samples.is_none() && pcm.is_some() => samples = Some(data),
            b"LIST" if data.starts_with(b"INFO") || data.starts_with(b"adtl") => {}
            b"JUNK" | b"PAD " | b"bext" | b"cart" | b"iXML" | b"axml" | b"ID3 " | b"id3 "
            | b"DISP" | b"fact" => {}
            _ => return Err(unsupported()),
        }
    }
    let pcm = pcm.ok_or_else(unsupported)?;
    let samples = samples.ok_or_else(unsupported)?;
    check_length(&pcm, samples)?;
    Ok((pcm, samples))
}

pub(super) fn encode(pcm: &Pcm, samples: &[u8]) -> Result<Vec<u8>> {
    check_length(pcm, samples)?;
    let padded = samples.len().next_multiple_of(2);
    if (padded + 44) as u64 > MAX_BYTES {
        return Err(Error::Limit);
    }
    let align = pcm.alignment()? as u16;
    let mut bytes = Vec::with_capacity(padded + 44);
    bytes.extend(b"RIFF");
    bytes.extend((padded as u32 + 36).to_le_bytes());
    bytes.extend(b"WAVEfmt \x10\0\0\0\x01\0");
    bytes.extend(pcm.channels.to_le_bytes());
    bytes.extend(pcm.rate.to_le_bytes());
    bytes.extend((pcm.rate * u32::from(align)).to_le_bytes());
    bytes.extend(align.to_le_bytes());
    bytes.extend(pcm.bits.to_le_bytes());
    bytes.extend(b"data");
    bytes.extend((samples.len() as u32).to_le_bytes());
    bytes.extend(samples);
    bytes.resize(padded + 44, 0);
    Ok(bytes)
}

pub(super) fn verify(bytes: &[u8], pcm: &Pcm, expected: &str) -> Result<()> {
    let align = pcm.alignment()? as u32;
    if bytes.len() < 44
        || &bytes[..4] != b"RIFF"
        || u32le(bytes, 4) as usize != bytes.len() - 8
        || &bytes[8..22] != b"WAVEfmt \x10\0\0\0\x01\0"
        || u16le(bytes, 22) != pcm.channels
        || u32le(bytes, 24) != pcm.rate
        || u32le(bytes, 28) != pcm.rate * align
        || u32::from(u16le(bytes, 32)) != align
        || u16le(bytes, 34) != pcm.bits
        || &bytes[36..40] != b"data"
    {
        return Err(unsupported());
    }
    let len = u32le(bytes, 40) as usize;
    let (samples, padding) = bytes[44..].split_at_checked(len).ok_or_else(unsupported)?;
    if len.is_multiple_of(2) && !padding.is_empty()
        || !len.is_multiple_of(2) && padding != [0]
        || digest(samples) != expected
    {
        return Err(unsupported());
    }
    check_length(pcm, samples)
}
