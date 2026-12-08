use std::{
    ffi::OsString,
    io::{self, Cursor, Read},
};

use serde::Serialize;
use sha2::{Digest, Sha256};

use super::{pdf_worker::restrict_memory, privacy_apng_worker, privacy_png_worker};

pub(super) const ARGUMENT: &str = "--inspect-png-comparison";
const MAX_BYTES: usize = 8 * 1024 * 1024;
const MAX_PIXELS: u64 = 8 * 1024 * 1024;
const MAX_DECODED: u64 = 64 * 1024 * 1024;
const MAX_STATES: usize = 128;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Complete,
    Partial,
    Limit,
    Unsupported,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Comparison {
    status: Status,
    strict: Option<Reading>,
    decoder: Option<Reading>,
    frame_controls: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Reading {
    dimensions: [u32; 2],
    animation_frames: Option<usize>,
    separate_poster: bool,
    pixel_digests: Vec<String>,
}

pub(super) fn run(mut arguments: impl Iterator<Item = OsString>) -> io::Result<()> {
    if arguments.next().is_some() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "INVALID_COMPARISON_ARGUMENTS",
        ));
    }
    restrict_memory()?;
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    serde_json::to_writer(io::stdout().lock(), &compare(&bytes)).map_err(io::Error::other)
}

fn compare(bytes: &[u8]) -> Comparison {
    let animated = match scope(bytes) {
        Ok(animated) => animated,
        Err(status) => {
            return Comparison {
                status,
                strict: None,
                decoder: None,
                frame_controls: None,
            };
        }
    };
    let strict = if animated {
        privacy_apng_worker::read_profile(bytes)
            .ok()
            .map(|profile| {
                let count = profile.frames.len();
                let separate_poster = profile.poster_sha256.is_some();
                Reading {
                    dimensions: [profile.width, profile.height],
                    animation_frames: Some(count),
                    separate_poster,
                    pixel_digests: profile
                        .poster_sha256
                        .into_iter()
                        .chain(profile.frames.into_iter().map(|frame| frame.pixel_sha256))
                        .collect(),
                }
            })
    } else {
        privacy_png_worker::read_profile(bytes, None)
            .ok()
            .map(|profile| Reading {
                dimensions: [profile.width, profile.height],
                animation_frames: None,
                separate_poster: false,
                pixel_digests: vec![profile.pixel_sha256],
            })
    };
    let decoder = decode(bytes, animated);
    let status = if strict.is_some() && decoder.is_some() {
        Status::Complete
    } else {
        Status::Partial
    };
    Comparison {
        status,
        strict,
        decoder,
        frame_controls: if animated {
            frame_controls(bytes)
        } else {
            None
        },
    }
}

fn frame_controls(bytes: &[u8]) -> Option<usize> {
    let mut remaining = bytes.strip_prefix(privacy_png_worker::SIGNATURE)?;
    let mut count = 0;
    loop {
        let (kind, data) = privacy_png_worker::read_chunk(&mut remaining).ok()?;
        match kind {
            b"fcTL" if data.len() == 26 => count += 1,
            b"fcTL" => return None,
            b"IEND" => return data.is_empty().then_some(count),
            _ => {}
        }
    }
}

fn scope(bytes: &[u8]) -> Result<bool, Status> {
    if bytes.len() > MAX_BYTES {
        return Err(Status::Limit);
    }
    let header = bytes.get(..33).ok_or(Status::Partial)?;
    if !header.starts_with(privacy_png_worker::SIGNATURE)
        || &header[8..16] != b"\0\0\0\rIHDR"
        || header[24..29] != [8, 2, 0, 0, 0]
    {
        return Err(Status::Unsupported);
    }
    let dimensions = [number(&header[16..20]), number(&header[20..24])];
    let pixels = u64::from(dimensions[0]) * u64::from(dimensions[1]);
    if pixels == 0 {
        return Err(Status::Partial);
    }
    if pixels > MAX_PIXELS {
        return Err(Status::Limit);
    }

    // Inspect encoding shape before judging two readers. Valid PNG extensions
    // and composited APNG frames belong to other profiles.
    let mut left = &bytes[33..];
    let mut animated = false;
    let mut controls = 0;
    let mut declared = 0;
    let mut poster = false;
    let mut seen_image = false;
    while let Some(header) = left.get(..8) {
        let length = number(&header[..4]) as usize;
        let Some((chunk, rest)) = length
            .checked_add(12)
            .and_then(|size| left.split_at_checked(size))
        else {
            break;
        };
        let data = &chunk[8..8 + length];
        match &header[4..] {
            b"IHDR" | b"fdAT" => {}
            b"IDAT" => {
                if !seen_image {
                    poster = animated && controls == 0;
                }
                seen_image = true;
            }
            b"IEND" => break,
            b"acTL" => {
                animated = true;
                if data.len() == 8 {
                    declared = declared.max(number(&data[..4]) as usize);
                }
            }
            b"fcTL" => {
                animated = true;
                controls += 1;
                if data.len() == 26
                    && ([number(&data[4..8]), number(&data[8..12])] != dimensions
                        || data[12..20] != [0; 8]
                        || data[22..24] == [0; 2]
                        || data[24..26] != [0; 2])
                {
                    return Err(Status::Unsupported);
                }
            }
            _ => return Err(Status::Unsupported),
        }
        if !within_budget(pixels, declared.max(controls) + usize::from(poster)) {
            return Err(Status::Limit);
        }
        left = rest;
    }
    Ok(animated)
}

fn number(bytes: &[u8]) -> u32 {
    u32::from_be_bytes(bytes.try_into().expect("fixed 32-bit PNG field"))
}

fn within_budget(pixels: u64, states: usize) -> bool {
    states <= MAX_STATES && pixels * 3 * states as u64 <= MAX_DECODED
}

fn decode(bytes: &[u8], animated: bool) -> Option<Reading> {
    let mut reader = png::Decoder::new(Cursor::new(bytes)).read_info().ok()?;
    let info = reader.info();
    let dimensions = [info.width, info.height];
    let animation_frames = info
        .animation_control
        .map(|control| control.num_frames as usize);
    if animation_frames.is_some() != animated || animation_frames == Some(0) {
        return None;
    }
    let separate_poster = animated && info.frame_control.is_none();
    let states = animation_frames
        .unwrap_or(1)
        .checked_add(usize::from(separate_poster))?;
    let pixels = u64::from(dimensions[0]) * u64::from(dimensions[1]);
    if pixels == 0 || pixels > MAX_PIXELS || !within_budget(pixels, states) {
        return None;
    }
    let mut buffer = vec![0; reader.output_buffer_size()?];
    let mut pixel_digests = Vec::with_capacity(states);
    for _ in 0..states {
        let frame = reader.next_frame(&mut buffer).ok()?;
        if [frame.width, frame.height] != dimensions
            || frame.color_type != png::ColorType::Rgb
            || frame.bit_depth != png::BitDepth::Eight
        {
            return None;
        }
        pixel_digests.push(format!(
            "{:x}",
            Sha256::digest(buffer.get(..frame.buffer_size())?)
        ));
    }
    reader.finish().ok()?;
    Some(Reading {
        dimensions,
        animation_frames,
        separate_poster,
        pixel_digests,
    })
}
