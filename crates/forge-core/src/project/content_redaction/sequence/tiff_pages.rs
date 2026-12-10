use std::io::{Cursor, Read, Seek, Write};

use image::{DynamicImage, GrayImage, RgbImage, RgbaImage, metadata::Orientation};
use tiff::{
    ColorType, TiffError,
    decoder::{Decoder, DecodingResult, Limits},
    tags::Tag,
};

use super::{Error, Packet, Result, check_dimensions, unsupported};

const MAX_DECODED_PAGE_BYTES: usize = 64 * 1024 * 1024;
const MAX_SAMPLE: u64 = u16::MAX as u64;
const SCALE_16_TO_8: u64 = 257;

#[derive(Clone, Copy)]
enum Alpha {
    Opaque,
    Associated,
    Unassociated,
}

fn tiff_error(error: TiffError) -> Error {
    match error {
        TiffError::LimitsExceeded | TiffError::IntSizeError => Error::Limit,
        _ => unsupported(),
    }
}

pub(super) fn render(bytes: &[u8], output: impl Write) -> Result<()> {
    let mut limits = Limits::default();
    limits.decoding_buffer_size = MAX_DECODED_PAGE_BYTES;
    limits.intermediate_buffer_size = 80 * 1024 * 1024;
    let mut decoder = Decoder::new(Cursor::new(bytes))
        .map_err(tiff_error)?
        .with_limits(limits);
    let mut packet = Packet::new(output, false)?;
    loop {
        let (width, height) = decoder.dimensions().map_err(tiff_error)?;
        check_dimensions(width, height)?;
        if decoder
            .find_tag(Tag::IccProfile)
            .map_err(tiff_error)?
            .is_some()
            || decoder.find_tag(Tag::SubIfd).map_err(tiff_error)?.is_some()
            || !matches!(
                decoder
                    .find_tag_unsigned::<u32>(Tag::NewSubfileType)
                    .map_err(tiff_error)?,
                None | Some(0 | 2)
            )
            || !matches!(
                decoder
                    .find_tag_unsigned::<u16>(Tag::SubfileType)
                    .map_err(tiff_error)?,
                None | Some(1 | 3)
            )
        {
            return Err(unsupported());
        }
        let orientation = match decoder
            .find_tag_unsigned::<u8>(Tag::Orientation)
            .map_err(tiff_error)?
        {
            None => Orientation::NoTransforms,
            Some(code) => Orientation::from_exif(code).ok_or_else(unsupported)?,
        };
        let kind = decoder.colortype().map_err(tiff_error)?;
        match kind {
            ColorType::Gray(16)
            | ColorType::RGB(16)
            | ColorType::RGBA(16)
            | ColorType::Multiband {
                bit_depth: 16,
                num_samples: 2,
            } => {
                let mut image =
                    DynamicImage::ImageRgb8(render_u16(&mut decoder, kind, width, height)?);
                image.apply_orientation(orientation);
                let image = image.into_rgb8();
                packet.start_page(image.width(), image.height())?;
                packet.output.write_all(image.as_raw())?;
            }
            _ => {
                let mut image = render_u8(&mut decoder, kind, width, height)?;
                image.apply_orientation(orientation);
                packet.page(&image.into_rgba8())?;
            }
        }
        if !decoder.more_images() {
            break;
        }
        decoder.next_image().map_err(tiff_error)?;
    }
    packet.finish(None)
}

fn render_u8(
    decoder: &mut Decoder<impl Read + Seek>,
    kind: ColorType,
    width: u32,
    height: u32,
) -> Result<DynamicImage> {
    let DecodingResult::U8(samples) = decoder.read_image().map_err(tiff_error)? else {
        return Err(unsupported());
    };
    let image = match kind {
        ColorType::Gray(8) => {
            GrayImage::from_raw(width, height, samples).map(DynamicImage::ImageLuma8)
        }
        ColorType::RGB(8) => {
            RgbImage::from_raw(width, height, samples).map(DynamicImage::ImageRgb8)
        }
        ColorType::RGBA(8)
            if decoder
                .find_tag_unsigned_vec::<u8>(Tag::ExtraSamples)
                .map_err(tiff_error)?
                .as_deref()
                == Some(&[2]) =>
        {
            RgbaImage::from_raw(width, height, samples).map(DynamicImage::ImageRgba8)
        }
        _ => None,
    };
    image.ok_or_else(unsupported)
}

