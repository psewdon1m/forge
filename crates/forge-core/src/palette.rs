use std::collections::BTreeMap;

use image::{DynamicImage, GenericImageView, metadata::Cicp};
use serde::{Deserialize, Serialize};

use crate::{Content, Error, Result, data_links::PALETTE};

mod color;
pub(crate) use color::{ColorSource, PngColor};

pub const ALGORITHM: &str = "forge.palette.srgb-clustering.v3";
const MAX_SAMPLES: u64 = 16_384;
const IMAGE_WEIGHT: u64 = 1_000_000_000;
const MAX_BINS: usize = 65_536;
const MAX_REFINEMENTS: usize = 8;

pub(crate) fn valid_color_count(colors: u8) -> bool {
    (2..=20).contains(&colors) && colors.is_multiple_of(2)
}

#[derive(Deserialize)]
struct Preferences {
    colors: Option<u8>,
}

pub(crate) fn configured_colors(content: &Content) -> Option<u8> {
    let Content::Portal {
        type_id,
        schema_version: 1,
        payload,
        ..
    } = content
    else {
        return None;
    };
    if type_id != PALETTE {
        return None;
    }
    serde_json::from_str::<Preferences>(payload)
        .ok()?
        .colors
        .filter(|&colors| valid_color_count(colors))
}

