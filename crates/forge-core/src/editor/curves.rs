use image::{Rgba32FImage, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

const MAX_POINTS: usize = 32;
const SAMPLES: usize = 4096;
const MIN_GAP: f32 = 0.000_99;

type Point = [f32; 2];
type Rgb = [f32; 3];

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CurveColorSpace {
    #[default]
    Rgb,
    Yuv,
    Hls,
    Yiq,
    Cmy,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Curves {
    color_space: CurveColorSpace,
    channels: [[Vec<Point>; 3]; 5],
    alpha: Vec<Point>,
}

#[derive(Clone, Serialize)]
pub(crate) struct CurveOperation {
    color_space: CurveColorSpace,
    color: [Option<Vec<Point>>; 3],
    alpha: Option<Vec<Point>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum CurveInput {
    Image { png: Vec<u8> },
    Sample { values: [f32; 4] },
}

impl Curves {
    pub(crate) fn validate(&self) -> Result<()> {
        if self
            .channels
            .iter()
            .flatten()
            .chain([&self.alpha])
            .all(|points| {
                (2..=MAX_POINTS).contains(&points.len())
                    && points[0][0] == 0.
                    && points[points.len() - 1][0] == 1.
                    && points.iter().flatten().all(|v| (0. ..=1.).contains(v))
                    && points
                        .windows(2)
                        .all(|pair| pair[1][0] - pair[0][0] >= MIN_GAP)
            })
        {
            Ok(())
        } else {
            Err(Error::Invalid(
                "Curves require ordered points between zero and one",
            ))
        }
    }

    pub(crate) fn operation(&self) -> Option<CurveOperation> {
        let changed =
            |points: &Vec<Point>| points.iter().any(|[x, y]| x != y).then(|| points.clone());
        let color = self.channels[self.color_space as usize]
            .each_ref()
            .map(changed);
        let alpha = changed(&self.alpha);
        (alpha.is_some() || color.iter().any(Option::is_some)).then_some(CurveOperation {
            color_space: if color.iter().any(Option::is_some) {
                self.color_space
            } else {
                CurveColorSpace::Rgb
            },
            color,
            alpha,
        })
    }
}

impl CurveOperation {
    pub(crate) fn render(&self, mut image: RgbaImage) -> RgbaImage {
        let tables = self
            .color
            .each_ref()
            .map(|points| points.as_deref().map(table));
        let alpha_table = self.alpha.as_deref().map(table);
        let color = tables.iter().any(Option::is_some);
        for pixel in image.pixels_mut() {
            let [r, g, b, alpha] = pixel.0;
            let a = alpha_table
                .as_ref()
                .map_or(alpha, |table| byte(lookup(table, normalized(alpha))));
            if color && (alpha != 0 || a != 0) {
                let mut channels = self.color_space.components([r, g, b].map(normalized));
                for (channel, table) in channels.iter_mut().zip(&tables) {
                    if let Some(table) = table {
                        *channel = lookup(table, *channel);
                    }
                }
                let [r, g, b] = self.color_space.rgb(channels).map(byte);
                pixel.0 = [r, g, b, a];
            } else {
                pixel.0[3] = a;
            }
        }
        image
    }

    pub(crate) fn render_float(&self, mut image: Rgba32FImage) -> Rgba32FImage {
        let tables = self
            .color
            .each_ref()
            .map(|points| points.as_deref().map(table));
        let alpha_table = self.alpha.as_deref().map(table);
        let color = tables.iter().any(Option::is_some);
        for pixel in image.pixels_mut() {
            let [r, g, b, alpha] = pixel.0;
            let a = alpha_table
                .as_ref()
                .map_or(alpha, |table| lookup(table, alpha));
            if color && (alpha != 0. || a != 0.) {
                let rgb = [r, g, b];
                let bounded = rgb.map(unit);
                let mut channels = self.color_space.components(bounded);
                for (channel, table) in channels.iter_mut().zip(&tables) {
                    if let Some(table) = table {
                        *channel = lookup(table, *channel);
                    }
                }
                let adjusted = self.color_space.rgb(channels);
                for i in 0..3 {
                    pixel.0[i] = adjusted[i] + (rgb[i] - bounded[i]);
                }
            }
            pixel.0[3] = a;
        }
        image
    }
}

fn normalized(value: u8) -> f32 {
    f32::from(value) / 255.
}
fn unit(value: f32) -> f32 {
    value.clamp(0., 1.)
}
fn byte(value: f32) -> u8 {
    (unit(value) * 255.).round() as u8
}

impl CurveColorSpace {
    pub(crate) fn sample(self, [r, g, b, a]: [u8; 4]) -> [f32; 4] {
        let [u, v, w] = self.components([r, g, b].map(normalized));
        [u, v, w, normalized(a)]
    }

    fn components(self, rgb: Rgb) -> Rgb {
        let [r, g, b] = rgb;
        let y = 0.299 * r + 0.587 * g + 0.114 * b;
        match self {
            Self::Rgb => rgb,
            Self::Yuv => super::channels::rgb_to_yuv(rgb),
            Self::Hls => {
                let high = r.max(g).max(b);
                let low = r.min(g).min(b);
                let lightness = (high + low) * 0.5;
                let chroma = high - low;
                if chroma == 0. {
                    return [0., lightness, 0.];
                }
                let hue = if high == r {
                    (g - b) / chroma
                } else if high == g {
                    2. + (b - r) / chroma
                } else {
                    4. + (r - g) / chroma
                };
                [
                    hue.rem_euclid(6.) / 6.,
                    lightness,
                    chroma / (1. - (2. * lightness - 1.).abs()),
                ]
            }
            Self::Yiq => [
                y,
                (0.596 * r - 0.275 * g - 0.321 * b) / 1.192 + 0.5,
                (0.212 * r - 0.523 * g + 0.311 * b) / 1.046 + 0.5,
            ],
            Self::Cmy => rgb.map(|channel| 1. - channel),
        }
        .map(unit)
    }

    fn rgb(self, values: Rgb) -> Rgb {
        let [x, y, z] = values;
        match self {
            Self::Rgb => values,
            Self::Yuv => {
                let r = x + (z - 0.5) * 1.402;
                let b = x + (y - 0.5) * 1.772;
                [r, (x - 0.299 * r - 0.114 * b) / 0.587, b]
            }
            Self::Hls => {
                let chroma = (1. - (2. * y - 1.).abs()) * z;
                let offset = y - chroma * 0.5;
                [0., 8., 4.].map(|phase| {
                    let k = (phase + x * 12.).rem_euclid(12.);
                    offset + chroma * (1. - (k - 3.).min(9. - k).clamp(-1., 1.)) * 0.5
                })
            }
            Self::Yiq => {
                let i = (y - 0.5) * 1.192;
                let q = (z - 0.5) * 1.046;
                [
                    x + 0.955_688 * i + 0.619_858 * q,
                    x - 0.271_582 * i - 0.646_874 * q,
                    x - 1.108_177 * i + 1.705_065 * q,
                ]
            }
            Self::Cmy => values.map(|channel| 1. - channel),
        }
    }
}

fn table(points: &[Point]) -> Vec<f32> {
    let slopes: Vec<_> = points
        .windows(2)
        .map(|pair| (pair[1][1] - pair[0][1]) / (pair[1][0] - pair[0][0]))
        .collect();
    // Use harmonic tangents, with zero slope at local extrema.
    let mut tangents = vec![slopes[0]];
    for (i, pair) in slopes.windows(2).enumerate() {
        let [left, right] = [pair[0], pair[1]];
        let h0 = points[i + 1][0] - points[i][0];
        let h1 = points[i + 2][0] - points[i + 1][0];
        let w1 = 2. * h1 + h0;
        let w2 = h1 + 2. * h0;
        tangents.push(if left * right <= 0. {
            0.
        } else {
            (w1 + w2) / (w1 / left + w2 / right)
        });
    }
    tangents.push(*slopes.last().expect("At least two curve points"));
    let mut segment = 0;
    (0..=SAMPLES)
        .map(|index| {
            let x = index as f32 / SAMPLES as f32;
            while segment + 2 < points.len() && x > points[segment + 1][0] {
                segment += 1;
            }
            let [x0, y0] = points[segment];
            let [x1, y1] = points[segment + 1];
            let width = x1 - x0;
            let t = (x - x0) / width;
            let a = t * t * (3. - 2. * t);
            let b = t * (1. - t);
            let value = y0
                + (y1 - y0) * a
                + width * b * ((1. - t) * tangents[segment] - t * tangents[segment + 1]);
            value.clamp(y0.min(y1), y0.max(y1))
        })
        .collect()
}

fn lookup(table: &[f32], value: f32) -> f32 {
    let index = unit(value) * SAMPLES as f32;
    let lo = index as usize;
    table[lo] + (table[(lo + 1).min(SAMPLES)] - table[lo]) * index.fract()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn color_spaces_round_trip_encoded_rgb() {
        for space in [
            CurveColorSpace::Rgb,
            CurveColorSpace::Yuv,
            CurveColorSpace::Hls,
            CurveColorSpace::Yiq,
            CurveColorSpace::Cmy,
        ] {
            for r in [0, 64, 128, 255] {
                for g in [0, 19, 160, 255] {
                    for b in [0, 48, 190, 255] {
                        let color = [r, g, b];
                        assert_eq!(
                            space.rgb(space.components(color.map(normalized))).map(byte),
                            color,
                            "{space:?}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn interpolation_keeps_points_and_does_not_overshoot() {
        let points = [[0., 0.02], [0.25, 0.8], [0.5, 0.2], [0.75, 0.2], [1., 1.]];
        let values = table(&points);
        for (i, pair) in points.windows(2).enumerate() {
            let [start, end] = [pair[0][1], pair[1][1]];
            let segment = &values[i * SAMPLES / 4..=(i + 1) * SAMPLES / 4];
            assert_eq!(segment.first(), Some(&start));
            assert_eq!(segment.last(), Some(&end));
            assert!(
                segment
                    .iter()
                    .all(|v| (start.min(end)..=start.max(end)).contains(v))
            );
        }
    }
}
