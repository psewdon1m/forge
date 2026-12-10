use std::io::Cursor;

use png::{BitDepth, ColorType, Decoder, Encoder, Transformations};

use super::{Error, Result, digest};
use crate::project::privacy::budget::MAX_CANONICAL_PAGE_PIXELS;

pub(in crate::project) struct PngRebuild {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub pixel_sha256: String,
}

fn unsupported() -> Error {
    Error::Link(
        "CLEAN_FORMAT_UNAVAILABLE",
        "This PNG requires a renderer for animation, transparency, orientation or its color profile",
    )
}

fn invalid() -> Error {
    Error::Link(
        "CLEAN_INVALID_RASTER",
        "The source could not be decoded as a complete PNG",
    )
}

pub(super) fn png(source: &[u8]) -> Result<PngRebuild> {
    let (width, height, rgb) = decode_png(source, true)?;
    encode_rgb(width, height, &rgb)
}

pub(in crate::project) fn decode_png(
    source: &[u8],
    flatten_alpha: bool,
) -> Result<(u32, u32, Vec<u8>)> {
    let mut decoder = Decoder::new(Cursor::new(source));
    decoder.set_transformations(Transformations::EXPAND);
    let mut reader = decoder.read_info().map_err(|_| invalid())?;
    let info = reader.info();
    let (width, height) = (info.width, info.height);
    let pixels = u64::from(width) * u64::from(height);
    if pixels == 0 || pixels > MAX_CANONICAL_PAGE_PIXELS {
        return Err(Error::Limit);
    }
    check_presentation(info)?;
    let mut raw = vec![0; reader.output_buffer_size().ok_or(Error::Limit)?];
    let frame = reader.next_frame(&mut raw).map_err(|_| invalid())?;
    reader.finish().map_err(|_| invalid())?;
    check_presentation(reader.info())?;
    let raw = &raw[..frame.buffer_size()];
    let mut rgb = Vec::with_capacity(pixels as usize * 3);
    match frame.color_type {
        ColorType::Rgb => rgb.extend_from_slice(raw),
        ColorType::Rgba => {
            for sample in raw.chunks_exact(4) {
                if !flatten_alpha && sample[3] != 255 {
                    return Err(unsupported());
                }
                rgb.extend(
                    sample[..3]
                        .iter()
                        .map(|&color| over_white(color, sample[3])),
                );
            }
        }
        ColorType::Grayscale => {
            for &sample in raw {
                rgb.extend_from_slice(&[sample; 3]);
            }
        }
        ColorType::GrayscaleAlpha => {
            for sample in raw.chunks_exact(2) {
                if !flatten_alpha && sample[1] != 255 {
                    return Err(unsupported());
                }
                rgb.extend_from_slice(&[over_white(sample[0], sample[1]); 3]);
            }
        }
        ColorType::Indexed => return Err(invalid()),
    }
    Ok((width, height, rgb))
}

fn over_white(color: u8, alpha: u8) -> u8 {
    let alpha = u16::from(alpha);
    ((u16::from(color) * alpha + 255 * (255 - alpha) + 127) / 255) as u8
}

pub(in crate::project) fn encode_rgb(width: u32, height: u32, rgb: &[u8]) -> Result<PngRebuild> {
    let pixel_sha256 = digest(rgb);
    let mut bytes = Vec::new();
    let mut encoder = Encoder::new(&mut bytes, width, height);
    encoder.set_color(ColorType::Rgb);
    encoder.set_depth(BitDepth::Eight);
    encoder
        .write_header()
        .and_then(|mut writer| writer.write_image_data(rgb))
        .map_err(|_| invalid())?;
    Ok(PngRebuild {
        bytes,
        width,
        height,
        pixel_sha256,
    })
}

fn check_presentation(info: &png::Info<'_>) -> Result<()> {
    if info.animation_control.is_some() || info.frame_control.is_some() {
        return Err(unsupported());
    }
    check_color_and_orientation(info)
}

pub(in crate::project) fn check_color_and_orientation(info: &png::Info<'_>) -> Result<()> {
    if info.bit_depth == BitDepth::Sixteen
        || info.icc_profile.is_some()
        || info.coding_independent_code_points.is_some()
        || info.mastering_display_color_volume.is_some()
        || info.content_light_level.is_some()
        || info.srgb.is_none() && (info.gama_chunk.is_some() || info.chrm_chunk.is_some())
    {
        return Err(unsupported());
    }
    if let Some(metadata) = &info.exif_metadata {
        let evidence = exif::Reader::new()
            .read_raw(metadata.to_vec())
            .map_err(|_| unsupported())?;
        if let Some(orientation) = evidence.get_field(exif::Tag::Orientation, exif::In::PRIMARY)
            && orientation.value.get_uint(0) != Some(1)
        {
            return Err(unsupported());
        }
    }
    Ok(())
}