pub(crate) fn set_colors(content: &mut Content, colors: u8) -> Result<()> {
    if !valid_color_count(colors) {
        return Err(Error::Invalid(
            "Choose an even number of colors from 2 to 20",
        ));
    }
    match content {
        Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } if type_id == PALETTE => {
            let mut preferences: serde_json::Map<String, serde_json::Value> =
                serde_json::from_str(payload).unwrap_or_default();
            preferences.insert("colors".into(), colors.into());
            *payload = serde_json::to_string(&preferences)?;
            Ok(())
        }
        _ => Err(Error::Invalid("Open a Palette card in this project")),
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Swatch {
    pub hex: String,
    pub basis_points: u16,
}

#[derive(Clone, Copy, Default)]
struct Bin {
    weight: u64,
    components: [u64; 3],
}

impl Bin {
    fn add(&mut self, rgb: [u8; 3], weight: u64) {
        self.weight += weight;
        for (sum, channel) in self.components.iter_mut().zip(rgb) {
            *sum += u64::from(channel) * weight;
        }
    }

    fn color(self) -> [u8; 3] {
        self.components
            .map(|sum| ((sum + self.weight / 2) / self.weight) as u8)
    }

    fn merge(&mut self, bin: Self) {
        self.weight += bin.weight;
        for (sum, part) in self.components.iter_mut().zip(bin.components) {
            *sum += part;
        }
    }
}

#[derive(Default)]
pub struct Histogram {
    shift: u32,
    buckets: BTreeMap<[u8; 3], Bin>,
}

impl Histogram {
    fn add(&mut self, rgb: [u8; 3], weight: u64) {
        if weight == 0 {
            return;
        }
        self.buckets
            .entry(rgb.map(|channel| channel >> self.shift))
            .or_default()
            .add(rgb, weight);
        while self.buckets.len() > MAX_BINS {
            self.shift += 1;
            for (key, bin) in std::mem::take(&mut self.buckets) {
                let reduced = self
                    .buckets
                    .entry(key.map(|channel| channel >> 1))
                    .or_default();
                reduced.merge(bin);
            }
        }
    }

    pub fn colors(self, count: u8) -> Vec<Swatch> {
        let bins: Vec<_> = self
            .buckets
            .into_values()
            .map(|bin| (bin.color(), bin))
            .collect();
        if bins.is_empty() {
            return vec![];
        }
        let mut weights: Vec<_> = if bins.len() <= usize::from(count) {
            bins.into_iter()
                .map(|(rgb, bin)| (rgb, bin.weight))
                .collect()
        } else {
            cluster_colors(&bins, usize::from(count))
        };
        weights.sort_by_key(|(rgb, weight)| (std::cmp::Reverse(*weight), *rgb));
        let total: u64 = weights.iter().map(|(_, weight)| weight).sum();
        let mut shares: Vec<_> = weights
            .iter()
            .map(|(_, weight)| (weight * 10_000 / total) as u16)
            .collect();
        let remaining = 10_000 - shares.iter().sum::<u16>();
        let mut remainders: Vec<_> = (0..weights.len()).collect();
        remainders
            .sort_by_key(|&index| (std::cmp::Reverse(weights[index].1 * 10_000 % total), index));
        for index in remainders.into_iter().take(usize::from(remaining)) {
            shares[index] += 1;
        }
        weights
            .into_iter()
            .zip(shares)
            .map(|(([r, g, b], _), basis_points)| Swatch {
                hex: format!("#{r:02X}{g:02X}{b:02X}"),
                basis_points,
            })
            .collect()
    }
}

pub(crate) fn swatch_svg(swatches: &[Swatch]) -> String {
    use std::fmt::Write;
    let mut svg = String::from(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 300" role="img" aria-label="Cinema palette"><rect width="960" height="300" fill="#fafaf8"/><g font-family="sans-serif" fill="#111110">"##,
    );
    if swatches.is_empty() {
        svg.push_str(r#"<text x="24" y="48" font-size="18">No visible screenshot colors</text>"#);
    }
    let mut offset = 24.0;
    for (index, swatch) in swatches.iter().enumerate() {
        let share = f64::from(swatch.basis_points) / 100.0;
        let width = share * 9.12;
        let x = 24 + index * 154;
        let hex = &swatch.hex;
        let _ = write!(
            svg,
            r#"<rect x="{offset:.3}" y="24" width="{width:.3}" height="56" fill="{hex}"/><rect x="{x}" y="100" width="142" height="142" fill="{hex}"/><text x="{x}" y="265" font-size="16">{hex}</text><text x="{x}" y="285" font-size="15">{share:.2}%</text>"#
        );
        offset += width;
    }
    svg.push_str("</g></svg>");
    svg
}

fn color_distance(a: [u8; 3], b: [u8; 3]) -> u32 {
    let [dr, dg, db] = std::array::from_fn(|i| i32::from(a[i]) - i32::from(b[i]));
    (dr * dr + dg * dg + db * db) as u32
}

fn assign_colors(bins: &[([u8; 3], Bin)], centers: &[[u8; 3]], assigned: &mut [Bin]) {
    assigned.fill(Bin::default());
    for &(rgb, bin) in bins {
        let index = centers
            .iter()
            .enumerate()
            .min_by_key(|(_, center)| color_distance(rgb, **center))
            .expect("nonempty palette")
            .0;
        assigned[index].merge(bin);
    }
}

fn cluster_colors(bins: &[([u8; 3], Bin)], count: usize) -> Vec<([u8; 3], u64)> {
    // Seed with the most common color, then the bin with the largest weighted residual.
    let first = bins
        .iter()
        .max_by_key(|(rgb, bin)| (bin.weight, std::cmp::Reverse(*rgb)))
        .expect("nonempty histogram")
        .0;
    let mut centers = vec![first];
    let mut closest = vec![u32::MAX; bins.len()];
    while centers.len() < count {
        let last = centers[centers.len() - 1];
        let mut best = (0, 0);
        for (index, (&(rgb, bin), distance)) in bins.iter().zip(&mut closest).enumerate() {
            *distance = (*distance).min(color_distance(rgb, last));
            let score = u64::from(*distance) * bin.weight;
            if score > best.1 {
                best = (index, score);
            }
        }
        if best.1 == 0 {
            break;
        }
        centers.push(bins[best.0].0);
    }

    let mut assigned = vec![Bin::default(); centers.len()];
    for _ in 0..MAX_REFINEMENTS {
        assign_colors(bins, &centers, &mut assigned);
        let mut changed = false;
        for (center, cluster) in centers.iter_mut().zip(&assigned) {
            if cluster.weight > 0 {
                let next = cluster.color();
                changed |= next != *center;
                *center = next;
            }
        }
        if !changed {
            break;
        }
    }
    centers.sort_unstable();
    centers.dedup();
    // Compute coverage against the actual RGB colors published in the report.
    assign_colors(bins, &centers, &mut assigned);
    centers
        .into_iter()
        .zip(assigned)
        .filter_map(|(rgb, bin)| (bin.weight > 0).then_some((rgb, bin.weight)))
        .collect()
}

pub fn image_palette(
    mut image: DynamicImage,
    color: &ColorSource,
    count: u8,
    combined: &mut Histogram,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<Vec<Swatch>> {
    let unsupported = || {
        Error::Link(
            "COLOR_PROFILE_UNSUPPORTED",
            "Unable to normalize the image color profile to sRGB",
        )
    };
    if matches!(color, ColorSource::Decoder) {
        image
            .apply_color_space(Cicp::SRGB, Default::default())
            .map_err(|_| unsupported())?;
    }
    let width = u64::from(image.width());
    let size = width * u64::from(image.height());
    let sample_count = size.min(MAX_SAMPLES);
    let pixel_at = |i| sample(&image, (i % width) as u32, (i / width) as u32);
    let mut samples = Vec::with_capacity(sample_count as usize);
    for i in 0..sample_count {
        let pixel = pixel_at((2 * i + 1) * size / (2 * sample_count));
        if pixel[3] != 0 {
            samples.push(pixel);
        }
    }
    // Preserve a visible pixel in sparse images whose regular samples all fall on transparency.
    if samples.is_empty() && size > sample_count {
        for i in 0..size {
            if i.is_multiple_of(16_384) {
                checkpoint()?;
            }
            let pixel = pixel_at(i);
            if pixel[3] != 0 {
                samples.push(pixel);
                break;
            }
        }
    }
    let colors = color.srgb_samples(&samples)?;
    checkpoint()?;
    let total_alpha: u64 = samples.iter().map(|p| u64::from(p[3])).sum();
    let mut accumulated = 0;
    let mut previous = 0;
    let mut per_file = Histogram::default();
    for (rgb, sample) in colors.into_iter().zip(samples) {
        let alpha = u64::from(sample[3]);
        accumulated += alpha;
        let weighted = accumulated * IMAGE_WEIGHT / total_alpha;
        combined.add(rgb, weighted - previous);
        previous = weighted;
        per_file.add(rgb, alpha);
    }
    Ok(per_file.colors(count))
}

pub(crate) fn sample(image: &DynamicImage, x: u32, y: u32) -> [u16; 4] {
    match image {
        DynamicImage::ImageRgba16(pixels) => pixels.get_pixel(x, y).0,
        DynamicImage::ImageRgb16(pixels) => {
            let [r, g, b] = pixels.get_pixel(x, y).0;
            [r, g, b, u16::MAX]
        }
        DynamicImage::ImageLumaA16(pixels) => {
            let [luma, alpha] = pixels.get_pixel(x, y).0;
            [luma, luma, luma, alpha]
        }
        DynamicImage::ImageLuma16(pixels) => {
            let [luma] = pixels.get_pixel(x, y).0;
            [luma, luma, luma, u16::MAX]
        }
        _ => image.get_pixel(x, y).0.map(|value| u16::from(value) * 257),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};
    use moxcms::ColorProfile;

    #[test]
    fn normalizes_alpha_and_excludes_fully_transparent_pixels() {
        let image =
            RgbaImage::from_raw(3, 1, vec![255, 0, 0, 255, 0, 0, 255, 51, 0, 255, 0, 0]).unwrap();
        let mut combined = Histogram::default();
        let colors = image_palette(
            image.into(),
            &ColorSource::Decoder,
            4,
            &mut combined,
            &mut || Ok(()),
        )
        .unwrap();
        assert_eq!(
            colors,
            [
                Swatch {
                    hex: "#FF0000".into(),
                    basis_points: 8333
                },
                Swatch {
                    hex: "#0000FF".into(),
                    basis_points: 1667
                },
            ]
        );
        assert_eq!(combined.colors(4), colors);
    }

    #[test]
    fn embedded_wide_gamut_profile_changes_intermediate_srgb_colors() {
        let profile = ColorProfile::new_display_p3().encode().unwrap();
        let image = RgbaImage::from_pixel(1, 1, Rgba([220, 85, 40, 255]));
        let colors = image_palette(
            image.clone().into(),
            &ColorSource::Icc(profile),
            4,
            &mut Histogram::default(),
            &mut || Ok(()),
        )
        .unwrap();
        let original = image_palette(
            image.into(),
            &ColorSource::Decoder,
            4,
            &mut Histogram::default(),
            &mut || Ok(()),
        )
        .unwrap();
        assert_eq!(original[0].hex, "#DC5528");
        assert_eq!(colors[0].basis_points, 10_000);
        assert_ne!(original, colors);
    }

    #[test]
    fn close_but_distinct_swatches_preserve_requested_counts() {
        let pixels: Vec<_> = (0..32).flat_map(|index| [index, 12, 16, 255]).collect();
        let image = RgbaImage::from_raw(32, 1, pixels).unwrap();
        for count in [4, 8, 16] {
            let colors = image_palette(
                image.clone().into(),
                &ColorSource::Decoder,
                count,
                &mut Histogram::default(),
                &mut || Ok(()),
            )
            .unwrap();
            assert_eq!(colors.len(), usize::from(count));
            assert_eq!(
                colors.iter().map(|swatch| swatch.basis_points).sum::<u16>(),
                10_000
            );
        }
    }

    #[test]
    fn coverage_preserves_unequal_color_families_and_is_repeatable() {
        let families = [
            ([30, 130, 124], 55),
            ([180, 145, 88], 24),
            ([100, 70, 145], 14),
            ([250, 250, 250], 7),
        ];
        let samples: Vec<_> = families
            .into_iter()
            .flat_map(|([r, g, b], weight)| {
                ((b - 4)..=(b + 4)).map(move |blue| ([r, g, blue], weight))
            })
            .collect();
        let palette = |samples: &[_], count| {
            let mut histogram = Histogram::default();
            for &(rgb, weight) in samples {
                histogram.add(rgb, weight);
            }
            histogram.colors(count)
        };
        let exact = [
            ("#1E827C", 5500),
            ("#B49158", 2400),
            ("#644691", 1400),
            ("#FAFAFA", 700),
        ]
        .map(|(hex, basis_points)| Swatch {
            hex: hex.into(),
            basis_points,
        });
        assert_eq!(palette(&samples, 4), exact);
        let mut reversed = samples.clone();
        reversed.reverse();
        for count in [4, 8, 20] {
            let swatches = palette(&samples, count);
            assert_eq!(swatches, palette(&reversed, count));
            assert_eq!(swatches.len(), usize::from(count));
            assert_eq!(
                swatches
                    .iter()
                    .map(|swatch| swatch.basis_points)
                    .sum::<u16>(),
                10_000
            );
        }
    }
}
