use std::{fs::File, io::Write, path::Path, time::Instant};

use serde::Deserialize;

use super::{
    ChromaPosition, Color, Error, Result, YuvProfile, decoder_pixel_budget, take, uint, unsupported,
};
use crate::local_tool::{ToolOutput, run_bounded};

const MAX_CONFIGURATION_BYTES: usize = 128 * 1024;
const MAX_SLICES: usize = 256;

pub(super) struct Still<'a> {
    parameters: [&'a [u8]; 3],
    slices: Vec<&'a [u8]>,
    pub(super) bit_depth: u8,
    pub(super) hlg_hint: bool,
}

pub(super) fn bit_depth(configuration: &[u8]) -> Result<u8> {
    match configuration.get(16..19) {
        Some([0xfd, 0xf8, 0xf8]) => Ok(8),
        Some([0xfd, 0xfa, 0xfa]) => Ok(10),
        _ => Err(unsupported()),
    }
}

fn nal_kind(bytes: &[u8]) -> Result<u8> {
    let (header, _) = bytes.split_at_checked(2).ok_or_else(unsupported)?;
    if bytes.len() < 3
        || header[0] & 0x81 != 0
        || header[1] != 1
        || bytes[2..].windows(3).any(|window| window == [0, 0, 1])
    {
        return Err(unsupported());
    }
    Ok(header[0] >> 1)
}

impl<'a> Still<'a> {
    pub(super) fn parse(configuration: &'a [u8], mut sample: &'a [u8]) -> Result<Self> {
        if configuration.len() > MAX_CONFIGURATION_BYTES {
            return Err(Error::Limit);
        }
        let mut record = configuration;
        let header = take::<23>(&mut record)?;
        if header[0] != 1
            || header[1] & 0x1f == 0
            || header[13] & 0xf0 != 0xf0
            || header[15] & 0xfc != 0xfc
            || header[21] & 3 == 2
            || header[22] != 3
        {
            return Err(unsupported());
        }
        let mut parameters: [Option<&[u8]>; 3] = [None; 3];
        for _ in 0..usize::from(header[22]) {
            let [array] = take(&mut record)?;
            let kind = array & 63;
            let count = u16::from_be_bytes(take(&mut record)?);
            if array & 0x40 != 0 || !(32..=34).contains(&kind) || count != 1 {
                return Err(unsupported());
            }
            let length = usize::from(u16::from_be_bytes(take(&mut record)?));
            let (unit, tail) = record.split_at_checked(length).ok_or_else(unsupported)?;
            record = tail;
            if nal_kind(unit)? != kind || parameters[usize::from(kind - 32)].replace(unit).is_some()
            {
                return Err(unsupported());
            }
        }
        let [Some(vps), Some(sps), Some(pps)] = parameters else {
            return Err(unsupported());
        };
        if !record.is_empty() {
            return Err(unsupported());
        }
        let length_width = usize::from((header[21] & 3) + 1);
        let mut slices = Vec::new();
        let mut picture_kind = None;
        let mut hlg_hint = false;
        while !sample.is_empty() {
            if slices.len() == MAX_SLICES {
                return Err(Error::Limit);
            }
            let length =
                usize::try_from(uint(&mut sample, length_width)?).map_err(|_| unsupported())?;
            let (unit, tail) = sample.split_at_checked(length).ok_or_else(unsupported)?;
            sample = tail;
            let kind = nal_kind(unit)?;
            // A prefix alternative-transfer SEI may repeat HLG already signaled in the SPS.
            // Keep it out of the elementary stream so the probe reads the SPS transfer.
            if kind == 39 && !hlg_hint && slices.is_empty() && unit[2..] == [147, 1, 18, 0x80] {
                hlg_hint = true;
                continue;
            }
            let first_slice = unit[2] & 0x80 != 0;
            if !(16..=21).contains(&kind)
                || first_slice != slices.is_empty()
                || picture_kind.is_some_and(|previous| previous != kind)
            {
                return Err(unsupported());
            }
            picture_kind = Some(kind);
            slices.push(unit);
        }
        if slices.is_empty() {
            return Err(unsupported());
        }
        Ok(Self {
            parameters: [vps, sps, pps],
            slices,
            bit_depth: bit_depth(configuration)?,
            hlg_hint,
        })
    }

    pub(super) fn write_annex_b(&self, mut output: impl Write) -> Result<()> {
        for unit in self.parameters.iter().chain(&self.slices) {
            output.write_all(&[0, 0, 0, 1])?;
            output.write_all(unit)?;
        }
        Ok(())
    }
}

#[derive(Deserialize)]
struct Probe {
    frames: Vec<Frame>,
}

#[derive(Deserialize)]
struct Frame {
    width: u32,
    height: u32,
    key_frame: u8,
    pict_type: String,
    pix_fmt: String,
    color_range: String,
    color_primaries: String,
    color_transfer: String,
    color_space: String,
    chroma_location: String,
}

pub(super) fn probe_frame(
    probe: &Path,
    directory: &Path,
    input: File,
    size: (u32, u32),
    deadline: Instant,
    observe: &mut impl FnMut() -> Result<()>,
) -> Result<(Color, ChromaPosition)> {
    let time = deadline
        .checked_duration_since(Instant::now())
        .ok_or(Error::Limit)?;
    let pixel_budget = decoder_pixel_budget(size).to_string();
    let args = [
        "-v",
        "error",
        "-threads",
        "1",
        "-max_alloc",
        "134217728",
        "-max_pixels",
        &pixel_budget,
        "-err_detect",
        "explode",
        "-protocol_whitelist",
        "fd,pipe",
        "-f",
        "hevc",
        "-show_frames",
        "-show_entries",
        "frame=width,height,key_frame,pict_type,pix_fmt,color_range,color_primaries,color_transfer,color_space,chroma_location",
        "-of",
        "json",
        "-i",
        "fd:",
    ];
    let bytes = match run_bounded(probe, directory, &args, input.into(), (time, 8192), observe)? {
        ToolOutput::Complete(bytes) => bytes,
        ToolOutput::TimedOut | ToolOutput::OutputLimit => return Err(Error::Limit),
        _ => return Err(unsupported()),
    };
    let report: Probe = serde_json::from_slice(&bytes).map_err(|_| unsupported())?;
    let [frame] = report.frames.as_slice() else {
        return Err(unsupported());
    };
    if (frame.width, frame.height) != size || frame.key_frame != 1 || frame.pict_type != "I" {
        return Err(unsupported());
    }
    let profile = match (
        frame.pix_fmt.as_str(),
        frame.color_primaries.as_str(),
        frame.color_transfer.as_str(),
        frame.color_space.as_str(),
    ) {
        ("yuv420p" | "yuvj420p", "bt709", "iec61966-2-1", "bt709") => YuvProfile::Sdr,
        ("yuv420p10le", "bt2020", "smpte2084", "bt2020nc") => YuvProfile::Pq,
        ("yuv420p10le", "bt2020", "arib-std-b67", "bt2020nc") => YuvProfile::Hlg,
        _ => return Err(unsupported()),
    };
    let full_range = match frame.color_range.as_str() {
        "tv" => false,
        "pc" => true,
        _ => return Err(unsupported()),
    };
    let chroma = match frame.chroma_location.as_str() {
        "left" => ChromaPosition::Left,
        "topleft" => ChromaPosition::TopLeft,
        "center" => ChromaPosition::Center,
        _ => return Err(unsupported()),
    };
    Ok((
        Color {
            profile,
            full_range,
        },
        chroma,
    ))
}