fn render_u16(
    decoder: &mut Decoder<impl Read + Seek>,
    kind: ColorType,
    width: u32,
    height: u32,
) -> Result<RgbImage> {
    // This SDR profile assumes full-range display samples without a custom color transform.
    for tag in [
        Tag::MinSampleValue,
        Tag::MaxSampleValue,
        Tag::SMinSampleValue,
        Tag::SMaxSampleValue,
        Tag::GrayResponseCurve,
        Tag::Unknown(301),
        Tag::Unknown(318),
        Tag::Unknown(319),
        Tag::Unknown(342),
        Tag::Unknown(532),
    ] {
        if decoder.find_tag(tag).map_err(tiff_error)?.is_some() {
            return Err(unsupported());
        }
    }
    let photometric = decoder
        .get_tag_unsigned::<u16>(Tag::PhotometricInterpretation)
        .map_err(tiff_error)?;
    let extra = decoder
        .find_tag_unsigned_vec::<u8>(Tag::ExtraSamples)
        .map_err(tiff_error)?;
    let (channels, alpha) = match (kind, photometric, extra.as_deref().unwrap_or_default()) {
        (ColorType::Gray(16), 0 | 1, []) => (1, Alpha::Opaque),
        (ColorType::RGB(16), 2, []) => (3, Alpha::Opaque),
        (
            ColorType::Multiband {
                bit_depth: 16,
                num_samples: 2,
            },
            1,
            [1],
        ) => (1, Alpha::Associated),
        (
            ColorType::Multiband {
                bit_depth: 16,
                num_samples: 2,
            },
            1,
            [2],
        ) => (1, Alpha::Unassociated),
        (ColorType::RGBA(16), 2, [1]) => (3, Alpha::Associated),
        (ColorType::RGBA(16), 2, [2]) => (3, Alpha::Unassociated),
        _ => return Err(unsupported()),
    };
    let samples_per_pixel = channels + usize::from(!matches!(alpha, Alpha::Opaque));
    if decoder
        .find_tag_unsigned::<usize>(Tag::SamplesPerPixel)
        .map_err(tiff_error)?
        .unwrap_or(1)
        != samples_per_pixel
    {
        return Err(unsupported());
    }
    let planar = match decoder
        .find_tag_unsigned::<u8>(Tag::PlanarConfiguration)
        .map_err(tiff_error)?
    {
        None | Some(1) => false,
        Some(2) => true,
        _ => return Err(unsupported()),
    };
    let area = width as usize * height as usize;
    let expected = area * samples_per_pixel;
    let sample_bytes = size_of::<u16>();
    if expected * sample_bytes > MAX_DECODED_PAGE_BYTES {
        return Err(Error::Limit);
    }
    let mut decoded = DecodingResult::U16(Vec::new());
    let layout = decoder
        .read_image_to_buffer(&mut decoded)
        .map_err(tiff_error)?;
    let DecodingResult::U16(samples) = decoded else {
        return Err(unsupported());
    };
    let planes = if planar { samples_per_pixel } else { 1 };
    let row_bytes = width as usize * samples_per_pixel / planes * sample_bytes;
    if layout.planes != planes
        || layout.row_stride.map(|n| n.get()) != Some(row_bytes)
        || layout.plane_stride.map(|n| n.get()) != Some(row_bytes * height as usize)
        || layout.complete_len != expected * sample_bytes
        || samples.len() != expected
    {
        return Err(unsupported());
    }
    let mut rgb = Vec::with_capacity(area * 3);
    for pixel in 0..area {
        let sample = |channel| {
            if planar {
                samples[channel * area + pixel]
            } else {
                samples[pixel * samples_per_pixel + channel]
            }
        };
        let opacity = if matches!(alpha, Alpha::Opaque) {
            MAX_SAMPLE
        } else {
            u64::from(sample(channels))
        };
        for channel in 0..3 {
            let value = u64::from(sample(if channels == 1 { 0 } else { channel }));
            rgb.push(composite_sample(value, opacity, alpha)?);
        }
    }
    RgbImage::from_raw(width, height, rgb).ok_or_else(unsupported)
}

fn composite_sample(value: u64, opacity: u64, alpha: Alpha) -> Result<u8> {
    let display = match alpha {
        Alpha::Opaque => (value + SCALE_16_TO_8 / 2) / SCALE_16_TO_8,
        Alpha::Associated if value <= opacity => {
            (value + MAX_SAMPLE - opacity + SCALE_16_TO_8 / 2) / SCALE_16_TO_8
        }
        Alpha::Associated => return Err(unsupported()),
        Alpha::Unassociated => {
            let scale = MAX_SAMPLE * SCALE_16_TO_8;
            (value * opacity + MAX_SAMPLE * (MAX_SAMPLE - opacity) + scale / 2) / scale
        }
    };
    Ok(display as u8)
}
