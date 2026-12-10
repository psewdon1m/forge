use std::io::Cursor;

use image::{DynamicImage, ImageDecoder, metadata::Orientation};
use serde::{Deserialize, Serialize};

use super::{Error, Result};
use crate::{
    AssetFormat,
    assets::image_reader,
    project::privacy::{budget::MAX_CANONICAL_PAGE_PIXELS, jpeg},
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

pub(super) struct Still {
    pub width: u32,
    pub height: u32,
    pub rgb: Vec<u8>,
    pub jpeg: JpegRendering,
}

#[derive(Clone, Copy, Debug, Default)]
pub(in crate::project) struct JpegRendering {
    pub gain_map: bool,
    pub icc_converted: bool,
    pub orientation_applied: bool,
}

pub(super) fn render(source: &[u8], format: AssetFormat) -> Result<Still> {
    use super::super::metadata_cleaner::raster::decode_png;
    if format == AssetFormat::Png {
        let (width, height, rgb) = decode_png(source, true).map_err(|error| match error {
            Error::Link("CLEAN_FORMAT_UNAVAILABLE", _) => super::unsupported(),
            _ => error,
        })?;
        return Ok(Still {
            width,
            height,
            rgb,
            jpeg: JpegRendering::default(),
        });
    }
    if format != AssetFormat::Jpeg {
        return Err(super::unsupported());
    }
    let (source, jpeg_gain_map) = if single_jpeg(source) {
        (source, false)
    } else {
        (
            jpeg::gain_map(source)
                .ok_or_else(super::unsupported)?
                .primary,
            true,
        )
    };
    let profile = jpeg::rgb_icc_profile(source)?;
    let mut decoder = image_reader(Cursor::new(source), format)?
        .into_decoder()
        .map_err(|_| Error::AssetIntegrity)?;
    let (width, height) = decoder.dimensions();
    if u64::from(width) * u64::from(height) > MAX_CANONICAL_PAGE_PIXELS {
        return Err(Error::Limit);
    }
    let orientation = decoder.orientation().map_err(|_| Error::AssetIntegrity)?;
    let jpeg = JpegRendering {
        gain_map: jpeg_gain_map,
        icc_converted: profile.is_some(),
        orientation_applied: orientation != Orientation::NoTransforms,
    };
    let mut image = DynamicImage::from_decoder(decoder).map_err(|_| Error::AssetIntegrity)?;
    image.apply_orientation(orientation);
    let rgb = image.into_rgb8();
    let (width, height) = rgb.dimensions();
    let rgb = if let Some(profile) = profile {
        super::super::metadata_cleaner::composite::rgb_to_srgb(rgb.as_raw(), &profile)
            .ok_or_else(super::unsupported)?
    } else {
        rgb.into_raw()
    };
    Ok(Still {
        width,
        height,
        rgb,
        jpeg,
    })
}

pub(in crate::project) fn single_jpeg(input: &[u8]) -> bool {
    jpeg::is_single(input)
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
            let Still {
                width,
                height,
                mut rgb,
                ..
            } = render(&input, AssetFormat::Png).unwrap();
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
        let Still {
            width, height, rgb, ..
        } = render(&input, AssetFormat::Jpeg).unwrap();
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
