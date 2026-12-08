use std::io::Cursor;

use image::{DynamicImage, ImageDecoder};
use serde::{Deserialize, Serialize};

use super::{Error, Result};
use crate::{
    AssetFormat, assets::image_reader, project::privacy::budget::MAX_CANONICAL_PAGE_PIXELS,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RedactionRegion {
    pub x0: u32,
    pub y0: u32,
    pub x1: u32,
    pub y1: u32,
}

impl RedactionRegion {
    pub(super) fn intersects(self, other: Self) -> bool {
        self.x0 < other.x1 && other.x0 < self.x1 && self.y0 < other.y1 && other.y0 < self.y1
    }

    pub(super) fn covered_by(self, regions_sorted_by_x: &[Self]) -> bool {
        let mut scanlines = vec![self.y0];
        for region in regions_sorted_by_x
            .iter()
            .filter(|region| self.intersects(**region))
        {
            scanlines.extend(
                [region.y0, region.y1]
                    .into_iter()
                    .filter(|y| (self.y0..self.y1).contains(y)),
            );
        }
        scanlines.sort_unstable();
        scanlines.dedup();
        scanlines.into_iter().all(|y| {
            let mut end = self.x0;
            for region in regions_sorted_by_x
                .iter()
                .filter(|region| (region.y0..region.y1).contains(&y))
            {
                if region.x0 > end {
                    break;
                }
                end = end.max(region.x1);
                if end >= self.x1 {
                    return true;
                }
            }
            false
        })
    }
}

pub(super) fn render(source: &[u8], format: AssetFormat) -> Result<(u32, u32, Vec<u8>)> {
    use super::super::metadata_cleaner::raster::decode_png;
    if format == AssetFormat::Png {
        return decode_png(source, true).map_err(|error| match error {
            Error::Link("CLEAN_FORMAT_UNAVAILABLE", _) => super::unsupported(),
            _ => error,
        });
    }
    if format != AssetFormat::Jpeg || !single_jpeg(source) {
        return Err(super::unsupported());
    }
    let mut decoder = image_reader(Cursor::new(source), format)?
        .into_decoder()
        .map_err(|_| Error::AssetIntegrity)?;
    let (width, height) = decoder.dimensions();
    if u64::from(width) * u64::from(height) > MAX_CANONICAL_PAGE_PIXELS {
        return Err(Error::Limit);
    }
    if decoder
        .icc_profile()
        .map_err(|_| Error::AssetIntegrity)?
        .is_some()
    {
        return Err(super::unsupported());
    }
    let orientation = decoder.orientation().map_err(|_| Error::AssetIntegrity)?;
    let mut image = DynamicImage::from_decoder(decoder).map_err(|_| Error::AssetIntegrity)?;
    image.apply_orientation(orientation);
    let rgb = image.into_rgb8();
    Ok((rgb.width(), rgb.height(), rgb.into_raw()))
}

pub(in crate::project) fn single_jpeg(mut input: &[u8]) -> bool {
    let Some(rest) = input.strip_prefix(&[0xff, 0xd8]) else {
        return false;
    };
    input = rest;
    let mut scanning = false;
    let mut saw_scan = false;
    loop {
        if scanning {
            let Some(marker) = input.iter().position(|&byte| byte == 0xff) else {
                return false;
            };
            input = &input[marker..];
        }
        let Some(mut rest) = input.strip_prefix(&[0xff]) else {
            return false;
        };
        while let Some(after_fill) = rest.strip_prefix(&[0xff]) {
            rest = after_fill;
        }
        let Some((&marker, rest)) = rest.split_first() else {
            return false;
        };
        input = rest;
        if scanning && matches!(marker, 0 | 0xd0..=0xd7) {
            continue;
        }
        match marker {
            0xd9 => return saw_scan && input.is_empty(),
            0 | 0xd0..=0xd8 => return false,
            _ => {}
        }
        let [high, low, ..] = input else {
            return false;
        };
        let length = usize::from(u16::from_be_bytes([*high, *low]));
        if length < 2 {
            return false;
        }
        let Some(payload) = input.get(2..length) else {
            return false;
        };
        if marker == 0xe2
            && (payload.starts_with(b"MPF\0")
                || payload.starts_with(b"urn:iso:std:iso:ts:21496:-1\0"))
        {
            return false;
        }
        scanning = marker == 0xda;
        saw_scan |= scanning;
        input = &input[length..];
    }
}

pub(super) fn mask(
    rgb: &mut [u8],
    width: u32,
    height: u32,
    regions: &[RedactionRegion],
) -> Result<()> {
    validate_masks(width, height, regions)?;
    let mut regions = regions.to_vec();
    regions.sort_unstable_by_key(|region| region.x0);
    for (y, row) in rgb.chunks_exact_mut(width as usize * 3).enumerate() {
        let mut written = 0;
        for region in regions
            .iter()
            .filter(|r| (r.y0..r.y1).contains(&(y as u32)))
        {
            let start = written.max(region.x0);
            if region.x1 > start {
                row[start as usize * 3..region.x1 as usize * 3].fill(0);
                written = region.x1;
            }
        }
    }
    Ok(())
}

pub(super) fn validate_masks(width: u32, height: u32, regions: &[RedactionRegion]) -> Result<()> {
    if regions.len() > 256
        || regions
            .iter()
            .any(|r| r.x0 >= r.x1 || r.y0 >= r.y1 || r.x1 > width || r.y1 > height)
    {
        return Err(Error::Link(
            "REDACTION_MASK_INVALID",
            "Choose non-empty rectangles inside the rendered image",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;
    use crate::project::metadata_cleaner::raster::encode_rgb;

    #[test]
    fn masked_and_transparent_secrets_do_not_affect_output_bytes() {
        let mut expected = None;
        for secret in 0..64 {
            let mut input = Vec::new();
            let mut encoder = png::Encoder::new(&mut input, 3, 1);
            encoder.set_color(png::ColorType::Rgba);
            encoder
                .write_header()
                .unwrap()
                .write_image_data(&[
                    secret,
                    5,
                    26,
                    255,
                    secret,
                    255 - secret,
                    60,
                    0,
                    80,
                    90,
                    100,
                    255,
                ])
                .unwrap();
            let (width, height, mut rgb) = render(&input, AssetFormat::Png).unwrap();
            mask(
                &mut rgb,
                width,
                height,
                &[RedactionRegion {
                    x0: 0,
                    y0: 0,
                    x1: 1,
                    y1: 1,
                }],
            )
            .unwrap();
            assert_eq!(rgb, [0, 0, 0, 255, 255, 255, 80, 90, 100]);
            let output = encode_rgb(width, height, &rgb).unwrap().bytes;
            if let Some(previous) = &expected {
                assert_eq!(&output, previous);
            }
            expected = Some(output);
        }
    }

    #[test]
    fn jpeg_requires_the_static_profile_and_new_output_is_png() {
        let mut input = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut input)
            .encode(&[90; 18], 3, 2, image::ExtendedColorType::Rgb8)
            .unwrap();
        let (width, height, rgb) = render(&input, AssetFormat::Jpeg).unwrap();
        let bytes = encode_rgb(width, height, &rgb).unwrap().bytes;
        assert_eq!(
            png::Decoder::new(Cursor::new(&bytes))
                .read_info()
                .unwrap()
                .info()
                .width,
            3
        );
        let trailing = [input.clone(), input.clone()].concat();
        assert!(render(&trailing, AssetFormat::Jpeg).is_err());
        input.splice(2..2, [0xff, 0xe2, 0, 6, b'M', b'P', b'F', 0]);
        assert!(render(&input, AssetFormat::Jpeg).is_err());
    }

    #[test]
    fn animated_png_requires_a_full_frame_renderer() {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, 1, 1);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_animated(2, 0).unwrap();
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[5, 10, 15]).unwrap();
        writer.write_image_data(&[20, 25, 30]).unwrap();
        writer.finish().unwrap();
        assert!(matches!(
            render(&bytes, AssetFormat::Png),
            Err(Error::Link("REDACTION_RENDER_UNSUPPORTED", _))
        ));
    }

    #[test]
    fn overlapping_reverse_order_masks_fill_only_the_half_open_union() {
        let mut rgb = vec![1; 21];
        mask(
            &mut rgb,
            7,
            1,
            &[
                RedactionRegion {
                    x0: 4,
                    y0: 0,
                    x1: 6,
                    y1: 1,
                },
                RedactionRegion {
                    x0: 3,
                    y0: 0,
                    x1: 5,
                    y1: 1,
                },
                RedactionRegion {
                    x0: 1,
                    y0: 0,
                    x1: 3,
                    y1: 1,
                },
            ],
        )
        .unwrap();
        assert_eq!(
            rgb.chunks_exact(3).map(|p| p[0]).collect::<Vec<_>>(),
            [1, 0, 0, 0, 0, 0, 1]
        );
        assert!(
            mask(
                &mut rgb,
                7,
                1,
                &[RedactionRegion {
                    x0: 7,
                    y0: 0,
                    x1: 8,
                    y1: 1
                }]
            )
            .is_err()
        );
    }
}
