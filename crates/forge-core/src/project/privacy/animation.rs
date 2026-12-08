use serde::Serialize;

use super::super::{
    content_redaction::sequence::{Playback, RenderedSequence},
    digest,
};
use crate::{Error, Result};

pub(in crate::project) const PROFILE: &str = "forge.privacy.rgb8-apng.v1";
pub(in crate::project) const MAX_PLAN: u64 = 32 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Frame {
    delay: [u16; 2],
    pixel_sha256: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Plan {
    width: u32,
    height: u32,
    plays: u32,
    poster_sha256: Option<String>,
    frames: Vec<Frame>,
}

pub(in crate::project) fn encode(
    raster: RenderedSequence<'_>,
    playback: Playback,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<(Vec<u8>, Vec<u8>)> {
    let unsupported = || {
        Error::Link(
            "CLEAN_ANIMATION_RENDER_MISMATCH",
            "The ordered raster states do not match the animation timing",
        )
    };
    let first = raster.pages.first().ok_or_else(unsupported)?;
    let (width, height) = (first.width, first.height);
    if playback.delays.is_empty()
        || raster.pages.len() != playback.delays.len() + usize::from(playback.poster)
        || raster
            .pages
            .iter()
            .any(|page| (page.width, page.height) != (width, height))
    {
        return Err(unsupported());
    }
    let (poster, frames) = if playback.poster {
        (Some(first), &raster.pages[1..])
    } else {
        (None, raster.pages.as_slice())
    };
    let failed = |_| {
        Error::Link(
            "CLEAN_ANIMATION_ENCODE_FAILED",
            "The fresh APNG could not be built",
        )
    };
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Eight);
    encoder
        .set_animated(frames.len() as u32, playback.plays)
        .map_err(failed)?;
    encoder.set_sep_def_img(playback.poster).map_err(failed)?;
    encoder.validate_sequence(true);
    let mut writer = encoder.write_header().map_err(failed)?;
    let poster_sha256 = if let Some(poster) = poster {
        checkpoint()?;
        writer.write_image_data(poster.rgb).map_err(failed)?;
        Some(digest(poster.rgb))
    } else {
        None
    };
    let mut proof = Vec::with_capacity(frames.len());
    for (page, delay) in frames.iter().zip(playback.delays) {
        checkpoint()?;
        writer.set_frame_delay(delay[0], delay[1]).map_err(failed)?;
        writer.write_image_data(page.rgb).map_err(failed)?;
        proof.push(Frame {
            delay,
            pixel_sha256: digest(page.rgb),
        });
    }
    writer.finish().map_err(failed)?;
    if bytes.len() as u64 > super::receipts::MAX_RASTER_BYTES {
        return Err(Error::Limit);
    }
    let plan = Plan {
        width,
        height,
        plays: playback.plays,
        poster_sha256,
        frames: proof,
    };
    Ok((bytes, serde_json::to_vec(&plan)?))
}
